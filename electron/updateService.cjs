const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const RELEASE_OWNER = 'meimeitou';
const RELEASE_REPO = 'DesktopFairy';
const LATEST_RELEASE_URL = `https://api.github.com/repos/${RELEASE_OWNER}/${RELEASE_REPO}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/download/`;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const APP_BUNDLE_NAME = 'DesktopFairy.app';

let status = createIdleStatus('0.0.0', false);
let checking = null;
let installing = false;
let checkTimer = null;
let getParentWindow = () => null;

function createIdleStatus(currentVersion, packaged) {
  return {
    available: false,
    phase: 'idle',
    currentVersion,
    packaged,
  };
}

function normalizeVersion(value) {
  return String(value || '').trim().replace(/^v/i, '');
}

function compareVersions(left, right) {
  const a = normalizeVersion(left).split('.').map((part) => parseInt(part, 10) || 0);
  const b = normalizeVersion(right).split('.').map((part) => parseInt(part, 10) || 0);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const delta = (a[i] || 0) - (b[i] || 0);
    if (delta > 0) return 1;
    if (delta < 0) return -1;
  }
  return 0;
}

function parseSha256Digest(digest) {
  const match = String(digest || '').trim().match(/^sha256:([a-f0-9]{64})$/i);
  return match ? match[1].toLowerCase() : null;
}

function isAllowedDownloadUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    return parsed.protocol === 'https:' && String(url).startsWith(DOWNLOAD_PREFIX);
  } catch {
    return false;
  }
}

function pickUpdateAsset(assets, version) {
  const list = Array.isArray(assets) ? assets : [];
  const normalized = normalizeVersion(version);
  const zipName = `DesktopFairy-${normalized}-arm64.zip`;
  const dmgName = `DesktopFairy-${normalized}-arm64.dmg`;
  return list.find((asset) => asset?.name === zipName)
    || list.find((asset) => asset?.name === dmgName)
    || null;
}

function resolveAppBundle(execPath) {
  // A macOS app bundle always uses POSIX paths, even on a Windows build host.
  const { resolve, dirname, basename } = path.posix;
  const resolved = resolve(String(execPath || ''));
  const macosDir = dirname(resolved);
  const contentsDir = dirname(macosDir);
  const bundle = dirname(contentsDir);
  if (
    basename(macosDir) === 'MacOS'
    && basename(contentsDir) === 'Contents'
    && basename(bundle) === APP_BUNDLE_NAME
  ) {
    return bundle;
  }
  return null;
}

function parseMountPoint(stdout) {
  const lines = String(stdout || '').trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = lines[i].match(/(\/Volumes\/.+)$/);
    if (match) return match[1].trim();
  }
  return null;
}

function homebrewCaskDirs() {
  return [
    '/opt/homebrew/Caskroom/desktopfairy',
    '/usr/local/Caskroom/desktopfairy',
  ];
}

function findBrewBinary() {
  for (const candidate of ['/opt/homebrew/bin/brew', '/usr/local/bin/brew']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function isHomebrewInstall() {
  return homebrewCaskDirs().some((dir) => fs.existsSync(dir)) && Boolean(findBrewBinary());
}

function detectInstallKind(execPath, packaged) {
  if (!packaged) return 'dev';
  const bundle = resolveAppBundle(execPath);
  if (!bundle) return 'unsupported';
  if (bundle.startsWith('/Volumes/')) return 'volume';
  if (isHomebrewInstall()) return 'homebrew';
  return 'app';
}

function userAgent(version) {
  return `DesktopFairy/${normalizeVersion(version) || '0.0.0'}`;
}

function publicStatus() {
  const { release, ...rest } = status;
  return rest;
}

function broadcast(next) {
  status = next;
  const payload = publicStatus();
  const { BrowserWindow } = require('electron');
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:status', payload);
  }
}

function setStatus(patch) {
  broadcast({ ...status, ...patch });
}

function runFile(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 120000, ...options }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(String(stderr || error.message).trim() || `${command} failed`));
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function fetchLatestRelease(currentVersion) {
  const response = await fetch(LATEST_RELEASE_URL, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': userAgent(currentVersion),
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    throw new Error(`检查更新失败（${response.status}）`);
  }
  return response.json();
}

