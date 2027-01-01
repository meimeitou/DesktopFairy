// Run via Electron with an optional packaged app.asar as the first argument.
// The SSH server, keys, home, transferred files and settings are all local fixtures.
const { app, BrowserWindow, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { generateKeyPairSync } = require('node:crypto');
const { serveSftp } = require('./fixtures/sftp.cjs');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df 终端 '));
app.setPath('userData', dir);
const load = file => require(path.join(root, 'electron', file));
const windows = process.platform === 'win32';

async function until(test, label) {
  for (let i = 0; i < 500; i++) {
    const result = await test();
    if (result) return result;
    await delay(40);
  }
  throw Error('Timeout: ' + label);
}

async function localTerminal(shell) {
  const pty = load('ptyService.cjs');
  const handlers = {};
  let output = '';
  const sender = { isDestroyed: () => false, send(channel, frame) {
    if (channel === 'pty:output') output += frame.data;
  } };
  const invoke = (name, args) => handlers['pty:' + name]({ sender }, args);
  pty.registerPtyHandlers({ ipcMain: { handle(name, fn) { handlers[name] = fn; } } });
  const cwd = path.join(dir, '工作 目录%20');
  fs.mkdirSync(cwd, { recursive: true });
  const { sessionId } = await invoke('create', { shell, cwd, tabId: 'smoke', cols: 100, rows: 32 });
  const session = pty.getOwnedSession(sessionId, sender);
  try {
    await until(() => session.control.state() === 'ready', 'trusted shell prompt');
    load('workspaceResourceService.cjs').registerResourceHandlers({ handle(name, fn) { handlers[name] = fn; } });
    const project = await handlers['resource:inspect']({ sender }, { action: 'cwd', sessionId, tabId: 'smoke' });
    assert.equal(project.path, session.commandHistory.trustedCwd, project.error);
    assert.equal(path.resolve(session.commandHistory.trustedCwd), path.resolve(cwd));
    await invoke('resize', { sessionId, cols: 120, rows: 36 });
    const run = command => pty.runCommandInSession(sessionId, command, 12000);
    const result = await run("printf '中文输出\\n'");
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /中文输出/);
    const failed = await run('(exit 7)');
    assert.equal(failed.exitCode, 7);
    await invoke('input', { sessionId, data: 'partial' });
    await assert.rejects(run('echo blocked'));
    await invoke('input', { sessionId, data: '\x03' });
    await until(() => session.control.state() === 'ready', 'prompt after Ctrl+C');
    await invoke('input', { sessionId, data: "echo manual-test\r" });
    await until(() => output.includes('manual-test') && session.control.state() === 'ready', 'manual command');
    assert(!output.includes(session.promptToken));
    console.log('PASS local PTY, CWD, resize, command, status and Ctrl+C:', path.basename(session.shellName));
  } finally {
    await invoke('kill', { sessionId });
    assert.throws(() => pty.getOwnedSession(sessionId, sender));
  }
}

