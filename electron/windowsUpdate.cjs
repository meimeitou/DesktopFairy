const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const { promisify } = require('node:util');
const { windowsEnvironment } = require('./windowsEnvironment.cjs');

const repo = 'meimeitou/DesktopFairy';
const releases = `https://api.github.com/repos/${repo}/releases?per_page=30`;
const stable = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const maxSize = 512 * 1024 * 1024;
const installerArgs = ['/S', '--updated', '--force-run'];

function assetName(version) {
  return `DesktopFairy-${version}-win-x64-setup.exe`;
}

// The Mac pipeline may publish a newer tag before its Windows build exists.
function pickRelease(list, currentVersion, compareVersions) {
  if (!Array.isArray(list)) throw Error('版本列表格式无效');
  let candidate;
  for (const item of list) {
    if (!item || item.draft || item.prerelease || !Array.isArray(item.assets)) continue;
    const version = String(item.tag_name || '').slice(1);
    if (!stable.test(version) || item.tag_name !== 'v' + version) continue;
    if (compareVersions(version, candidate?.version || currentVersion) <= 0) continue;
    const asset = item.assets.find(file => file?.name === assetName(version));
    if (asset) candidate = { version, asset };
  }
  if (!candidate) return null;
  const { version, asset } = candidate;
  const url = `https://github.com/${repo}/releases/download/v${version}/${assetName(version)}`;
  const digest = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest);
  if (asset.browser_download_url !== url || !digest || !Number.isSafeInteger(asset.size)
      || asset.size <= 0 || asset.size > maxSize) throw Error('Windows 安装包地址、长度或校验值无效');
  return { version, url, size: asset.size, sha256: digest[1].toLowerCase() };
}

async function fetchRelease(current, compareVersions) {
  const response = await fetch(releases, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'DesktopFairy/' + current },
    redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error('检查 Windows 更新失败（' + response.status + '）');
  return pickRelease(await response.json(), current, compareVersions);
}

async function download(release, file, progress, request = fetch) {
  const response = await request(release.url, { signal: AbortSignal.timeout(30 * 60 * 1000) });
  if (!response.ok || !response.body) throw Error('下载 Windows 安装包失败');
  const url = new URL(response.url);
  if (url.protocol !== 'https:' || !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.host)) {
    throw Error('安装包被重定向至未知来源');
  }
  const hash = createHash('sha256');
  let received = 0, percent = 0;
  // Close even on an early size/error rejection before the caller removes the temporary directory.
  const output = await fs.promises.open(file, 'wx');
  try {
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > release.size) throw Error('安装包超过预期大小');
      await output.writeFile(chunk);
      hash.update(chunk);
      const next = Math.floor(100 * received / release.size);
      if (next !== percent) {
        percent = next;
        progress(percent);
      }
    }
  } finally {
    await output.close();
  }
  if (received !== release.size || hash.digest('hex') !== release.sha256) throw Error('Windows 安装包校验失败');
}

// Use the installed, trusted executable as the signer pin. No downloaded
// metadata can choose a publisher, command, installer argument or output path.
async function verifySignatures(exe, installer, version, uninstaller) {
  const script = fs.readFileSync(path.join(__dirname, 'verifyWindowsUpdate.ps1'), 'utf8');
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 60000, windowsHide: true,
      env: { ...windowsEnvironment(process.env), DF_APP: exe, DF_INSTALLER: installer,
        DF_VERSION: version, DF_UNINSTALLER: uninstaller || '' },
    });
    if (stdout.trim() !== 'VALID') throw Error();
  } catch {
    throw Error('Windows 签名、发布者或版本验证失败，请从官方发布页手动更新');
  }
}

async function launchInstaller(file) {
  const child = spawn(file, installerArgs, { detached: true, stdio: 'ignore', windowsHide: true });
  await once(child, 'spawn');
  child.unref();
}

function isStableInstall(app, channel, arch = process.arch) {
  if (channel !== 'stable' || !app.isPackaged || arch !== 'x64' || !stable.test(app.getVersion())) return false;
  const exe = app.getPath('exe');
  return path.basename(exe) === 'DesktopFairy.exe' &&
    fs.existsSync(path.join(path.dirname(exe), 'Uninstall DesktopFairy.exe'));
}

function createUpdater({ app, enabled, confirm, broadcast, showError, latest, downloadFile = download,
  verify = verifySignatures, launch = launchInstaller, hasPendingEdits = () => false }) {
  const idle = { currentVersion: app.getVersion(), packaged: app.isPackaged, manual: !enabled, available: false, phase: 'idle' };
  let status = idle, release, checking, installing = false;
  const set = next => { status = next; broadcast(status); };
  const pending = () => ({ ...idle, version: release.version, phase: 'available', available: true });

  async function check() {
    if (!enabled || installing) return status;
    if (!checking) checking = (async () => {
      try {
        release = await latest(idle.currentVersion);
        set(release ? pending() : idle);
      } catch (error) {
        set({ ...(release ? pending() : idle), error: error.message });
      }
      return status;
    })().finally(() => { checking = undefined; });
    return checking;
  }

  async function install() {
    if (!enabled) return { ok: false, error: '当前版本请手动安装更新' };
    if (installing || checking) return { ok: false, error: '正在检查或安装更新' };
    if (!release) return { ok: false, error: '没有可用的更新' };
    installing = true;
    let dir;
    try {
      if (!await confirm(release.version)) return { ok: false, cancelled: true };
      set({ ...pending(), phase: 'downloading', progress: 0 });
      const parent = path.join(app.getPath('userData'), 'windows-updates');
      await fs.promises.mkdir(parent, { recursive: true });
      dir = await fs.promises.mkdtemp(path.join(parent, 'install-'));
      const file = path.join(dir, assetName(release.version));
      await downloadFile(release, file, progress => set({ ...status, progress }));
      await verify(app.getPath('exe'), file, release.version);
      if (hasPendingEdits()) throw Error('请先保存远程文件并等待保存完成，再重试升级');
      set({ ...status, phase: 'installing', progress: 100 });
      await launch(file);
      app.quit();
      return { ok: true };
    } catch (error) {
      if (dir) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      set({ ...pending(), phase: 'error', error: error.message });
      await showError(error.message);
      return { ok: false, error: error.message };
    } finally {
      installing = status.phase === 'installing';
    }
  }
  return { check, install, status: () => status };
}

function registerWindowsUpdates(ipc, deps) {
  const { app } = require('electron');
  const enabled = isStableInstall(app, require('../package.json').windowsUpdateChannel);
  const updater = createUpdater({
    ...deps, app, enabled,
    latest: version => fetchRelease(version, deps.compareVersions),
    hasPendingEdits: () => require('./sftpEditorService.cjs').hasPendingEdits(),
  });
  ipc.handle('update:get_status', updater.status);
  ipc.handle('update:check', updater.check);
  ipc.handle('update:install', updater.install);
  if (!enabled) return;

  // Remove only our staged installer directories left by a previous launch.
  const root = path.join(app.getPath('userData'), 'windows-updates');
  fs.promises.readdir(root, { withFileTypes: true }).then(entries => Promise.all(entries
    .filter(e => e.isDirectory() && /^install-[a-zA-Z0-9]{6}$/.test(e.name))
    .map(e => fs.promises.rm(path.join(root, e.name), { recursive: true, force: true }))
  )).catch(() => {});
  setTimeout(updater.check, 2500).unref();
  setInterval(updater.check, deps.interval).unref();
}

module.exports = { registerWindowsUpdates, createUpdater, isStableInstall, pickRelease, download,
  assetName, verifySignatures, installerArgs };
