// Invoked in a separate Electron process by the Windows workspace smoke test.
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const [mode, root, userData] = process.argv.slice(2);
app.setPath('userData', userData);
if (mode === 'second') {
  // Match the real main process's single-instance guard, before app.ready.
  app.setAppUserModelId('com.desktop.fairy');
  app.exit(app.requestSingleInstanceLock() ? 1 : 0);
} else {
  assert.equal(mode, 'seed');
  app.whenReady().then(() => {
    const { createSettingsStorage } = require(path.join(root, 'electron/settingsStorage.cjs'));
    const folder = path.join(userData, '模型 #1 100%');
    fs.cpSync(path.join(root + '.unpacked', 'dist/models/Hiyori'), folder, { recursive: true });
    const modelPath = path.join(folder, 'Hiyori.model3.json');
    const file = path.join(userData, 'da_settings.json');
    createSettingsStorage().writeSettings(file, {
      selectionEnabled: false, modelPath, customModels: [{ name: '测试模型', path: modelPath }],
      sshCredentials: [{ id: 'loopback', name: 'Local fixture', password: '测试凭据-fixture' }],
    });
    const disk = fs.readFileSync(file, 'utf8');
    assert.match(disk, /win32:v1:/);
    assert.doesNotMatch(disk, /测试凭据-fixture/);
    // Let Chromium persist the new profile's encryption key in Local State.
    app.quit();
  }).catch(error => { console.error(error); app.exit(1); });
}
