// Use an isolated profile and synthetic screen. Never read the user's
// clipboard or their desktop in CI. --desktop captures a dedicated test VM.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, globalShortcut, desktopCapturer, screen, nativeImage } = require('electron');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'df-ocr '));
app.setPath('userData', profile);
app.setPath('temp', profile);
const load = file => require(path.join(root, 'electron', file));
app.on('window-all-closed', () => {});

async function drag(cancel) {
  const capture = process.platform === 'win32'
    ? load('screenshotService.cjs').captureRegion(() => [])
    : load('windowsCapture.cjs').captureWindowsRegion();
  const control = async () => {
    for (let i = 0; i < 250; i++) {
      const overlay = BrowserWindow.getAllWindows().find(w =>
        w.isVisible() && w.webContents.getURL().endsWith('/windowsCapture.html'));
      if (!overlay) { await delay(50); continue; }
      if (cancel) overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      else {
        for (const [type, x, y] of [['mouseDown', 30, 40], ['mouseMove', 360, 165], ['mouseUp', 360, 165]]) {
          overlay.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
        }
      }
      return;
    }
    throw Error('No capture overlay');
  };
  const [result] = await Promise.all([capture, control()]);
  if (cancel) assert.equal(result, null);
  else {
    const png = result.path ? nativeImage.createFromPath(result.path) : nativeImage.createFromBuffer(result);
    if (result.path) fs.unlinkSync(result.path);
    assert(!png.isEmpty());
    assert(png.getSize().width > 0);
  }
}

// Dedicated interactive test machine only. Exercise the global accelerator
// against a selected, known string in a separate application, not Electron.
async function selectFixture() {
  const tip = load('tipWindow.cjs');
  const SelectionHook = require(path.join(root, 'node_modules/selection-hook'));
  const read = SelectionHook.prototype.getCurrentSelection;
  let triggered = false, selected = false, shown = false;
  tip.setOnShow(() => { shown = true; });
  SelectionHook.prototype.getCurrentSelection = function () {
    triggered = true;
    const data = read.call(this);
    selected = data?.text?.trim() === 'DesktopFairy selection test';
    return data;
  };
  const form = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName PresentationFramework
    Add-Type -AssemblyName System.Windows.Forms
    $win = New-Object Windows.Window
    $win.Width = 420
    $win.Height = 150
    $win.Topmost = $true
    $inputBox = New-Object Windows.Controls.TextBox
    $inputBox.Text = 'DesktopFairy selection test'
    $inputBox.FontSize = 18
    $win.Content = $inputBox
    $timer = New-Object Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromMilliseconds(1000)
    $timer.Add_Tick({
      $timer.Stop()
      $null = $win.Activate()
      $null = $inputBox.Focus()
      $inputBox.SelectAll()
      [System.Windows.Forms.Cursor]::Position = [System.Drawing.Point]::new([int]$win.Left+80, [int]$win.Top+47)
      if (!$inputBox.IsKeyboardFocused) { $win.Close(); return }
      [System.Windows.Forms.SendKeys]::SendWait('^%c')
      $close.Start()
    })
    $close = New-Object Windows.Threading.DispatcherTimer
    $close.Interval = [TimeSpan]::FromMilliseconds(4500)
    $close.Add_Tick({ $win.Close() })
    $timer.Start()
    $null = $win.ShowDialog()
  `;
  try {
    await require('node:util').promisify(require('node:child_process').execFile)(
      path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-STA', '-Command', form], { windowsHide: true, timeout: 35000 });
  } finally {
    SelectionHook.prototype.getCurrentSelection = read;
  }
  assert(triggered, 'Windows did not dispatch the global accelerator');
  assert(selected, 'Windows accessibility provider did not return the fixture selection');
  assert(shown, 'No toolbar: ' + load('selectionService.cjs').getAccessibilityStatus().lastTipError);
  tip.hideTip();
  console.log('PASS external selection via global shortcut');
}

async function run() {
  const win = new BrowserWindow({ show: false, width: 800, height: 350, useContentSize: true });
  await win.loadURL('data:text/html,<body style="background:white;font:60px Arial;padding:40px">DESKTOP 1234</body>');
  const image = nativeImage.createFromDataURL(await win.webContents.executeJavaScript(`(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 350;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 800, 350);
    ctx.fillStyle = "#111";
    ctx.font = "60px Arial";
    ctx.fillText("DESKTOP 1234", 50, 110);
    return canvas.toDataURL();
  })()`));
  assert(!image.isEmpty());
  if (process.platform === 'win32') {
    const chat = load('chatShortcutService.cjs');
    const selection = load('selectionService.cjs');
    const deps = { loadURL: w => w.loadURL('about:blank'), toggle: () => {} };
    try {
      assert(chat.applyChatShortcutSettings({ chatShortcut: 'Ctrl+Alt+F10' }, deps));
      const result = selection.applySelectionSettings({ selectionShortcut: 'Ctrl+Alt+C' }, deps);
      assert(result.hookReady && result.shortcutRegistered, result.hookLoadError || 'Selection hook or accelerator unavailable');
      assert(globalShortcut.isRegistered('Ctrl+Alt+C'));
      if (process.argv.includes('--desktop')) await selectFixture();
      selection.applySelectionSettings({ selectionTriggerMode: 'auto' }, deps);
      assert(!globalShortcut.isRegistered('Ctrl+Alt+C'));
      assert(globalShortcut.isRegistered('Ctrl+Alt+F10'));
      console.log('PASS native selection hook and global shortcuts');
    } finally {
      selection.stopAll();
      chat.stopChatShortcut();
    }
    const ocr = load('ocrService.cjs');
    assert(ocr.isOcrAvailable());
    const { clipboard } = require('electron');
    const service = load('screenshotService.cjs');
    const picker = load('windowsCapture.cjs');
    const originalPick = picker.captureWindowsRegion, originalWrite = clipboard.writeText;
    const before = fs.readdirSync(service.getScreenshotDir());
    let copied = null;
    try {
      clipboard.writeText = text => { copied = text; };
      picker.captureWindowsRegion = async () => image.toPNG();
      const text = await service.screenshotCopyText(() => []);
      assert.match(text, /1234/);
      assert.equal(copied, text);
      picker.captureWindowsRegion = async () => null;
      assert.equal(await service.screenshotCopyText(() => []), null);
      assert.equal(copied, text);
      assert.deepEqual(fs.readdirSync(service.getScreenshotDir()), before);
      console.log('PASS Windows OCR, clipboard write, cancellation and temporary file cleanup');
    } finally {
      picker.captureWindowsRegion = originalPick;
      clipboard.writeText = originalWrite;
    }
  }
  if (process.argv.includes('--desktop')) {
    win.show();
    await delay(400);
  } else {
    desktopCapturer.getSources = async () => screen.getAllDisplays().map(d => ({
      display_id: String(d.id), thumbnail: image,
    }));
  }
  await drag(false);
  await drag(true);
  console.log('PASS crop and cancel');
}

app.whenReady().then(run).then(() => app.exit(0), err => {
  console.error(err);
  app.exit(1);
});
