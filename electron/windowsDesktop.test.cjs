const { createBinding, normalizeShortcuts, defaults } = require('./windowsShortcuts.cjs');
const { cropBounds } = require('./windowsCapture.cjs');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

function simulateWindows(file, modules) {
  const module = { exports: {} };
  runInNewContext(readFileSync(require.resolve(file), 'utf8'), {
    process: { platform: 'win32' }, module, console,
    require: name => modules[name] ?? require(name),
  });
  return module.exports;
}

it('migrates only the defaults stored by earlier Windows preview builds', () => {
  expect(normalizeShortcuts({ selectionShortcut: 'Command+Shift+C', chatShortcut: 'Command+R' })).toEqual(defaults);
  expect(normalizeShortcuts({ chatShortcut: 'Ctrl+Shift+F8' })).toEqual({ ...defaults, chatShortcut: 'Ctrl+Shift+F8' });
});

it('can apply settings repeatedly without losing a binding to another feature or invalid input', () => {
  const handlers = new Map();
  const api = {
    register(key, fn) {
      if (key === 'Alt+F12') throw Error('unsupported');
      if (handlers.has(key)) return false;
      handlers.set(key, fn);
      return true;
    },
    unregister(key) { handlers.delete(key); },
  };
  const chat = createBinding(api), selection = createBinding(api);
  const toggle = vi.fn(), pick = vi.fn();
  expect(chat.bind('Ctrl+Alt+R', toggle)).toBe(true);
  expect(chat.bind('Ctrl+Alt+R', toggle)).toBe(true);
  expect(selection.bind('Ctrl+Alt+C', pick)).toBe(true);
  for (const bad of ['', 'Command+R', 'R', 'Ctrl+', 'Ctrl+Alt+R', 'Alt+F12']) {
    expect(selection.bind(bad, pick)).toBe(false);
  }
  handlers.get('Ctrl+Alt+C')();
  expect(pick).toHaveBeenCalledTimes(1);
  expect(selection.bind('Alt+Space', pick)).toBe(true);
  expect(handlers.has('Ctrl+Alt+C')).toBe(false);
  selection.clear();
  selection.clear();
  handlers.get('Ctrl+Alt+R')();
  expect(toggle).toHaveBeenCalledTimes(1);
});

it('maps reverse and out-of-window drags to actual thumbnail pixels at fractional DPI', () => {
  const size = { width: 2560, height: 1440 };
  expect(cropBounds([0.75, 0.8, 0.25, 0.2], size)).toEqual({ x: 640, y: 288, width: 1280, height: 864 });
  expect(cropBounds([-0.3, -1, 1.5, 2], size)).toEqual({ x: 0, y: 0, ...size });
  for (const bad of [null, [], [0, 0, 0, 1], [0, 0, 1, NaN], [0, 0, Infinity, 1]]) {
    expect(cropBounds(bad, size)).toBeNull();
  }
});

it('scales native selection coordinates once, leaving Electron cursor coordinates alone', () => {
  const screen = {
    getCursorScreenPoint: () => ({ x: -300, y: 160 }),
    screenToDipPoint: vi.fn(({ x, y }) => ({ x: x / 2, y: y / 2 })),
  };
  const { resolveRefPoint } = simulateWindows('./selectionPosition.cjs', { electron: { screen } });
  const hook = { PositionLevel: { NONE: 0, MOUSE_SINGLE: 1 } };
  const native = { posLevel: 1, mousePosEnd: { x: -600, y: 304 } };
  expect(resolveRefPoint(native, hook).refPoint).toEqual({ x: -300, y: 160 });
  expect(resolveRefPoint({ posLevel: 0 }, hook).refPoint).toEqual({ x: -300, y: 160 });
  expect(screen.screenToDipPoint).toHaveBeenCalledTimes(1);
});

it('switches Windows selection modes without clipboard fallback, stale triggers or self selection', () => {
  const hook = new EventEmitter();
  Object.assign(hook, {
    start: vi.fn(() => true), stop: vi.fn(), cleanup: vi.fn(),
    disableClipboard: vi.fn(), setSelectionPassiveMode: vi.fn(), getCurrentSelection: vi.fn(),
  });
  const tip = {
    init() {}, setOnShow() {}, setOnHide() {}, ensureTipWindow() {}, destroyTipWindow() {},
    loadTipContent: async () => {}, showTip: vi.fn(async () => {}),
    isVisible: () => false, isPointInAppUi: () => false,
  };
  const globalShortcut = { register: vi.fn(() => true), unregister: vi.fn() };
  const api = simulateWindows('./selectionService.cjs', {
    electron: { app: {}, globalShortcut, screen: { getCursorScreenPoint: () => ({ x: 1, y: 1 }) } },
    './tipWindow.cjs': tip,
    'selection-hook': class { constructor() { return hook; } },
  });
  const data = { text: '示例', programName: 'notepad.exe' };
  api.applySelectionSettings({}, {});
  expect(hook.start).toHaveBeenCalledWith({ enableClipboard: false, selectionPassiveMode: true });
  const shortcut = globalShortcut.register.mock.calls[0][1];
  shortcut();
  hook.emit('text-selection', data);
  expect(tip.showTip).not.toHaveBeenCalled();
  hook.getCurrentSelection.mockReturnValue(data);
  shortcut();
  expect(tip.showTip).toHaveBeenCalledTimes(1);
  api.applySelectionSettings({ selectionTriggerMode: 'auto', selectionMaxLength: 3 }, {});
  expect(hook.setSelectionPassiveMode).toHaveBeenLastCalledWith(false);
  expect(globalShortcut.unregister).toHaveBeenCalledWith(defaults.selectionShortcut);
  shortcut();
  hook.emit('text-selection', { ...data, programName: 'DesktopFairy.exe' });
  hook.emit('text-selection', { ...data, text: '超过长度' });
  hook.emit('text-selection', data);
  expect(tip.showTip).toHaveBeenCalledTimes(2);
  expect(hook.start).toHaveBeenCalledTimes(1);
  api.applySelectionSettings({ selectionEnabled: false }, {});
  expect(hook.cleanup).toHaveBeenCalledTimes(1);
});
