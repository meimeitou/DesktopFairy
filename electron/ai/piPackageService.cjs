const { createHash } = require('node:crypto');
const { mkdir, realpath } = require('node:fs/promises');
const path = require('node:path');

const npmPackageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;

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

function catalogResults(html) {
  const descriptions = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>', '#x27': "'", '#39': "'" };
  return Array.from(html.matchAll(/<article\b[^>]*\bdata-package-name="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g))
    .filter(([, name]) => npmPackageName.test(name))
    .slice(0, 20)
    .map(([, name, card]) => ({
      name,
      description: (card.match(/<p class="packages-desc">([^<]*)<\/p>/)?.[1] ?? '')
        .replace(/&(amp|apos|quot|lt|gt|#x27|#39);/g, (_, key) => descriptions[key]),
    }));
}

async function searchPiPackages(query) {
  const term = typeof query === 'string' ? query.trim() : '';
  if (!term || term.length > 120) throw new Error('请输入 1 到 120 个字符的搜索词');

  const catalog = new URL('https://pi.dev/packages');
  catalog.search = new URLSearchParams({ name: term, type: 'extension' });
  try {
    const response = await fetch(catalog, { signal: AbortSignal.timeout(4000), redirect: 'error' });
    if (response.ok) {
      const packages = catalogResults(await response.text());
      if (packages.length) return { packages, source: 'catalog' };
    }
  } catch {
    // The public catalog can require a browser challenge. Search its npm packages directly.
  }

  const registry = new URL('https://registry.npmjs.org/-/v1/search');
  registry.search = new URLSearchParams({ text: `keywords:pi-package ${term}`, size: '20' });
  const response = await fetch(registry, { signal: AbortSignal.timeout(8000), redirect: 'error' });
  if (!response.ok) throw new Error('暂时无法搜索 Pi 插件，请稍后重试');
  const { objects } = await response.json();
  const packages = objects.flatMap(({ package: pkg }) => (
    typeof pkg?.name === 'string' && npmPackageName.test(pkg.name) &&
      Array.isArray(pkg.keywords) && pkg.keywords.includes('pi-package')
      ? [{ name: pkg.name, description: typeof pkg.description === 'string' ? pkg.description : '' }]
      : []
  ));
  return { packages, source: 'npm' };
}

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
  function requireChatWindow(event) {
    if (event.sender !== getChatWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('只有聊天窗口可以管理 Pi 插件');
    }
  }
  ipcMain.handle('pi:memory', (event, action, value) => {
    requireChatWindow(event);
    const store = require('./plugins/memoryStore.cjs').memoryStore();
    if (action !== 'read') store.change(action, value);
    return store.snapshot();
  });
  ipcMain.handle('pi:extensions:search', (event, query) => {
    requireChatWindow(event);
    return searchPiPackages(query);
  });
  ipcMain.handle('pi:extensions:install', (event, source) => {
    requireChatWindow(event);
    return installPiPackage(source, getPackagesDir());
  });
}

module.exports = { registerPiPackageHandlers };
