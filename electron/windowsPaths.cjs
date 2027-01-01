const { win32 } = require('node:path');

function validName(name) {
  // Win32 also reserves device names with an extension, superscript digits
  // and spaces before the first dot. A colon selects an NTFS data stream.
  return typeof name === 'string' && !!name && name.length <= 255 &&
    !/[<>:"/\\|?*\x00-\x1f\x7f]|[. ]$/.test(name) &&
    !/^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i.test(name);
}

function absoluteWindowsPath(file) {
  if (typeof file !== 'string' || !file) return false;
  const normalized = file.replaceAll('/', '\\');
  const drive = /^[a-z]:\\/i.test(normalized);
  const parts = normalized.slice(drive ? 3 : 2).split('\\');
  if (parts.at(-1) === '') parts.pop();
  if (!drive && (!normalized.startsWith('\\\\') || parts.length < 2)) return false;
  return parts.every(validName);
}

// Single downloads go through Save As. Never silently rename a whole batch.
function suggestedDownloadName(name) {
  if (validName(name)) return name;
  const clean = name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').replace(/[. ]+$/, '_');
  if (validName(clean)) return clean;
  return validName('_' + clean) ? '_' + clean : 'download';
}

function checkDownloadNames(names) {
  const seen = new Set();
  for (const name of names) {
    if (!validName(name)) throw Error('远程名称不适用于 Windows，请在远端重命名后下载：' + name);
    const key = name.toUpperCase();
    if (seen.has(key)) throw Error('Windows 目标文件名冲突，请分别下载或先重命名：' + name);
    seen.add(key);
  }
}

function expandWindowsHome(file, home) {
  if (typeof file !== 'string') return file;
  const prefix = /^(?:~|%USERPROFILE%)(?:[\\/]|$)/i.exec(file);
  return prefix ? win32.join(home, file.slice(prefix[0].length)) : file;
}

// Project paths are stored with forward slashes. Resolve home shortcuts
// before saving so a later chat uses the exact directory that was verified.
function windowsResourcePath(value, home) {
  if (typeof value !== 'string' || /[\x00-\x1f]/.test(value)) throw Error('无效的 Windows 路径');
  const input = value.replace(/^"([^"]+)"$/, '$1');
  const normalized = win32.normalize(expandWindowsHome(input, home));
  if (!absoluteWindowsPath(normalized)) throw Error('请使用盘符绝对路径或完整的 UNC 共享路径');
  const root = win32.parse(normalized).root;
  return (normalized === root ? root : normalized.replace(/\\$/, '')).replaceAll('\\', '/');
}

function windowsAgentSocket(env) {
  return env.SSH_AUTH_SOCK || '\\\\.\\pipe\\openssh-ssh-agent';
}

module.exports = { absoluteWindowsPath, suggestedDownloadName, checkDownloadNames, expandWindowsHome, windowsResourcePath, windowsAgentSocket };
