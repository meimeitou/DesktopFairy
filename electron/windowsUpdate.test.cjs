const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { compareVersions } = require('./updateService.cjs');
const { assetName, pickRelease, download, createUpdater, isStableInstall, installerArgs } = require('./windowsUpdate.cjs');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = Buffer.from('test fixture');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'df-win-update-'));
function payload(version = '1.10.0') {
  const name = assetName(version);
  return { tag_name: 'v' + version, assets: [{
    name, size: bytes.length, digest: 'sha256:' + digest(bytes),
    browser_download_url: 'https://github.com/meimeitou/DesktopFairy/releases/download/v' + version + '/' + name,
  }] };
}
const select = list => pickRelease(list, '1.2.3', compareVersions);
const release = select([payload()]);

it('selects the newest stable x64 NSIS asset regardless of Mac release order', () => {
  const mac = { tag_name: 'v3.0.0', assets: [{ name: 'DesktopFairy-3.0.0-arm64.dmg' }] };
  expect(select([mac, payload('1.2.3'), payload('1.2.2'), payload('1.3.0-beta'),
    { ...payload(), prerelease: true }, { ...payload(), draft: true }])).toBeNull();
  expect(select([payload('1.9.9'), mac, payload(), payload('1.3.0')])).toMatchObject({
    version: '1.10.0', sha256: digest(bytes), size: bytes.length,
  });
  expect(select([{ ...payload(), assets: [{ ...payload().assets[0], name: 'Other-1.10.0-win-x64-setup.exe' }] }])).toBeNull();
  for (const patch of [{ digest: null }, { size: 0 }, { size: 1073741824 },
    { browser_download_url: release.url.replace('meimeitou', 'other') }, { browser_download_url: release.url + '?test' }]) {
    const item = payload();
    Object.assign(item.assets[0], patch);
    expect(() => select([item])).toThrow();
  }
});

it('requires a marked stable x64 installed app, not a dev, portable or preview build', () => {
  const dir = temp();
  try {
    const app = { isPackaged: true, getVersion: () => '1.0.1', getPath: () => path.join(dir, 'DesktopFairy.exe') };
    expect(isStableInstall(app, 'stable', 'x64')).toBe(false);
    fs.writeFileSync(path.join(dir, 'Uninstall DesktopFairy.exe'), '');
    expect(isStableInstall(app, 'stable', 'x64')).toBe(true);
    expect(isStableInstall(app, 'stable', 'arm64')).toBe(false);
    expect(isStableInstall(app, undefined, 'x64')).toBe(false);
    expect(isStableInstall({ ...app, isPackaged: false }, 'stable', 'x64')).toBe(false);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

it('streams to a new file and rejects an unknown redirect, truncated, oversized and changed content', async () => {
  const dir = temp();
  const response = (data, url = release.url) => async () => ({ ok: true, url, body: new Response(data).body });
  try {
    const progress = vi.fn();
    const dest = path.join(dir, 'fixture');
    const chunks = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 4));
        controller.enqueue(bytes.subarray(4));
        controller.close();
      },
    });
    await download(release, dest, progress, response(chunks));
    expect(fs.readFileSync(dest).equals(bytes)).toBe(true);
    expect(progress).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenLastCalledWith(100);
    await expect(download(release, dest, progress, response(bytes))).rejects.toThrow();
    await expect(download(release, dest, progress, response(bytes, 'https://example.org/'))).rejects.toThrow('未知');
    for (const data of ['short', Buffer.alloc(bytes.length), Buffer.alloc(bytes.length+1)]) {
      const file = path.join(dir, String(data.length));
      await expect(download(release, file, progress, response(data))).rejects.toThrow();
      // Failure must close the handle before the updater cleans up its staging directory.
      fs.unlinkSync(file);
    }
  } finally { fs.rmSync(dir, { recursive: true }); }
});

function fixture(enabled = true) {
  const dir = temp();
  const deps = {
    enabled, app: { isPackaged: true, getVersion: () => '1.2.3', getPath: () => dir, quit: vi.fn() },
    confirm: vi.fn(async () => true), showError: vi.fn(), broadcast: vi.fn(),
    latest: vi.fn(async () => release),
    downloadFile: vi.fn(async (_, file, progress) => { fs.writeFileSync(file, bytes); progress(80); }),
    verify: vi.fn(), launch: vi.fn(), hasPendingEdits: vi.fn(() => false),
  };
  return { dir, deps, updater: createUpdater(deps) };
}

it('keeps preview builds offline and upgrade disabled', async () => {
  const { dir, deps, updater } = fixture(false);
  try {
    expect(await updater.check()).toMatchObject({ manual: true, available: false });
    expect((await updater.install()).ok).toBe(false);
    expect(deps.latest).not.toHaveBeenCalled();
    expect(deps.launch).not.toHaveBeenCalled();
  } finally { fs.rmSync(dir, { recursive: true }); }
});

it('serializes checks and installation, requires confirmation, then verifies before launching and quitting', async () => {
  const { dir, deps, updater } = fixture();
  try {
    await Promise.all([updater.check(), updater.check()]);
    expect(deps.latest).toHaveBeenCalledTimes(1);
    expect(updater.status()).not.toHaveProperty('url');
    deps.confirm.mockResolvedValueOnce(false);
    expect(await updater.install()).toMatchObject({ cancelled: true });
    expect(deps.downloadFile).not.toHaveBeenCalled();
    const results = await Promise.all([updater.install(), updater.install()]);
    expect(results.map(r => r.ok)).toEqual([true, false]);
    expect(deps.verify).toHaveBeenCalledWith(dir, deps.launch.mock.calls[0][0], release.version);
    expect(deps.verify).toHaveBeenCalledBefore(deps.launch);
    expect(deps.launch).toHaveBeenCalledBefore(deps.app.quit);
    expect(deps.app.quit).toHaveBeenCalledTimes(1);
    expect(installerArgs).toEqual(['/S', '--updated', '--force-run']);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

it.each(['verify', 'downloadFile', 'hasPendingEdits', 'launch'])('stays open, cleans staging and allows retry after %s fails', async stage => {
  const { dir, deps, updater } = fixture();
  try {
    await updater.check();
    if (stage === 'hasPendingEdits') deps.hasPendingEdits.mockReturnValueOnce(true);
    else deps[stage].mockRejectedValueOnce(Error('fixture'));
    expect((await updater.install()).ok).toBe(false);
    if (stage !== 'launch') expect(deps.launch).not.toHaveBeenCalled();
    expect(deps.app.quit).not.toHaveBeenCalled();
    expect(updater.status().phase).toBe('error');
    expect(fs.readdirSync(path.join(dir, 'windows-updates'))).toEqual([]);
    expect((await updater.install()).ok).toBe(true);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
