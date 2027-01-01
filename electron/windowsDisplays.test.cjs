const { EventEmitter } = require('node:events');
const { workAreaFor, fitWindow, watchDisplays, moveWindow, logicalBounds } = require('./windowsDisplays.cjs');

const left = { bounds: { x: -1440, y: -120, width: 1440, height: 900 },
  workArea: { x: -1392, y: -120, width: 1392, height: 900 }, scaleFactor: 1.5 };
const primary = { bounds: { x: 0, y: 0, width: 1200, height: 900 },
  workArea: { x: 0, y: 0, width: 1200, height: 860 }, scaleFactor: 1 };
function setup(displays = [left, primary]) {
  return Object.assign(new EventEmitter(), {
    getAllDisplays: () => displays,
    getCursorScreenPoint: () => ({ x: 300, y: 100 }),
    getDisplayNearestPoint: () => primary,
  });
}
function windowAt(bounds) {
  return { isDestroyed: () => false, isMaximized: () => false, isMinimized: () => false,
    isFullScreen: () => false, getMinimumSize: () => [640, 520], setMinimumSize: vi.fn(),
    getBounds: () => bounds, getContentSize: () => [bounds.width, bounds.height], setBounds: vi.fn() };
}

it('preserves the model viewport and user-resized chat across fractional-DPI moves', () => {
  let actual = { x: 101, y: 101, width: 81, height: 161 };
  const win = {
    ...windowAt(actual), getBounds: () => actual, getContentSize: () => [80, 160],
    setBounds: vi.fn(({ x, y, width, height }) => {
      actual = { x, y, width: width + (x & 1), height: height + (y & 1) };
    }),
  };
  for (let x = 100; x <= 112; x++) moveWindow(win, x, x, true);
  expect(actual).toMatchObject({ width: 80, height: 160 });
  actual = { x: 0, y: 0, width: 720, height: 580 };
  for (let x = 101; x <= 111; x++) moveWindow(win, x, x);
  expect(logicalBounds(win)).toEqual({ x: 111, y: 111, width: 720, height: 580 });
  actual = { ...actual, width: 840, height: 600 };
  moveWindow(win, 120, 120);
  expect(actual).toMatchObject({ width: 840, height: 600 });
});

it('uses the largest overlap and falls back to the cursor only after disconnection', () => {
  const screen = setup();
  expect(workAreaFor(screen, { x: -30, y: 50, width: 900, height: 640 })).toEqual(primary.workArea);
  expect(workAreaFor(screen, { x: -1050, y: -80, width: 1100, height: 700 })).toEqual(left.workArea);
  expect(workAreaFor(screen, { x: 5500, y: 100, width: 900, height: 700 })).toEqual(primary.workArea);
});

it('keeps the model at logical size on a negative origin and avoids the taskbar', () => {
  const model = windowAt({ x: -1440, y: -140, width: 80, height: 160 });
  fitWindow(setup(), model, true);
  expect(model.setBounds).toHaveBeenCalledWith({ x: -1392, y: -120, width: 80, height: 160 });
});

it('coalesces display changes and recovers both windows without showing hidden windows', () => {
  vi.useFakeTimers();
  try {
    const screen = setup([primary]);
    const chat = windowAt({ x: -1400, y: 10, width: 1380, height: 900 });
    const model = windowAt({ x: -80, y: 800, width: 80, height: 160 });
    const hide = vi.fn();
    const stop = watchDisplays(screen, () => ({ chat, model }), hide);
    screen.emit('display-removed');
    screen.emit('display-metrics-changed');
    vi.advanceTimersByTime(250);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(chat.setBounds).toHaveBeenCalledWith(primary.workArea);
    expect(model.setBounds).toHaveBeenCalledWith({ x: 0, y: 700, width: 80, height: 160 });
    screen.emit('display-added');
    stop();
    vi.runAllTimers();
    expect(hide).toHaveBeenCalledTimes(1);
    expect(screen.eventNames()).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it('keeps chat above the taskbar when the scaled desktop is shorter than its usual minimum', () => {
  const small = { ...primary, workArea: { x: 0, y: 0, width: 854, height: 448 } };
  const win = windowAt({ x: 0, y: 0, width: 854, height: 520 });
  fitWindow(setup([small]), win);
  expect(win.setMinimumSize).toHaveBeenCalledWith(640, 448);
  expect(win.setBounds).toHaveBeenCalledWith(small.workArea);
  win.getMinimumSize = () => [640, 448];
  fitWindow(setup([primary]), win);
  expect(win.setMinimumSize).toHaveBeenLastCalledWith(640, 520);
});

it('does not unmaximize, restore, or resize a window that already fits', () => {
  const win = windowAt({ x: 100, y: 100, width: 700, height: 640 });
  fitWindow(setup(), win);
  for (const field of ['isMaximized', 'isMinimized', 'isDestroyed', 'isFullScreen']) {
    fitWindow(setup(), { ...win, getBounds: () => { throw Error('should skip'); }, [field]: () => true });
  }
  expect(win.setBounds).not.toHaveBeenCalled();
});
