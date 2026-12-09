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
