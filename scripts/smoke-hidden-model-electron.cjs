// Run with Electron; an optional first argument points to a packaged app.asar.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, Menu } = require('electron');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const profile = mkdtempSync(path.join(os.tmpdir(), 'df-hidden-model-'));
const userData = path.join(profile, 'desktop-fairy');
mkdirSync(userData);
const visibilityPath = path.join(userData, 'da_model_hidden.json');
writeFileSync(visibilityPath, '{"hidden":true}');
const savedLogin = process.platform === 'win32' && process.argv.includes('--saved-ssh');
const windowsTest = process.platform === 'win32' && (savedLogin || process.argv.includes('--workspace'))
  ? require('./fixtures/windows-workspace.cjs').windowsWorkspace(root, userData) : null;
const locked = process.platform === 'win32' && process.argv.includes('--locked-profile')
  ? require('./fixtures/windows-workspace.cjs').lockedProfile(userData) : null;
if (!windowsTest && !locked) writeFileSync(path.join(userData, 'da_settings.json'), '{"selectionEnabled":false}');
const originalGetPath = app.getPath.bind(app);
app.getPath = (name) => name === 'appData' ? profile : originalGetPath(name);
Object.defineProperty(app, 'isPackaged', { value: true });

const start = performance.now();
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Workspaces and models share the same document title at startup.
const modelWindows = () => BrowserWindow.getAllWindows().filter((window) => {
  const url = window.webContents.getURL();
  return url.includes('/index.html') && !new URL(url).searchParams.has('window');
});
const menuItem = (label) => Menu.getApplicationMenu()?.items[0]?.submenu?.items.find((item) => item.label === label);

async function until(check, label) {
  for (let i = 0; i < 250; i++) {
    const result = await check();
    if (result) return result;
    await delay(40);
  }
  throw new Error('Timed out: ' + label);
}

async function clickMenuItem(label) {
  const item = await until(() => menuItem(label), `menu item ${label}`);
  item.click();
}

function cpuTime() {
  if (process.platform === 'win32') return undefined;
  const byType = {};
  const metrics = app.getAppMetrics();
  // Electron's cumulative CPU metric is optional on macOS. Sample the same
  // process list with ps to cover entries that do not expose it.
  const rows = execFileSync('/bin/ps', ['-p', metrics.map(({ pid }) => pid).join(','), '-o', 'pid=,time='], {
    encoding: 'utf8',
  });
  const cpuSeconds = new Map(rows.trim().split('\n').map((line) => {
    const [pid, time] = line.trim().split(/\s+/);
    return [Number(pid), time.split(':').reduce((total, part) => total * 60 + Number(part), 0)];
  }));
  for (const { pid, type, cpu } of metrics) {
    const seconds = cpu.cumulativeCPUUsage ?? cpuSeconds.get(pid);
    if (seconds !== undefined) byType[type] = (byType[type] || 0) + Math.round(seconds * 1000);
  }
  assert(Number.isFinite(byType.Browser), 'Missing Electron main process CPU time');
  return byType;
}

// Exercise packaged IPC through the real workspace so routes and panel layouts
// can change without coupling the Windows build to a specific renderer tree.
async function verifyWorkspace(chat) {
  const { dialog } = require('electron');
  const invoke = (channel, payload = {}) => chat.webContents.executeJavaScript(
    `window.electronAPI.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload)})`
  );
  const vault = path.join(profile, '中文 笔记');
  mkdirSync(path.join(vault, '.obsidian'), { recursive: true });
  writeFileSync(path.join(vault, '测试.md'), '# 本地知识库\nDesktopFairy');
  const select = dialog.showOpenDialog;
  let base;
  try {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [vault] });
    [base] = await invoke('knowledge:select_vaults');
  } finally { dialog.showOpenDialog = select; }
  await until(async () => (await invoke('knowledge:list_bases')).some(row =>
    row.id === base.id && row.state === 'ready'), 'SQLite worker');
  const result = await invoke('knowledge:search', { baseIds: [base.id], query: '知识库' });
  assert.equal(result.hits[0].path, '测试.md');
  await invoke('knowledge:delete_base', { baseId: base.id });
  assert.match(readFileSync(path.join(vault, '测试.md'), 'utf8'), /DesktopFairy/);

  const { browser } = require(path.join(root, 'electron/browserService.cjs'));
  const server = require('node:http').createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<title>测试页面</title><p>DesktopFairy</p>');
  });
  server.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    const { tabId } = await invoke('browser:open', { url });
    const guest = await until(() => browser.tabs.get(tabId)?.wc, 'webview registered');
    await until(() => guest.getTitle() === '测试页面', 'local browser page');
    assert.equal(guest.getURL(), url);
    assert.equal((await invoke('browser:ui', { action: 'close', tabId })).ok, true);
    assert(!browser.tabs.has(tabId));
  } finally { server.close(); }
  console.log('PASS knowledge IPC, SQLite search, browser and webview');
}