function releaseFromPayload(payload, currentVersion) {
  const version = normalizeVersion(payload?.tag_name);
  if (!version || compareVersions(version, currentVersion) <= 0) return null;
  const asset = pickUpdateAsset(payload?.assets, version);
  if (!asset?.browser_download_url || !isAllowedDownloadUrl(asset.browser_download_url)) {
    throw new Error('新版本缺少可下载的安装包');
  }
  const sha256 = parseSha256Digest(asset.digest);
  if (!sha256) throw new Error('新版本缺少安装包校验值');
  return {
    version,
    assetName: asset.name,
    url: asset.browser_download_url,
    sha256,
  };
}

async function checkForUpdate({ force = false } = {}) {
  const { app } = require('electron');
  const currentVersion = normalizeVersion(app.getVersion());
  const packaged = app.isPackaged;
  if (status.phase === 'downloading' || status.phase === 'installing') {
    return status;
  }
  if (!force && status.phase !== 'idle' && status.phase !== 'available' && status.phase !== 'error') {
    return status;
  }
  if (checking) return checking;

  checking = (async () => {
    try {
      if (!packaged && process.env.DF_UPDATE_MOCK_VERSION) {
        const version = normalizeVersion(process.env.DF_UPDATE_MOCK_VERSION);
        broadcast({
          available: true,
          phase: 'available',
          currentVersion,
          version,
          packaged,
        });
        return status;
      }

      const payload = await fetchLatestRelease(currentVersion);
      const release = releaseFromPayload(payload, currentVersion);
      if (!release) {
        broadcast(createIdleStatus(currentVersion, packaged));
        return status;
      }
      broadcast({
        available: true,
        phase: 'available',
        currentVersion,
        version: release.version,
        packaged,
        release,
      });
      return status;
    } catch (error) {
      if (status.available) {
        setStatus({ phase: status.phase === 'error' ? 'error' : 'available', error: error.message });
      } else {
        broadcast(createIdleStatus(currentVersion, packaged));
      }
      return status;
    } finally {
      checking = null;
    }
  })();

  return checking;
}

async function downloadFile(url, dest, version, onProgress) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/octet-stream',
      'User-Agent': userAgent(version),
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });
  if (!response.ok) throw new Error(`下载失败（${response.status}）`);
  if (!response.body) throw new Error('下载失败（空响应）');

  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const total = Number(response.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  const file = fs.createWriteStream(dest);
  const reader = response.body.getReader();
  let received = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buffer = Buffer.from(value);
      hash.update(buffer);
      received += buffer.length;
      if (!file.write(buffer)) {
        await new Promise((resolve) => file.once('drain', resolve));
      }
      onProgress?.(received, total);
    }
  } catch (error) {
    file.destroy();
    await fs.promises.rm(dest, { force: true });
    throw error;
  }

  await new Promise((resolve, reject) => {
    file.end((error) => (error ? reject(error) : resolve()));
  });
  return hash.digest('hex');
}

async function extractAppFromZip(zipPath, destDir) {
  await fs.promises.rm(destDir, { recursive: true, force: true });
  await fs.promises.mkdir(destDir, { recursive: true });
  await runFile('ditto', ['-x', '-k', zipPath, destDir], { timeout: 10 * 60 * 1000 });
  const extracted = path.join(destDir, APP_BUNDLE_NAME);
  if (!fs.existsSync(extracted)) throw new Error('更新包里没有 DesktopFairy.app');
  return extracted;
}

async function extractAppFromDmg(dmgPath, destDir) {
  const { stdout } = await runFile('hdiutil', ['attach', '-nobrowse', '-readonly', '-noverify', dmgPath], { timeout: 10 * 60 * 1000 });
  const mountPoint = parseMountPoint(stdout);
  if (!mountPoint) throw new Error('无法挂载更新磁盘映像');
  try {
    const mountedApp = path.join(mountPoint, APP_BUNDLE_NAME);
    if (!fs.existsSync(mountedApp)) throw new Error('磁盘映像里没有 DesktopFairy.app');
    await fs.promises.rm(destDir, { recursive: true, force: true });
    await fs.promises.mkdir(destDir, { recursive: true });
    const extracted = path.join(destDir, APP_BUNDLE_NAME);
    await runFile('ditto', [mountedApp, extracted], { timeout: 10 * 60 * 1000 });
    return extracted;
  } finally {
    await runFile('hdiutil', ['detach', mountPoint, '-quiet']).catch(() =>
      runFile('hdiutil', ['detach', mountPoint, '-force']),
    );
  }
}

