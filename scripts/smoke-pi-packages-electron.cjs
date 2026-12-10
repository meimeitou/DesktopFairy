// Verify Pi SDK installation and local package discovery against source or app.asar.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');
const { pathToFileURL } = require('node:url');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-pi-package-smoke-'));
app.setPath('userData', path.join(temp, 'profile'));
const git = path.join(temp, 'git-fixture');
const publicRepo = 'https://example.invalid/desktopfairy/pi-package';
const npmSource = 'npm:pi-web-core@0.1.1';

async function until(check, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error('Timed out: ' + label);
}

async function enableFromSettings(win, source) {
  let settings = null;
  ipcMain.on('settings:load:sync', (event) => { event.returnValue = settings && JSON.stringify(settings); });
  ipcMain.handle('settings:sync', (_event, value) => { settings = value; return { persisted: true }; });
  for (const channel of ['chat:topics:list', 'agent:skills:scan', 'mcp:servers:list', 'knowledge:list_bases', 'agent:skills:list', 'live2d:list_models']) {
    ipcMain.handle(channel, () => []);
  }
  for (const channel of ['live2d:command', 'live2d:bubble', 'chat:topics:ensure_default', 'browser:ui']) ipcMain.handle(channel, () => null);
  const page = (expression) => win.webContents.executeJavaScript(expression);
  const click = (text) => until(() => page(`{
    const button = [...document.querySelectorAll('button')].find(
      item => item.textContent.trim() === ${JSON.stringify(text)} && !item.disabled && item.checkVisibility());
    button?.click();
    Boolean(button);
  }`), text);
  const selectView = (label) => until(() => page(`{
    const tab = [...document.querySelectorAll('[role="tab"]')].find(
      item => item.textContent.trim().startsWith(${JSON.stringify(label)}) && item.checkVisibility());
    if (tab && tab.getAttribute('aria-selected') !== 'true') {
      tab.focus();
      tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    tab?.getAttribute('aria-selected') === 'true';
  }`), label);
  await win.loadFile(path.join(root, 'dist/index.html'), { query: { window: 'chat', view: 'settings' } });
  await click('工具');
  await click('Pi 扩展');
  await selectView('已安装');
  await until(() => page(`{
    const rows = [...document.querySelectorAll('ul[aria-label="已安装的扩展"] li')];
    rows.length === 3 && ['todo', 'pi-web-core', 'Pi MCP'].every(name => rows.some(row =>
      row.querySelector('p')?.textContent === name && row.textContent.includes('内置') && !row.querySelector('button')));
  }`), 'built-in extensions listed without management actions');
  assert(!settings?.piExtensions?.length);
  await selectView('发现扩展');
  await page('document.querySelector(\'section[aria-label="Pi 扩展"] summary\').click()');
  await page(`{
    const input = document.querySelector('input[aria-label="Pi 包来源"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(source)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  await click('安装 Pi 包');
  const installed = await until(() => settings?.piExtensions?.[0], 'package saved from settings');
  assert.equal(installed.enabled, false);
  await selectView('已安装');
  await click('启用');
  const enabled = await until(() => settings?.piExtensions?.find((entry) => entry.enabled), 'package enabled from settings');
  if (process.env.DESKTOPFAIRY_PI_NPM_TEST === '1') {
    await selectView('发现扩展');
    async function search(name) {
      await page(`{
        const input = document.querySelector('input[aria-label="搜索 Pi 扩展"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(name)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }`);
      await click('搜索');
    }
    const resultButton = (label) => `document.querySelector('button[aria-label="${label}"]')`;
    await search('pi-web-core');
    await until(() => page(`${resultButton('pi-web-core 已内置')}?.disabled`), 'built-in package cannot be installed again from search');
    await search('pi-subagents');
    await until(() => page(`{
      const button = ${resultButton('安装 pi-subagents')};
      button?.click();
      Boolean(button);
    }`), 'install pi-subagents from search results');
    const fromSearch = await until(() => settings?.piExtensions?.find((entry) => entry.source === 'npm:pi-subagents'), 'catalog install saved');
    assert.equal(fromSearch.enabled, false);
    await until(() => page(`${resultButton('pi-subagents 已安装')}?.disabled`), 'catalog result marked installed');
    await selectView('已安装');
    await until(() => page(`[...document.querySelectorAll('ul[aria-label="已安装的扩展"] li')].some(
      row => row.textContent.includes('npm:pi-subagents') && row.textContent.includes('未启用'))`), 'catalog package listed as disabled');
    await selectView('发现扩展');
    await until(() => page(`${resultButton('pi-subagents 已安装')}?.disabled`), 'catalog results retained across tabs');
    console.log('PASS Pi catalog search and install from settings');
  }
  return enabled.path;
}

app.whenReady().then(async () => {
  fs.mkdirSync(git);
  fs.writeFileSync(path.join(git, 'package.json'), JSON.stringify({
    name: 'desktopfairy-pi-package-fixture', type: 'module', pi: { extensions: ['./hello.mjs'] },
  }));
  fs.copyFileSync(path.join(__dirname, 'fixtures/piHelloExtension.mjs'), path.join(git, 'hello.mjs'));
  const gitCommand = (...args) => execFileSync('git', args, { cwd: git, stdio: 'pipe' });
  gitCommand('init', '-q');
  gitCommand('add', '.');
  gitCommand('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Pi fixture');
  gitCommand('tag', 'v1');
  // Route a normal HTTPS Git source to the isolated repository while testing.
  Object.assign(process.env, {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(git).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: publicRepo,
  });

  const win = new BrowserWindow({
    show: false, webPreferences: { preload: path.join(root, 'electron/preload.cjs'), contextIsolation: true },
  });
  const packagesDir = path.join(temp, 'managed');
  require(path.join(root, 'electron/ai/piPackageService.cjs')).registerPiPackageHandlers(ipcMain, {
    getChatWindow: () => win,
    getPackagesDir: () => packagesDir,
  });
  await win.loadURL('data:text/html,<title>Pi package fixture</title>');
  const install = (source) => win.webContents.executeJavaScript(`electronAPI.invoke("pi:extensions:install", ${JSON.stringify(source)})`);
  await assert.rejects(install('git:file:///tmp/extension'), /HTTPS Git/);
  const [gitEntry, duplicate] = await Promise.all([
    install(`${publicRepo}@v1`), install('git:example.invalid/desktopfairy/pi-package@v1'),
  ]);
  assert.deepEqual(gitEntry, duplicate);
  const npmEntry = process.env.DESKTOPFAIRY_PI_NPM_TEST === '1' ? await install(npmSource) : null;
  for (const entry of [gitEntry, npmEntry].filter(Boolean)) {
    assert(entry.path.startsWith(fs.realpathSync(packagesDir) + path.sep));
    assert.equal(entry.enabled, false);
  }
  const outsider = new BrowserWindow({
    show: false, webPreferences: { preload: path.join(root, 'electron/preload.cjs'), contextIsolation: true },
  });
  await outsider.loadURL('data:text/html,<title>Other window</title>');
  await assert.rejects(outsider.webContents.executeJavaScript(
    `electronAPI.invoke("pi:extensions:install", ${JSON.stringify(npmSource)})`,
  ), /只有聊天窗口/);
  outsider.destroy();
  const enabledGit = process.env.DESKTOPFAIRY_PI_SETTINGS_TEST === '1'
    ? await enableFromSettings(win, `${publicRepo}@v1`)
    : gitEntry.path;
  assert.equal(enabledGit, gitEntry.path);

  const sdkPath = path.join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/index.js');
  const { DefaultResourceLoader, SettingsManager } = await import(pathToFileURL(sdkPath).href);
  const loader = new DefaultResourceLoader({
    cwd: temp, agentDir: temp, settingsManager: SettingsManager.inMemory(),
    noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true,
    additionalExtensionPaths: [enabledGit, ...(npmEntry ? [npmEntry.path] : [])],
  });
  await loader.reload();
  const { extensions, errors } = loader.getExtensions();
  assert.deepEqual(errors, []);
  const tools = new Map(extensions.flatMap(({ tools }) => [...tools]));
  const greeting = await tools.get('pi_hello').definition.execute('fixture', { name: 'DesktopFairy' });
  assert.equal(greeting.content[0].text, 'Hello, DesktopFairy!');
  if (npmEntry) assert(tools.has('web_search') && tools.has('web_fetch'));
  console.log(`PASS Pi package install: Git${npmEntry ? ' and npm' : ''}, disabled by default, sender checked, package tools loaded`);
  win.destroy();
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
