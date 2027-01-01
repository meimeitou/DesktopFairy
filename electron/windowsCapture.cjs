const path = require('node:path');

// The overlay reports fractions of its viewport. The thumbnail may have a
// different pixel density from the overlay (including per-monitor scaling).
function cropBounds(area, { width, height }) {
  if (!Array.isArray(area) || area.length !== 4 || !area.every(Number.isFinite)) return null;
  const edge = (value, size) => Math.round(Math.max(0, Math.min(1, value)) * size);
  const x = edge(Math.min(area[0], area[2]), width);
  const y = edge(Math.min(area[1], area[3]), height);
  const right = edge(Math.max(area[0], area[2]), width);
  const bottom = edge(Math.max(area[1], area[3]), height);
  if (right - x < 2 || bottom - y < 2) return null;
  return { x, y, width: right - x, height: bottom - y };
}

async function captureWindowsRegion() {
  const { BrowserWindow, desktopCapturer, screen } = require('electron');
  const displays = screen.getAllDisplays();
  const pixels = axis => Math.max(...displays.map(d => Math.round(d.size[axis] * d.scaleFactor)));
  const sources = await desktopCapturer.getSources({
    types: ['screen'], thumbnailSize: { width: pixels('width'), height: pixels('height') },
  });
  const overlays = [];
  let timer;
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const cancel = () => finish(null);
  try {
    // Capture all screens before showing any overlay. No full screenshot
    // touches disk. Only the cropped PNG leaves this function.
    for (const display of displays) {
      const source = sources.find(s => s.display_id === String(display.id))
        || (displays.length === 1 && sources.length === 1 ? sources[0] : null);
      if (!source || source.thumbnail.isEmpty()) throw Error('无法获取屏幕图像，请检查屏幕捕获权限');
      const win = new BrowserWindow({
        ...display.bounds, show: false, frame: false, thickFrame: false,
        resizable: false, movable: false, skipTaskbar: true, hasShadow: false,
        roundedCorners: false, enableLargerThanScreen: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      overlays.push({ win, display, image: source.thumbnail });
      win.setAlwaysOnTop(true, 'screen-saver');
      win.once('closed', cancel);
      win.webContents.once('render-process-gone', cancel);
      win.webContents.on('before-input-event', (_event, input) => {
        if (input.key === 'Escape') cancel();
      });
    }
    timer = setTimeout(cancel, 90000);
    screen.on('display-added', cancel);
    screen.on('display-removed', cancel);
    screen.on('display-metrics-changed', cancel);
    await Promise.all(overlays.map(async ({ win, image }) => {
      await win.loadFile(path.join(__dirname, 'windowsCapture.html'));
      await win.webContents.executeJavaScript('loadScreen(' + JSON.stringify(image.toDataURL()) + ')');
      win.webContents.executeJavaScript('selection').then(area => {
        const rect = cropBounds(area, image.getSize());
        finish(rect && image.crop(rect).toPNG());
      }).catch(cancel);
    }));
    const active = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    for (const { win, display } of overlays) {
      win.setBounds(display.bounds);
      win.showInactive();
    }
    const front = overlays.find(o => o.display.id === active.id) || overlays[0];
    front.win.show();
    front.win.focus();
    return await result;
  } finally {
    clearTimeout(timer);
    screen.removeListener('display-added', cancel);
    screen.removeListener('display-removed', cancel);
    screen.removeListener('display-metrics-changed', cancel);
    for (const { win } of overlays) if (!win.isDestroyed()) win.destroy();
  }
}

module.exports = { captureWindowsRegion, cropBounds };
