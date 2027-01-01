// Keep the settings:load:sync contract. Electron's Windows safeStorage is
// available after app.ready, so resolve it on use, not when main is imported.
const prefix = 'win32:v1:';

function createWindowsSecrets(getStorage = () => require('electron').safeStorage) {
  // The renderer may already have fallen back to a redacted cache. A later
  // successful decrypt must not let that stale copy overwrite the original.
  let readFailure;
  function availableStorage() {
    const storage = getStorage();
    if (!storage?.isEncryptionAvailable()) throw new Error('Windows 凭据加密暂不可用');
    return storage;
  }

  return {
    verifyBeforeMigration: true,
    write(value) {
      if (readFailure) throw readFailure;
      const storage = availableStorage();
      try {
        const encrypted = storage.encryptString(value);
        if (encrypted?.length) return prefix + encrypted.toString('base64');
      } catch {
        // Native errors may include details of the failed operation.
      }
      throw new Error('Windows 凭据加密失败，请稍后重试');
    },
    read(reference) {
      if (readFailure) throw readFailure;
      try {
        if (typeof reference === 'string' && reference.startsWith(prefix)) {
          const encoded = reference.slice(prefix.length);
          const encrypted = Buffer.from(encoded, 'base64');
          if (encrypted.length && encrypted.toString('base64') === encoded) {
            const value = availableStorage().decryptString(encrypted);
            if (typeof value === 'string' && value.length) return value;
          }
        }
      } catch {
        // Treat a locked profile and a damaged reference as read-only.
      }
      readFailure = Object.assign(new Error(
        '无法读取已保存的 Windows 凭据。为保护原设置，已暂停保存。请使用原 Windows 账户登录后重新启动应用。',
      ), { code: 'WINDOWS_CREDENTIALS_LOCKED' });
      throw readFailure;
    },
    // The ciphertext lives in the reference. Atomic replacement of the
    // settings file removes it, with no external keychain entry to delete.
    remove() {},
  };
}

module.exports = { createWindowsSecrets };
