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
writeFileSync(path.join(userData, 'da_settings.json'), '{"selectionEnabled":false}');
const originalGetPath = app.getPath.bind(app);
app.getPath = (name) => name === 'appData' ? profile : originalGetPath(name);
Object.defineProperty(app, 'isPackaged', { value: true });

const start = performance.now();
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const modelWindows = () => BrowserWindow.getAllWindows().filter((window) => window.getTitle() === 'DesktopFairy' ||
  (window.webContents.getURL().includes('/index.html') && !window.webContents.getURL().includes('window=')));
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
  await clickMenuItem('打开窗口');
  assert.deepEqual(BrowserWindow.getAllWindows().filter((window) =>
    window.webContents.getURL().includes('window=chat')).map(({ id }) => id), [chat.id]);
  assert.equal(modelWindows().length, 0, 'Opening chat instantiated the hidden model');

  await clickMenuItem('显示模型');
  const model = await until(() => modelWindows()[0], 'request the model');
  await until(() => model.isVisible() && model.webContents.executeJavaScript(
    '!!document.querySelector("canvas") && !document.querySelector(".live2d-status")',
  ), 'model visible and loaded');
  assert.deepEqual(model.getSize(), [80, 160]);
  assert.equal(JSON.parse(readFileSync(visibilityPath, 'utf8')).hidden, false);

  await clickMenuItem('隐藏模型');
  await until(() => !model.isVisible(), 'hide the model again');
  assert.equal(JSON.parse(readFileSync(visibilityPath, 'utf8')).hidden, true);
  await clickMenuItem('显示模型');
  await until(() => model.isVisible(), 'reuse already loaded model');
  assert.deepEqual(modelWindows().map(({ id }) => id), [model.id]);
  console.log('PASS hidden model startup, chat and manual model restore');
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
