const windows = require('./contextWindows.json');

function resolveContextWindow(modelName = '', override) {
  if (Number.isSafeInteger(override) && override >= 4096 && override <= 10000000) return override;
  const name = String(modelName || '').trim().toLowerCase();
  return windows.prefixes.find(([prefix]) => name.includes(prefix))?.[1] ?? windows.default;
}

module.exports = { resolveContextWindow };
