const fs = require('node:fs');
const path = require('node:path');
const fields = new Set(require('./settingsSecretFields.json'));
const keychain = process.platform === 'win32'
  ? require('./windowsSettingsSecrets.cjs').createWindowsSecrets()
  : require('./settingsKeychain.cjs');
const { atomicWrite } = require('./terminalAssistantMigration.cjs');

const referenceKey = '$desktopFairyKeychain';

function transformSecrets(value, transform) {
  if (Array.isArray(value)) return value.map((item) => transformSecrets(item, transform));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key, fields.has(key) ? transform(item) : transformSecrets(item, transform),
  ]));
}

function redactSettings(settings) {
  return transformSecrets(settings, () => undefined);
}

function readSettingsJson(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('设置文件不是有效的 JSON');
  }
}

function createSettingsStorage(secrets = keychain) {
  const cache = new Map();

  function resolve(reference) {
    if (!cache.has(reference)) cache.set(reference, secrets.read(reference));
    return cache.get(reference);
  }

  function readSecret(value) {
    if (value?.[referenceKey] || (secrets.verifyBeforeMigration && value && typeof value === 'object')) {
      return resolve(value[referenceKey]);
    }
    return value;
  }

  function readSettings(file) {
    return transformSecrets(readSettingsJson(file), readSecret);
  }

  function writeSettings(file, settings) {
    const previous = new Map();
    try {
      transformSecrets(readSettingsJson(file), (value) => {
        const reference = value?.[referenceKey];
        const plain = readSecret(value);
        if (reference) previous.set(plain, reference);
      });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    const used = new Map();
    const created = [];
    try {
      const disk = transformSecrets(settings, (value) => {
        if (typeof value !== 'string' || !value) return typeof value === 'string' ? value : undefined;
        let reference = used.get(value) || previous.get(value);
        if (!reference) {
          reference = secrets.write(value);
          created.push(reference);
          cache.set(reference, value);
        }
        used.set(value, reference);
        return { [referenceKey]: reference };
      });
      atomicWrite(file, disk);
    } catch (error) {
      for (const reference of created) {
        cache.delete(reference);
        secrets.remove(reference);
      }
      throw error;
    }
    const retained = new Set(used.values());
    for (const reference of previous.values()) {
      if (retained.has(reference)) continue;
      cache.delete(reference);
      secrets.remove(reference);
    }
  }

  function migrateSettingsSecrets(file) {
    let disk;
    try {
      disk = readSettingsJson(file);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    let hasPlaintext = false;
    // Check Windows references before any terminal migration can mutate the file.
    transformSecrets(disk, (value) => {
      if (secrets.verifyBeforeMigration) readSecret(value);
      if (typeof value === 'string' && value) hasPlaintext = true;
    });
    if (hasPlaintext) writeSettings(file, readSettings(file));

    // Old terminal migration backups and temporary files may still hold plaintext.
    const backup = path.join(path.dirname(file), 'terminal-assistant-migration-v1');
    for (const legacy of [
      path.join(backup, path.basename(file)),
      path.join(backup, path.basename(file) + '.tmp'),
      path.join(backup, 'renderer-settings.json'),
      file + '.host-conv.tmp',
      file + '.terminal-migration.tmp',
    ]) {
      if (!fs.statSync(legacy, { throwIfNoEntry: false })?.isFile()) continue;
      const before = readSettingsJson(legacy);
      const after = redactSettings(before);
      if (JSON.stringify(before) !== JSON.stringify(after)) atomicWrite(legacy, after);
    }
  }

  return { readSettings, writeSettings, migrateSettingsSecrets };
}

module.exports = { ...createSettingsStorage(), createSettingsStorage, redactSettings };
