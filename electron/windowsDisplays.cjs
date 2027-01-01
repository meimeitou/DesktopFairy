const { MIN_CHAT_WIDTH, MIN_CHAT_HEIGHT } = require('./chatWindowBounds.cjs');

// Electron window bounds and workArea are already in device-independent
// pixels, including monitors left of / above the primary display.
function workAreaFor(screen, bounds) {
  let best, largest = 0;
  for (const display of screen.getAllDisplays()) {
    const { x, y, width, height } = display.bounds;
    const w = Math.min(x + width, bounds.x + bounds.width) - Math.max(x, bounds.x);
    const h = Math.min(y + height, bounds.y + bounds.height) - Math.max(y, bounds.y);
    if (w > 0 && h > 0 && w * h > largest) {
      largest = w * h;
      best = display;
    }
  }
  return (best || screen.getDisplayNearestPoint(screen.getCursorScreenPoint())).workArea;
}

// At fractional scaling Electron rounds both edges of the outer rectangle.
// Feeding that size back through setPosition can grow a window on every move.
// The frameless model's viewport is its intended size. For a framed chat,
// keep the requested outer size until the native size changes independently.
const moves = new WeakMap();

function logicalBounds(win, model = false) {
  const bounds = win.getBounds();
  if (model) {
    const [width, height] = win.getContentSize();
    return { ...bounds, width, height };
  }
  const last = moves.get(win);
  if (last && last.actual.width === bounds.width && last.actual.height === bounds.height) {
    return { ...bounds, width: last.width, height: last.height };
  }
  moves.delete(win);
  return bounds;
}

function moveWindow(win, x, y, model = false) {
  const { width, height } = logicalBounds(win, model);
  win.setBounds({ x, y, width, height });
  if (!model) moves.set(win, { width, height, actual: win.getBounds() });
}

function fitWindow(screen, win, model = false) {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isMaximized() || win.isFullScreen()) return;
  const bounds = logicalBounds(win, model);
  const area = workAreaFor(screen, bounds);
  // Windows enforces BrowserWindow's minimum before applying setBounds.
  // Shrink that minimum first on small work areas and restore it on larger ones.
  if (!model) {
    const [currentWidth, currentHeight] = win.getMinimumSize();
    const minWidth = Math.min(MIN_CHAT_WIDTH, area.width);
    const minHeight = Math.min(MIN_CHAT_HEIGHT, area.height);
    if (currentWidth !== minWidth || currentHeight !== minHeight) win.setMinimumSize(minWidth, minHeight);
  }
  const width = model ? bounds.width : Math.min(bounds.width, area.width);
  const height = model ? bounds.height : Math.min(bounds.height, area.height);
  const x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - width));
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  if (bounds.x !== x || bounds.y !== y || bounds.width !== width || bounds.height !== height) {
    win.setBounds({ x, y, width, height });
  }
}

function watchDisplays(screen, getWindows, hideTip) {
  let timer;
  const events = ['display-added', 'display-removed', 'display-metrics-changed'];
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const { chat, model } = getWindows();
      hideTip();
      fitWindow(screen, chat);
      fitWindow(screen, model, true);
    }, 200);
  };
  for (const event of events) screen.on(event, refresh);
  return () => {
    clearTimeout(timer);
    for (const event of events) screen.removeListener(event, refresh);
  };
}

module.exports = { workAreaFor, fitWindow, watchDisplays, logicalBounds, moveWindow };