async function windowsDownloads(call, waitJob, downloads, contents, kept) {
  const { shell } = require('electron');
  const fsp = require('node:fs/promises');
  const { link } = fsp;
  const { showItemInFolder } = shell;
  const target = path.join(downloads, "报告 [1] & $test 100%.txt");
  const raced = path.join(downloads, '同名.txt');
  let revealed;
  try {
    shell.showItemInFolder = file => { revealed = file; };
    assert.equal(kept.fileName, '项目 A (1)');
    await call('reveal', { id: kept.id, path: 'ignored' });
    // TEMP can contain a Windows 8.3 alias. Group downloads resolve the native path.
    assert.equal(revealed, path.join(await fsp.realpath(downloads), kept.fileName));
    await assert.rejects(call('reveal', { id: 'missing' }), /已完成/);

    // The SSH fixture aliases a POSIX-only name to real bytes on the test disk.
    const remotePath = '/报告:11?.txt';
    await assert.rejects(call('download', { paths: [remotePath, '/stall.txt'] }), /远程名称/);
    dialog.showSaveDialog = async () => ({ filePath: 'C:\\NUL.txt' });
    await assert.rejects(call('download', { remotePath }), /下载路径无效/);
    dialog.showSaveDialog = async (_owner, options) => {
      assert.equal(options.defaultPath, '报告_11_.txt');
      return { filePath: target };
    };
    // Emulate only the unsupported hard link. The fallback runs on Windows.
    fsp.link = async (from, to) => {
      if (to !== target && to !== raced) return link(from, to);
      if (to === raced) fs.writeFileSync(to, 'keep', { flag: 'wx' });
      throw Object.assign(Error('No hard links'), { code: 'ENOTSUP' });
    };
    await call('download', { remotePath });
    const finished = await waitJob('completed');
    assert.equal(finished.fileName, path.basename(target));
    assert.equal(fs.readFileSync(target, 'utf8'), contents);
    await call('reveal', { id: finished.id });
    assert.equal(revealed, target);
    fs.unlinkSync(target);
    await assert.rejects(call('reveal', { id: finished.id }), /已移动/);

    dialog.showSaveDialog = async () => ({ filePath: raced });
    await call('download', { remotePath });
    const failed = await until(async () => {
      const job = (await call('transfers')).at(-1);
      return job.status === 'failed' && job;
    }, 'destination appeared during publication');
    assert.match(failed.error, /目标文件已变化/);
    assert.equal(fs.readFileSync(raced, 'utf8'), 'keep');
    await assert.rejects(call('reveal', { id: failed.id }), /已完成/);
    assert(!fs.readdirSync(downloads).some(name => name.endsWith('.part')));
    console.log('PASS Windows Save As, reveal, no-hard-link fallback, concurrent file preservation and cleanup');
  } finally {
    fsp.link = link;
    shell.showItemInFolder = showItemInFolder;
  }
}

