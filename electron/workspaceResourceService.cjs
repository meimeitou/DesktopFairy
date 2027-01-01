const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { promisify } = require('node:util');
const { windowsResourcePath } = require('./windowsPaths.cjs');

function absolute(value, paths) {
  if (typeof value !== 'string' || !paths.isAbsolute(value) || /[\x00-\x1f]/.test(value)) throw new Error('请使用绝对目录路径');
  return value;
}

const percent = (used, total) => total ? Math.round(100 * used / total) : null;

function cpuTicks() {
  return os.cpus().reduce(([busy, total], { times }) => {
    const sum = Object.values(times).reduce((a,b) => a+b,0);
    return [busy + sum - times.idle, total + sum];
  }, [0, 0]);
}

async function stats(connection) {
  if (!connection) {
    const before = cpuTicks();
    const disk = await fs.statfs(os.homedir());
    await new Promise(resolve => setTimeout(resolve, 240));
    const after = cpuTicks();
    return { cpu: percent(after[0]-before[0], after[1]-before[1]),
      memory: percent(os.totalmem()-os.freemem(),os.totalmem()),
      disk: percent(disk.blocks-disk.bavail,disk.blocks), account: os.userInfo().username };
  }
  // Only fixed, read-only probes. Missing /proc on non-Linux hosts leaves the corresponding values blank.
  const command = [
    "awk '/^cpu / { printf \"%.0f %.0f\\n\", $2+$3+$4+$7+$8+$9, $5+$6; exit }' /proc/stat 2>/dev/null",
    "sleep 0.25",
    "awk '/^cpu / { printf \"%.0f %.0f\\n\", $2+$3+$4+$7+$8+$9, $5+$6; exit }' /proc/stat 2>/dev/null",
    "awk '/^MemTotal:/ { t=$2 } /^MemAvailable:/ && t { print \"mem\", 100-100*$2/t }' /proc/meminfo 2>/dev/null",
    "df -Pk / | awk 'NR==2 { print \"disk\", $5 }'",
  ].join('; ');
  const { stdout } = await require('./sshService.cjs').execOnSavedHost(connection, command, 10000);
  const ticks = [...stdout.matchAll(/^([\d.e+]+) ([\d.e+]+)$/gm)];
  const busy = ticks[1]?.[1] - ticks[0]?.[1];
  const value = key => Math.round(parseFloat(stdout.match(new RegExp('^'+key+' ([0-9.]+)','m'))?.[1]));
  return { cpu:percent(busy, busy + (ticks[1]?.[2] - ticks[0]?.[2])), memory:value('mem'), disk:value('disk') };
}

async function inspect({ hostId, path: folder, action }) {
  const local = hostId === 'local';
  if (!hostId || typeof hostId !== 'string') throw new Error('请选择主机');
  const ssh = require('./sshService.cjs');
  const connection = local ? null : ssh.resolveSshConnection(require('./settingsSnapshot.cjs').getSnapshot(), { hostId }).connectParams;
  if (action === 'metrics') return stats(connection);
  const windows = local && process.platform === 'win32';
  if (windows && folder) folder = windowsResourcePath(folder, os.homedir());
  const directories = action === 'directories';
  const fromHome = directories && typeof folder === 'string' && /^~(\/|$)/.test(folder);
  const paths = local ? path : path.posix;
  if (folder && !fromHome) absolute(folder, paths);
  const read = async sftp => {
    const call = (method, ...args) => promisify(sftp[method]).call(sftp, ...args);
    const home = !folder || fromHome ? (local ? os.homedir() : await call('realpath', '.')) : null;
    const root = absolute(fromHome ? paths.join(home, folder.slice(2)) : folder || home, paths);
    const displayPath = windows ? root.replaceAll('\\', '/') : root;
    if (action === 'verify') {
      const info = await (local ? fs.stat(root) : call('stat', root));
      if (!info.isDirectory()) throw new Error('请选择有效目录');
      if (local) await fs.access(root, fs.constants.X_OK);
      return { path:displayPath };
    }
    if (action === 'preview') {
      const info = await (local ? fs.stat(root) : call('stat', root));
      if (!info.isFile() || info.size > 512 * 1024) throw new Error('仅支持预览 512 KB 以内的文本文件');
      const bytes = await (local ? fs.readFile(root) : call('readFile', root));
      if (bytes.includes(0)) throw new Error('无法预览二进制文件');
      return { content:bytes.toString('utf8') };
    }
    let branch;
    let entries = local
      ? (await fs.readdir(root, {withFileTypes:true})).map(f => ({name:f.name, directory:f.isDirectory()}))
      : (await call('readdir',root)).filter(f => f.filename && !['.','..'].includes(f.filename) && !f.filename.includes('/'))
        .map(f => ({name:f.filename, directory:f.attrs.isDirectory(), size:f.attrs.size}));
    // The picker does not need per-file stats or a git HEAD read.
    if (directories) entries = entries.filter(e => e.directory);
    else {
      if (local) {
        for (const item of entries.filter(f => !f.directory).slice(0,150)) {
          item.size = (await fs.lstat(path.join(root,item.name)).catch(() => null))?.size;
        }
      }
      if (entries.some(e => e.directory && e.name === '.git')) {
        const head = paths.join(root,'.git','HEAD');
        const info = await (local ? fs.lstat(head) : call('lstat',head)).catch(() => null);
        if (info?.isFile() && info.size < 1024) {
          const content = await (local ? fs.readFile(head) : call('readFile',head)).catch(() => '');
          branch = content.toString().trim().split('ref: refs/heads/')[1];
        }
      }
    }
    entries.sort((a,b) => Number(b.directory)-Number(a.directory) || a.name.localeCompare(b.name));
    return { path: displayPath, entries, branch };
  };
  return local ? read() : ssh.withSftp(connection,read);
}

function registerResourceHandlers(ipcMain) {
  ipcMain.handle('resource:inspect', async ({ sender }, input) => {
    try {
      if (input.action === 'cwd') {
        const remote = input.sessionId?.startsWith('ssh_');
        const service = remote ? require('./sshService.cjs') : require('./ptyService.cjs');
        const session = service.getOwnedSession(input.sessionId, sender);
        require('./terminalSessionState.cjs').assertTab(session,input.tabId);
        if (!session.commandHistory?.trustedCwd) throw new Error('终端尚未报告工作目录');
        return { path:absolute(session.commandHistory.trustedCwd, remote ? path.posix : path) };
      }
      if (input.action === 'pick-directory' || input.action === 'open-directory') {
        if (process.platform !== 'win32' || input.hostId !== 'local') throw Error('仅支持 Windows 本机目录');
        const { BrowserWindow, dialog, shell } = require('electron');
        if (input.action === 'pick-directory') {
          const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(sender), {
            title: '选择项目目录', properties: ['openDirectory'],
            defaultPath: input.path ? path.normalize(windowsResourcePath(input.path, os.homedir())) : os.homedir(),
          });
          if (result.canceled || !result.filePaths.length) return { canceled: true };
          return await inspect({ hostId: 'local', action: 'verify', path: result.filePaths[0] });
        }
        if (!input.path) throw Error('请选择目录');
        const folder = await inspect({ ...input, action: 'verify' });
        const error = await shell.openPath(path.normalize(folder.path));
        if (error) throw Error(error);
        return folder;
      }
      return await inspect(input);
    }
    catch (error) { return { error: error.message || '无法访问主机' }; }
  });
}
module.exports = { inspect, registerResourceHandlers };
