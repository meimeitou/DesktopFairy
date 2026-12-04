const { createHash } = require('node:crypto');
const { mkdir, realpath } = require('node:fs/promises');
const path = require('node:path');

function normalizePiPackageSource(value) {
  const source = typeof value === 'string' ? value.trim().replace(/^(npm:|git:|https:\/\/)/i, (prefix) => prefix.toLowerCase()) : '';
  const npm = /^npm:(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[a-z0-9.^~*+-]+)?$/i;
  const git = /^(?:git:(?:https:\/\/)?|https:\/\/)[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9._-]+){2,}(?:@[a-z0-9._/-]+)?$/i;
  if (source.length > 512 || (!npm.test(source) && (!git.test(source) || /(?:^|\/)\.{1,2}(?=[/@]|$)/.test(source)))) {
    throw new Error('请输入 npm:包名@版本 或 HTTPS Git 仓库地址');
  }
  // Canonicalize the Pi shorthand so equivalent HTTPS forms share the install.
  if (source.startsWith('git:')) return 'git:https://' + source.slice(4).replace(/^https:\/\//i, '');
  return source.startsWith('https://') ? 'git:' + source : source;
}

const installs = new Map();

async function installPiPackage(value, packagesDir) {
  const source = normalizePiPackageSource(value);
  const agentDir = path.join(packagesDir, createHash('sha256').update(source).digest('hex'));
  if (installs.has(agentDir)) return installs.get(agentDir);
  const install = (async () => {
    const { DefaultPackageManager, SettingsManager } = await import('@earendil-works/pi-coding-agent');
    await mkdir(agentDir, { recursive: true });
    const settingsManager = SettingsManager.inMemory();
    if (process.platform === 'darwin') {
      const searchPath = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':');
      settingsManager.setNpmCommand(['/usr/bin/env', `PATH=${searchPath}`, 'npm']);
    }
    const manager = new DefaultPackageManager({ cwd: agentDir, agentDir, settingsManager, commandOutput: 'capture' });
    await manager.install(source);
    const installed = manager.getInstalledPath(source, 'user');
    if (!installed) throw new Error('Pi 未返回已安装包的位置');
    const installedPath = await realpath(installed);
    const relative = path.relative(await realpath(agentDir), installedPath);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Pi 包不在 DesktopFairy 管理的目录中');
    }
    return { path: installedPath, source, enabled: false };
  })();
  installs.set(agentDir, install);
  try { return await install; }
  finally { installs.delete(agentDir); }
}

function registerPiPackageHandlers(ipcMain, { getChatWindow, getPackagesDir }) {
  ipcMain.handle('pi:extensions:install', (event, source) => {
    if (event.sender !== getChatWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('只有聊天窗口设置可以安装 Pi 扩展');
    }
    return installPiPackage(source, getPackagesDir());
  });
}

module.exports = { registerPiPackageHandlers };