async function transfer() {
  const { Server, utils } = require(path.join(root, 'node_modules/ssh2'));
  const ssh = load('sshService.cjs');
  const remote = path.join(dir, 'server');
  // Opt in only on an isolated Windows VM with an existing local drive share.
  const unc = windows && process.argv.includes('--unc');
  if (unc) assert.match(dir, /^[A-Za-z]:\\/);
  const local = unc ? '\\\\localhost\\' + dir[0] + '$' + dir.slice(2) : dir;
  const source = path.join(local, '项目 A');
  const downloads = path.join(local, '下载');
  for (const folder of [remote, path.join(source, '子目录'), downloads]) fs.mkdirSync(folder, { recursive: true });
  const note = path.join('子目录', '记录.txt');
  const contents = '测试 UTF-8\n'.repeat(10000);
  fs.writeFileSync(path.join(source, note), contents);
  fs.writeFileSync(path.join(remote, 'stall.txt'), 'stall');
  if (unc) {
    const { inspect } = load('workspaceResourceService.cjs');
    const project = { hostId:'local', path:source };
    assert.equal((await inspect({...project, action:'verify'})).path, source.replaceAll('\\', '/'));
    assert((await inspect(project)).entries.some(item => item.name === '子目录' && item.directory));
    const preview = await inspect({ ...project, action:'preview', path:path.join(source, note) });
    assert.equal(preview.content, contents);
    console.log('PASS localhost UNC project validation, listing and preview');
  }
  const generate = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  const hostKey = generate(), identity = generate();
  const privateKeyPath = path.join(local, '测试 key');
  fs.writeFileSync(privateKeyPath, identity, { mode: 0o600 });
  let stalled = false;
  const server = new Server({ hostKeys: [hostKey] }, client => {
    client.on('error', () => {});
    client.on('authentication', ctx => {
      if (ctx.method === 'publickey' && ctx.key.data.equals(utils.parseKey(identity).getPublicSSH()) &&
          (!ctx.signature || utils.parseKey(identity).verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)) ctx.accept();
      else ctx.reject(['publickey']);
    });
    client.on('ready', () => client.on('session', accept => {
      const channel = accept();
      channel.on('exec', (_ok, reject) => reject());
      channel.on('pty', ok => ok());
      channel.on('shell', ok => { const stream = ok(); stream.pipe(stream); });
      channel.on('sftp', ok => serveSftp(ok(), remote, utils.sftp, {
        aliases: new Map([['/报告:11?.txt', '/项目 A/子目录/记录.txt']]),
        disconnect: () => client.end(), onStall: () => { stalled = true; },
      }));
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const win = new BrowserWindow({ show: false });
  const sender = win.webContents;
  const handlers = {};
  const ipcMain = { handle(name, fn) { handlers[name] = fn; } };
  ssh.configureSshHostVerifier(async ({ key }) => assert(key.equals(utils.parseKey(hostKey).getPublicSSH())));
  ssh.registerSshHandlers({ ipcMain });
  load('sftpTransferService.cjs').register(ipcMain);
  const input = { host: '127.0.0.1', port: server.address().port, user: 'test', authMethod: 'privateKey', privateKeyPath, tabId: 'remote' };
  const { showOpenDialog, showSaveDialog } = dialog;
  try {
    const connected = await handlers['ssh:create']({ sender }, input);
    assert(connected.sessionId, connected.error);
    const target = { sessionId: connected.sessionId, tabId: input.tabId };
    const { stream } = ssh.getOwnedSession(target.sessionId, sender);
    const echoed = once(stream, 'data');
    handlers['ssh:input']({ sender }, { ...target, data: '远端输入\r' });
    assert.equal(String((await echoed)[0]), '远端输入\r');
    const call = (op, data = {}) => handlers['sftp:' + op]({ sender }, { ...target, ...data });
    const waitJob = status => until(async () => {
      const job = (await call('transfers')).at(-1);
      if (job.status === 'failed') throw Error(job.error);
      return job.status === status && job;
    }, 'transfer ' + status);
    dialog.showOpenDialog = async (_owner, options) => {
      assert(options.properties.includes('openDirectory'));
      if (windows) assert(!options.properties.includes('openFile'));
      return { filePaths: [source] };
    };
    const { token } = await call('select', { directory: true });
    await call('upload', { token, dir: '/' });
    assert.equal((await waitJob('completed')).remotePath, '/项目 A');
    assert.equal(fs.readFileSync(path.join(remote, '项目 A', note), 'utf8'), contents);
    const listing = await call('list', { dir: '/项目 A' });
    assert.equal(listing.entries[0].name, '子目录');
    dialog.showOpenDialog = async () => ({ filePaths: [downloads] });
    await call('download', { remotePath: '/项目 A' });
    await waitJob('completed');
    assert.equal(fs.readFileSync(path.join(downloads, '项目 A', note), 'utf8'), contents);
    await call('download', { remotePath: '/项目 A' });
    const conflict = await waitJob('conflict');
    await call('resolve', { id: conflict.id, choice: 'keep' });
    const kept = await waitJob('completed');
    assert.equal(fs.readFileSync(path.join(downloads, '项目 A (1)', note), 'utf8'), contents);
    const single = path.join(downloads, '单个文件.txt');
    dialog.showSaveDialog = async () => ({ filePath: single });
    await call('download', { remotePath: '/项目 A/子目录/记录.txt' });
    await waitJob('completed');
    assert.equal(fs.readFileSync(single, 'utf8'), contents);
    if (windows) await windowsDownloads(call, waitJob, downloads, contents, kept);
    if (unc) console.log('PASS UNC private key, upload, folder and single-file downloads');
    dialog.showSaveDialog = async () => ({ filePath: path.join(downloads, 'abort.txt') });
    await call('download', { remotePath: '/stall.txt' });
    await until(() => stalled, 'stall fixture');
    await call('cancel', { id: (await waitJob('running')).id });
    await waitJob('cancelled');
    await until(() => fs.readdirSync(downloads).every(name => !name.endsWith('.part')), 'cancel cleanup');
    assert(!fs.existsSync(path.join(downloads, 'abort.txt')));
    handlers['ssh:kill']({ sender }, target);
    await assert.rejects(call('list'));
    console.log('PASS SSH private key, interactive PTY, SFTP folders, conflict, cancellation and disconnect');
  } finally {
    dialog.showOpenDialog = showOpenDialog;
    dialog.showSaveDialog = showSaveDialog;
    ssh.killAllSshSessions();
    server.close();
    win.destroy();
  }
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  if (!windows) {
    process.env.HOME = process.env.ZDOTDIR = dir;
    process.env.HISTFILE = path.join(dir, 'history');
    await localTerminal('/bin/zsh');
  } else {
    const registered = [];
    load('ptyService.cjs').registerPtyHandlers({ ipcMain: { handle: name => registered.push(name) } });
    assert.deepEqual(registered, []);
    console.log('PASS Windows local PTY disabled');
  }
  await transfer();
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
