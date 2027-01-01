// Run on the packaged Windows resources, with no existing user profile.
const { app, BrowserWindow, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(process.argv[2]);
const load = file => require(path.join(root, 'electron', file));
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'df-displays-')));
app.on('window-all-closed', () => {});

async function run() {
  const { fitWindow, watchDisplays } = load('windowsDisplays.cjs');
  const { isStableInstall, verifySignatures } = load('windowsUpdate.cjs');
  const channel = require(path.join(root, 'package.json')).windowsUpdateChannel;
  const exe = path.resolve(root, '../../DesktopFairy.exe');
  if (!channel) {
    const handlers = {};
    load('updateService.cjs').registerUpdateHandlers({ handle: (key, fn) => { handlers[key] = fn; } });
    assert.equal((await handlers['update:check']()).manual, true);
    assert.equal((await handlers['update:install']()).ok, false);
    assert.equal(isStableInstall(app, channel), false);
    if (process.argv.includes('--unsigned')) {
      const setup = path.resolve('setup.exe');
      assert(fs.existsSync(exe) && fs.existsSync(setup));
      await assert.rejects(verifySignatures(exe, setup, require(path.join(root, 'package.json')).version));
      console.log('PASS unsigned package rejected');
    }
    console.log('PASS preview manual updates only');
  } else {
    assert.equal(channel, 'stable');
  }

  const displays = screen.getAllDisplays();
  console.log('Displays', JSON.stringify(displays.map(d => ({ area: d.workArea, scale: d.scaleFactor }))));
  const target = displays.find(d => d.id !== screen.getPrimaryDisplay().id) || displays[0];
  const chat = new BrowserWindow({ width: 720, height: 560, show: false });
  const model = new BrowserWindow({ width: 80, height: 160, frame: false, show: false, resizable: false });
  const stop = watchDisplays(screen, () => ({ chat, model }), () => {});
  const check = (win, area) => {
    const b = win.getBounds();
    assert(b.x >= area.x - 1 && b.y >= area.y - 1 &&
      b.x + b.width <= area.x + area.width + 1 && b.y + b.height <= area.y + area.height + 1,
      JSON.stringify({ bounds: b, area }));
  };
  try {
    for (const w of [chat, model]) {
      w.setPosition(target.workArea.x + 24, target.workArea.y + 24);
      fitWindow(screen, w, w === model);
      check(w, target.workArea);
      assert(!w.isVisible());
    }
    if (process.argv.includes('--wait-for-removal')) {
      assert(displays.length >= 2, 'A second active display is required');
      chat.showInactive();
      model.showInactive();
      console.log('Ready to remove the secondary display');
      for (let i = 0; i < 180 && screen.getAllDisplays().length === displays.length; i++) await delay(500);
      assert(screen.getAllDisplays().length < displays.length, 'No display removed');
      await delay(1000);
      for (const w of [chat, model]) check(w, screen.getPrimaryDisplay().workArea);
      console.log('PASS live monitor removal');
    }
    console.log('PASS window placement');
  } finally {
    stop();
    chat.destroy();
    model.destroy();
  }
}

app.whenReady().then(run).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
