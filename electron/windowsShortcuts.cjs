// Early Windows previews saved the macOS defaults even though neither
// accelerator was registered. Migrate those two values on first use.
const defaults = { chatShortcut: 'Ctrl+Alt+R', selectionShortcut: 'Ctrl+Alt+C' };

function normalizeShortcuts(settings) {
  if (!settings.chatShortcut || settings.chatShortcut === 'Command+R') settings.chatShortcut = defaults.chatShortcut;
  if (!settings.selectionShortcut || settings.selectionShortcut === 'Command+Shift+C') settings.selectionShortcut = defaults.selectionShortcut;
  return settings;
}

// Each owner releases only its own accelerator. Registering a replacement
// first keeps the working binding intact if another app already uses it.
function createBinding(globalShortcut) {
  let active;
  function clear() {
    if (active) globalShortcut.unregister(active);
    active = undefined;
  }
  function bind(key, handler) {
    if (typeof key !== 'string' || !/^(?:(?:Ctrl|Control|Alt|Shift|Super|CommandOrControl)\+)+(?:[a-z0-9]|Space|F(?:[1-9]|1\d|2[0-4]))$/i.test(key)) return false;
    if (key.toLowerCase() === active?.toLowerCase()) return true;
    try {
      if (!globalShortcut.register(key, handler)) return false;
    } catch {
      return false;
    }
    clear();
    active = key;
    return true;
  }
  return { bind, clear };
}

module.exports = { createBinding, defaults, normalizeShortcuts };
