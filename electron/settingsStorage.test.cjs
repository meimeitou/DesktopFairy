const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSettingsStorage } = require('./settingsStorage.cjs');

let dir;
let file;
let entries;
let secrets;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktopfairy-settings-'));
  file = path.join(dir, 'da_settings.json');
  entries = new Map();
  let nextId = 0;
  secrets = {
    write(value) {
      const reference = String(++nextId);
      entries.set(reference, value);
      return reference;
    },
    read(reference) {
      if (!entries.has(reference)) throw new Error('Keychain item unavailable');
      return entries.get(reference);
    },
    remove(reference) {
      entries.delete(reference);
    },
  };
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it('migrates provider, search, legacy and SSH secrets and cleans old backups', () => {
  const legacy = {
    apiKey: 'legacy-key',
    providers: [{ id: 'provider', apiKey: 'model-key' }],
    webSearch: { provider: 'brave', braveApiKey: 'brave-key', tavilyApiKey: 'tavily-key' },
    sshCredentials: [{ id: 'credential', password: 'ssh-password' }],
    sshHosts: [{ id: 'host', password: 'ssh-password', proxyJumpPassword: 'jump-password' }],
    sshRecent: [{ host: { password: 'recent-password' } }],
  };
  const backupDir = path.join(dir, 'terminal-assistant-migration-v1');
  fs.mkdirSync(backupDir);
  const backup = path.join(backupDir, 'renderer-settings.json');
  fs.writeFileSync(file, JSON.stringify(legacy));
  fs.writeFileSync(backup, JSON.stringify(legacy));

  createSettingsStorage(secrets).migrateSettingsSecrets(file);

  expect(createSettingsStorage(secrets).readSettings(file)).toEqual(legacy);
  for (const value of entries.values()) {
    expect(fs.readFileSync(file, 'utf8')).not.toContain(value);
    expect(fs.readFileSync(backup, 'utf8')).not.toContain(value);
  }
  expect(entries.size).toBe(7);
  expect(JSON.parse(fs.readFileSync(backup)).providers).toEqual([{ id: 'provider' }]);
  createSettingsStorage(secrets).migrateSettingsSecrets(file);
  expect(entries.size).toBe(7);
});

it('keeps the prior secrets readable when a settings write fails and replaces them on retry', () => {
  const storage = createSettingsStorage(secrets);
  const before = { providers: [{ id: 'p', apiKey: 'first-key' }], sshCredentials: [{ password: 'old-password' }] };
  const after = { providers: [{ id: 'p', apiKey: 'new-key' }], sshCredentials: [] };
  storage.writeSettings(file, before);
  const temporary = file + '.terminal-migration.tmp';
  fs.mkdirSync(temporary);
  expect(() => storage.writeSettings(file, after)).toThrow();
  expect(createSettingsStorage(secrets).readSettings(file)).toEqual(before);
  expect([...entries.values()]).toEqual(['first-key', 'old-password']);

  fs.rmdirSync(temporary);
  storage.writeSettings(file, after);
  expect(createSettingsStorage(secrets).readSettings(file)).toEqual(after);
  expect([...entries.values()]).toEqual(['new-key']);
});

it('preserves legacy settings on Keychain failure and refuses to overwrite unreadable references', () => {
  const legacy = { apiKey: 'legacy-key' };
  fs.writeFileSync(file, JSON.stringify(legacy));
  expect(() => createSettingsStorage({
    ...secrets,
    write() { throw new Error('Keychain locked'); },
  }).migrateSettingsSecrets(file)).toThrow('Keychain locked');
  expect(JSON.parse(fs.readFileSync(file))).toEqual(legacy);

  createSettingsStorage(secrets).migrateSettingsSecrets(file);
  const persisted = fs.readFileSync(file, 'utf8');
  entries.clear();
  expect(() => createSettingsStorage(secrets).writeSettings(file, {})).toThrow('Keychain item unavailable');
  expect(fs.readFileSync(file, 'utf8')).toBe(persisted);
});

describe('Windows settings', () => {
  const { createWindowsSecrets } = require('./windowsSettingsSecrets.cjs');
  const storage = () => createSettingsStorage(createWindowsSecrets(() => safeStorage));
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from('encrypted/' + text),
    decryptString(bytes) {
      if (!bytes.toString().startsWith('encrypted/')) throw new Error('Cannot decrypt');
      return bytes.toString().slice('encrypted/'.length);
    },
  };

  it('round trips nested credentials across restarts and removes obsolete values', () => {
    const initial = { providers: [{ apiKey: '密钥-123' }], sshCredentials: [{ password: 'old-password' }] };
    fs.writeFileSync(file, JSON.stringify(initial));
    storage().migrateSettingsSecrets(file);
    const disk = fs.readFileSync(file, 'utf8');
    expect(disk).toContain('win32:v1:');
    expect(disk).not.toMatch(/密钥-123|old-password/);
    expect(storage().readSettings(file)).toEqual(initial);
    const next = { providers: [{ apiKey: 'rotated' }] };
    storage().writeSettings(file, next);
    expect(storage().readSettings(file)).toEqual(next);
    expect(fs.readFileSync(file, 'utf8')).not.toContain(JSON.parse(disk).providers[0].apiKey.$desktopFairyKeychain);
  });

  it('refuses redacted writes after a locked startup even if Windows later unlocks', () => {
    const settings = { sshCredentials: [{ id: 'host', password: 'kept' }], theme: 'dark' };
    storage().writeSettings(file, settings);
    const original = fs.readFileSync(file, 'utf8');
    let unlocked = false;
    const store = createSettingsStorage(createWindowsSecrets(() => ({
      ...safeStorage, isEncryptionAvailable: () => unlocked,
    })));
    expect(() => store.migrateSettingsSecrets(file)).toThrow(/暂停保存/);
    unlocked = true;
    expect(() => store.writeSettings(file, { theme: 'light' })).toThrow(/原 Windows 账户/);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(storage().readSettings(file)).toEqual(settings);
  });

  it('allows retry after a failed new encryption without exposing native error details', () => {
    let failed = true;
    const store = createSettingsStorage(createWindowsSecrets(() => ({
      ...safeStorage,
      encryptString(value) {
        if (failed) throw Error('native error on ' + value);
        return safeStorage.encryptString(value);
      },
    })));
    const before = { theme: 'light' };
    const next = { ...before, apiKey: 'sensitive' };
    store.writeSettings(file, before);
    expect(() => store.writeSettings(file, next)).toThrow(/^Windows 凭据加密失败，请稍后重试$/);
    expect(store.readSettings(file)).toEqual(before);
    failed = false;
    store.writeSettings(file, next);
    expect(fs.readFileSync(file, 'utf8')).not.toContain('sensitive');
    expect(storage().readSettings(file)).toEqual(next);
  });

  it('fails closed when encryption is unavailable or existing credentials cannot be read', () => {
    const locked = createSettingsStorage(createWindowsSecrets(() => ({ isEncryptionAvailable: () => false })));
    expect(() => locked.writeSettings(file, { apiKey: 'sensitive' })).toThrow('加密暂不可用');
    expect(fs.existsSync(file)).toBe(false);
    for (const ref of [null, '', undefined, 'mac-reference', 'win32:v1:?', 'win32:v1:YWJj']) {
      const disk = JSON.stringify({ apiKey: { $desktopFairyKeychain: ref } });
      fs.writeFileSync(file, disk);
      expect(() => storage().readSettings(file)).toThrow();
      expect(() => storage().writeSettings(file, {})).toThrow();
      expect(fs.readFileSync(file, 'utf8')).toBe(disk);
    }
  });
});