function updatesDir() {
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'updates');
}

function writeReplaceHelper(scriptPath) {
  const script = `#!/bin/bash
set -euo pipefail
PID="$1"
TARGET="$2"
SOURCE="$3"
BACKUP="\${TARGET}.updating-backup"

while kill -0 "$PID" >/dev/null 2>&1; do
  sleep 0.2
done
sleep 0.4

restore() {
  if [[ ! -e "$TARGET" && -e "$BACKUP" ]]; then
    mv "$BACKUP" "$TARGET" || true
  fi
}

replace_bundle() {
  rm -rf "$BACKUP"
  if [[ -e "$TARGET" ]]; then
    mv "$TARGET" "$BACKUP"
  fi
  if mv "$SOURCE" "$TARGET" 2>/dev/null; then
    return 0
  fi
  ditto "$SOURCE" "$TARGET"
  rm -rf "$SOURCE"
}

admin_replace() {
  local target_q source_q backup_q
  target_q=$(printf %q "$TARGET")
  source_q=$(printf %q "$SOURCE")
  backup_q=$(printf %q "$BACKUP")
  osascript - "$target_q" "$source_q" "$backup_q" <<'APPLESCRIPT'
on run argv
  set targetPath to item 1 of argv
  set sourcePath to item 2 of argv
  set backupPath to item 3 of argv
  set cmd to "rm -rf " & backupPath & "; if [ -e " & targetPath & " ]; then mv " & targetPath & " " & backupPath & "; fi; ditto " & sourcePath & " " & targetPath & "; xattr -cr " & targetPath
  do shell script cmd with administrator privileges
end run
APPLESCRIPT
}

if replace_bundle; then
  xattr -cr "$TARGET" || true
  rm -rf "$BACKUP"
  open "$TARGET"
  exit 0
fi

restore
if admin_replace; then
  rm -rf "$BACKUP"
  open "$TARGET"
  exit 0
fi

restore
open "$TARGET" || true
exit 1
`;
  fs.writeFileSync(scriptPath, script, { mode: 0o755 });
}

function writeBrewHelper(scriptPath) {
  const script = `#!/bin/bash
set -euo pipefail
PID="$1"
BREW="$2"
APP="$3"

while kill -0 "$PID" >/dev/null 2>&1; do
  sleep 0.2
done
sleep 0.4

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
if "$BREW" upgrade --cask desktopfairy; then
  xattr -cr "$APP" || true
  open "$APP"
  exit 0
fi

open "$APP" || true
exit 1
`;
  fs.writeFileSync(scriptPath, script, { mode: 0o755 });
}

