// Match environment keys case-insensitively, but never pass through the
// entire Electron environment (including provider tokens and NODE_OPTIONS).
const keep = new Set([
  'ALLUSERSPROFILE', 'APPDATA', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)',
  'COMMONPROGRAMW6432', 'COMPUTERNAME', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH',
  'LOCALAPPDATA', 'NUMBER_OF_PROCESSORS', 'OS', 'PATH', 'PATHEXT',
  'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PROCESSOR_LEVEL', 'PROCESSOR_REVISION',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PSMODULEPATH',
  'PUBLIC', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERDOMAIN',
  'USERNAME', 'USERPROFILE', 'WINDIR', 'SSH_AUTH_SOCK', 'LANG', 'EDITOR', 'VISUAL',
]);

function windowsEnvironment(source) {
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    const name = key.toUpperCase();
    if (keep.has(name) && value) env[name] = value;
  }
  return env;
}

module.exports = { windowsEnvironment };