require(path.join(root, 'electron/main.cjs'));
app.whenReady().then(async () => {
  await delay(Math.max(0, 3000 - (performance.now() - start)));
  console.log(JSON.stringify({ scenario: 'hidden-startup', elapsedMs: Math.round(performance.now() - start),
    modelWindows: modelWindows().length, cpuMs: cpuTime() }));
  assert.equal(modelWindows().length, 0, 'Startup instantiated a previously hidden model');
  assert(menuItem('显示模型'));

  const chat = await until(() => BrowserWindow.getAllWindows().find((window) =>
    window.isVisible() && window.webContents.getURL().includes('window=chat')), 'chat visible on startup');
  await until(() => chat.webContents.executeJavaScript('!!document.querySelector(".chat-app")'), 'chat rendered');
  if (process.platform === 'win32') {
    assert.equal(await chat.webContents.executeJavaScript('window.electronAPI.isWindows'), true);
    const bounds = chat.getBounds();
    const { workArea } = require('electron').screen.getDisplayMatching(bounds);
    assert(bounds.width <= workArea.width + 1 && bounds.height <= workArea.height + 1,
      JSON.stringify({ bounds, workArea }));
    if (locked) {
      await locked(chat);
      app.exit(0);
      return;
    }
    await until(() => chat.webContents.executeJavaScript("!!document.querySelector('.wb-quick button.ssh')"), 'workbench SSH action');
    assert.equal(await chat.webContents.executeJavaScript("document.querySelectorAll('.wb-quick button.term').length"), 0);
    assert.equal(await chat.webContents.executeJavaScript("document.querySelectorAll('.wb-quick button.chat').length"), 1);
    console.log('PASS Windows workbench offers chat and SSH without local PTY');
    if (savedLogin || process.argv.includes('--temporary-ssh')) {
      await require('./fixtures/windows-workspace.cjs').verifySsh(root, chat, until, userData, !savedLogin, false);
      app.exit(0);
      return;
    }
    assert(menuItem('截图询问'));
    assert(menuItem('截图复制'));
    chat.close();
    await until(() => !chat.isVisible(), 'workspace hidden');
    if (windowsTest) {
      await chat.webContents.executeJavaScript('window.electronAPI.invoke("chat:topics:list")');
      await windowsTest.restore(chat, until);
      chat.close();
      await until(() => !chat.isVisible(), 'workspace hidden after restore');
    }
  }
  await clickMenuItem('打开窗口');
  assert(chat.isVisible());
  assert.deepEqual(BrowserWindow.getAllWindows().filter((window) =>
    window.webContents.getURL().includes('window=chat')).map(({ id }) => id), [chat.id]);
  assert.equal(modelWindows().length, 0, 'Opening chat instantiated the hidden model');

  await clickMenuItem('显示模型');
  const model = await until(() => modelWindows()[0], 'request the model');
  await until(() => model.isVisible() && model.webContents.executeJavaScript(
    '!!document.querySelector("canvas") && !document.querySelector(".live2d-status")',
  ), 'model visible and loaded').catch(async error => {
    console.error('Model status:', await model.webContents.executeJavaScript('document.querySelector(".live2d-status")?.textContent'));
    throw error;
  });
  if (process.platform === 'win32') {
    // On fractional DPI, getSize() can include an extra DIP at a rounded
    // window edge. Repeated moves must preserve the actual viewport size.
    const evaluate = source => model.webContents.executeJavaScript(source);
    const size = () => evaluate('[innerWidth, innerHeight]');
    const origin = model.getPosition();
    const { x, y } = require('electron').screen.getDisplayMatching(model.getBounds()).workArea;
    for (let i = 0; i <= 12; i++) {
      await evaluate('window.electronAPI.windowSetPosition(' + (x + 40 + i) + ',' + (y + 40 + i) + ')');
    }
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    assert.deepEqual(await size(), [80, 160]);
    await evaluate('window.electronAPI.windowSetPosition(' + origin.join(',') + ')');
    assert(model.isAlwaysOnTop());
    console.log('PASS repeated Windows model moves preserve viewport size');
  } else {
    assert.deepEqual(model.getSize(), [80, 160]);
  }
  assert.equal(JSON.parse(readFileSync(visibilityPath, 'utf8')).hidden, false);

  await clickMenuItem('隐藏模型');
  await until(() => !model.isVisible(), 'hide the model again');
  assert.equal(JSON.parse(readFileSync(visibilityPath, 'utf8')).hidden, true);
  await clickMenuItem('显示模型');
  await until(() => model.isVisible(), 'reuse already loaded model');
  assert.deepEqual(modelWindows().map(({ id }) => id), [model.id]);
  console.log('PASS hidden model startup, chat and manual model restore');
  if (windowsTest) await windowsTest.verify(chat, until);
  if (process.argv.includes('--workspace')) await verifyWorkspace(chat);
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