function launchHelper(scriptPath, args) {
  const child = spawn('/bin/bash', [scriptPath, ...args], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

async function confirmInstall(version) {
  const { dialog } = require('electron');
  const parent = getParentWindow();
  const options = {
    type: 'question',
    buttons: ['升级', '取消'],
    defaultId: 0,
    cancelId: 1,
    message: `升级到 ${version}？`,
    detail: process.platform === 'win32'
      ? '将下载并验证安装包，关闭应用后安装并重启。终端和传输将中断，请先保存工作。'
      : '升级完成后 DesktopFairy 会自动重启。',
  };
  const result = parent
    ? await dialog.showMessageBox(parent, options)
    : await dialog.showMessageBox(options);
  return result.response === 0;
}

async function showInstallError(message) {
  const { dialog } = require('electron');
  const parent = getParentWindow();
  const options = {
    type: 'error',
    buttons: ['好'],
    message: '升级失败',
    detail: message,
  };
  if (parent) await dialog.showMessageBox(parent, options);
  else await dialog.showMessageBox(options);
}

async function installUpdate() {
  const { app } = require('electron');
  if (installing) return { ok: false, error: '正在升级' };

  const currentVersion = normalizeVersion(app.getVersion());
  const packaged = app.isPackaged;
  if (!status.available || !status.version) {
    await checkForUpdate({ force: true });
  }
  if (!status.available || !status.version) {
    return { ok: false, error: '当前已是最新版本' };
  }

  const confirmed = await confirmInstall(status.version);
  if (!confirmed) return { ok: false, cancelled: true };

  installing = true;
  try {
    const kind = detectInstallKind(app.getPath('exe'), packaged);
    if (kind === 'dev') throw new Error('开发模式不能替换应用，请使用安装版升级');
    if (kind === 'volume') throw new Error('请先把 DesktopFairy 拖到「应用程序」文件夹，再升级');
    if (kind === 'unsupported') throw new Error('当前运行位置不支持应用内升级');

    if (kind === 'homebrew') {
      setStatus({ phase: 'installing', progress: 100, error: undefined });
      const brew = findBrewBinary();
      const bundle = resolveAppBundle(app.getPath('exe')) || '/Applications/DesktopFairy.app';
      const scriptPath = path.join(updatesDir(), 'brew-upgrade.sh');
      await fs.promises.mkdir(updatesDir(), { recursive: true });
      writeBrewHelper(scriptPath);
      launchHelper(scriptPath, [String(process.pid), brew, bundle]);
      app.quit();
      return { ok: true };
    }

    let release = status.release;
    if (!release) {
      const payload = await fetchLatestRelease(currentVersion);
      release = releaseFromPayload(payload, currentVersion);
    }
    if (!release) throw new Error('当前已是最新版本');

    setStatus({ phase: 'downloading', progress: 0, error: undefined, release });
    const downloadPath = path.join(updatesDir(), release.assetName);
    const digest = await downloadFile(release.url, downloadPath, currentVersion, (received, total) => {
      const progress = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0;
      setStatus({ phase: 'downloading', progress });
    });
    if (digest !== release.sha256) {
      await fs.promises.rm(downloadPath, { force: true });
      throw new Error('安装包校验失败，已取消升级');
    }

    setStatus({ phase: 'installing', progress: 100 });
    const extractDir = path.join(updatesDir(), `extract-${release.version}`);
    const stagedApp = release.assetName.endsWith('.zip')
      ? await extractAppFromZip(downloadPath, extractDir)
      : await extractAppFromDmg(downloadPath, extractDir);

    const target = resolveAppBundle(app.getPath('exe'));
    if (!target) throw new Error('找不到当前应用位置');
    const scriptPath = path.join(updatesDir(), 'replace-app.sh');
    writeReplaceHelper(scriptPath);
    launchHelper(scriptPath, [String(process.pid), target, stagedApp]);
    app.quit();
    return { ok: true };
  } catch (error) {
    const message = error?.message || String(error);
    setStatus({
      available: true,
      phase: 'error',
      error: message,
    });
    await showInstallError(message);
    return { ok: false, error: message };
  } finally {
    installing = false;
  }
}

function startUpdateChecks() {
  const { app } = require('electron');
  status = createIdleStatus(normalizeVersion(app.getVersion()), app.isPackaged);
  const run = () => {
    void checkForUpdate({ force: true });
  };
  setTimeout(run, 2500);
  if (checkTimer) clearInterval(checkTimer);
  checkTimer = setInterval(run, CHECK_INTERVAL_MS);
  if (typeof checkTimer.unref === 'function') checkTimer.unref();
}

function registerUpdateHandlers(ipcMain, deps = {}) {
  getParentWindow = typeof deps.getParentWindow === 'function' ? deps.getParentWindow : () => null;
  if (process.platform === 'win32') {
    return require('./windowsUpdate.cjs').registerWindowsUpdates(ipcMain, {
      compareVersions, broadcast, confirm: confirmInstall, showError: showInstallError, interval: CHECK_INTERVAL_MS,
    });
  }
  ipcMain.handle('update:get_status', async () => publicStatus());
  ipcMain.handle('update:install', async () => installUpdate());
  startUpdateChecks();
}

module.exports = {
  compareVersions,
  detectInstallKind,
  isAllowedDownloadUrl,
  normalizeVersion,
  parseMountPoint,
  parseSha256Digest,
  pickUpdateAsset,
  registerUpdateHandlers,
  releaseFromPayload,
  resolveAppBundle,
  startUpdateChecks,
};
