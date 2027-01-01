const fs = require('node:fs/promises');
const { win32 } = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { windowsEnvironment } = require('./windowsEnvironment.cjs');

const exec = promisify(execFile);
const unsupported = new Set(['EPERM', 'ENOSYS', 'EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'UNKNOWN']);

// Both names are in the same directory. File.Move without overwrite preserves
// a file created by someone else after the transfer's final destination check.
const move = [
  'try { [System.IO.File]::Move($env:DF_PART, $env:DF_TARGET) }',
  'catch { if (Test-Path -LiteralPath $env:DF_TARGET) { exit 2 }; exit 1 }',
].join(' ');

async function publishNewDownload(part, target, run = exec) {
  if (win32.dirname(part) !== win32.dirname(target)) throw Error('下载临时文件与目标目录不一致');
  try {
    await fs.link(part, target);
  } catch (error) {
    if (error.code === 'EEXIST') throw Error('目标文件已变化，请重试');
    if (!unsupported.has(error.code)) throw error;

    // Some removable volumes and SMB servers don't implement hard links.
    // Pass paths only as data, never as PowerShell syntax.
    const env = windowsEnvironment(process.env);
    const exe = win32.join(env.SYSTEMROOT || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    try {
      await run(exe, ['-NoProfile', '-NonInteractive', '-Command', move], {
        env: { ...env, DF_PART: part, DF_TARGET: target }, windowsHide: true, timeout: 20000,
      });
    } catch (e) {
      if (e.code === 2) throw Error('目标文件已变化，请重试');
      throw Error('无法在当前目录完成下载，请核对目标文件或改用其他磁盘');
    }
    return;
  }
  await fs.unlink(part);
}

module.exports = { publishNewDownload };
