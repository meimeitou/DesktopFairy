// Electron + packaged ASAR. Run two clean processes against the same disposable
// profile, with separate loopback SSH servers for the jump host and target.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash, generateKeyPairSync } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { app, BrowserWindow, dialog } = require('electron');
const { serveSftp } = require('./fixtures/sftp.cjs');
const { verifySftpDownload } = require('./fixtures/windows-workspace.cjs');

const root = path.resolve(process.argv[2]);
const encrypted = process.argv.includes('--encrypted');
const mode = process.argv[3] === '--encrypted' ? undefined : process.argv[3];
const phrases = { ops: 'gateway-fixture-#8', deploy: '目标私钥 fixture 9', wrong: 'incorrect-fixture-#7' };
function checkNoPhrases(text) {
  for (const phrase of Object.values(phrases)) assert(!text.includes(phrase), 'unexpected passphrase outside unlock form');
}
const dir = mode ? process.argv[4] : fs.mkdtempSync(path.join(os.tmpdir(), 'df-ssh-import-'));
const userData = path.join(dir, 'desktop-fairy');
const config = path.join(dir, 'config');
const settings = path.join(userData, 'da_settings.json');
const readSettings = () => JSON.parse(fs.readFileSync(settings, 'utf8'));

async function run() {
  const { Server, utils } = require(path.join(root, 'node_modules/ssh2'));
  const key = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  const hostKey = key();
  const fingerprint = 'SHA256:' + createHash('sha256').update(utils.parseKey(hostKey).getPublicSSH()).digest('base64').replace(/=+$/, '');
  const trust = {};
  const servers = [];
  const logins = [];
  let input = '';
  const remote = path.join(dir, 'remote');
  fs.mkdirSync(remote);
  fs.writeFileSync(path.join(remote, '远程.txt'), 'SFTP 下载');
  async function listen(user, onReady) {
    const identity = encrypted
      ? utils.generateKeyPairSync(user === 'ops' ? 'rsa' : 'ed25519',
        { bits: 2048, cipher: 'aes256-ctr', passphrase: phrases[user] }).private
      : key();
    const publicKey = utils.parseKey(identity, encrypted ? phrases[user] : undefined);
    assert(publicKey.isPrivateKey());
    const file = path.join(dir, '私钥 #' + user);
    fs.writeFileSync(file, identity);
    const server = new Server({ hostKeys: [hostKey] }, client => {
      client.on('error', () => {});
      client.on('authentication', ctx => {
        if (ctx.method === 'publickey' && ctx.username === user && ctx.key.data.equals(publicKey.getPublicSSH())
          && (!ctx.signature || publicKey.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)) ctx.accept();
        else ctx.reject(['publickey']);
      });
      client.on('ready', () => { logins.push(user); onReady(client); });
    });
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    trust['[127.0.0.1]:' + port] = fingerprint;
    return ['  HostName = 127.0.0.1', '  User ' + user, '  Port ' + port, '  IdentityFile "' + file + '" # fixture'];
  }
  const target = await listen('deploy', client => client.on('session', accept => {
    const session = accept();
    session.on('pty', acceptPty => acceptPty());
    session.on('shell', shell => {
      const stream = shell();
      stream.on('data', chunk => { input += chunk; });
      stream.write('fixture$ ');
    });
    session.on('exec', (_accept, reject) => reject());
    session.on('sftp', open => serveSftp(open(), remote, utils.sftp, {}));
  }));
  const jump = await listen('ops', client => client.on('tcpip', (accept, reject, info) => {
    if (info.destIP !== '127.0.0.1' || info.destPort !== servers[0].address().port) return reject();
    const socket = net.connect(info.destPort, '127.0.0.1');
    socket.once('error', () => socket.destroy());
    socket.once('connect', () => {
      const channel = accept();
      channel.pipe(socket).pipe(channel);
      channel.once('close', () => socket.destroy());
    });
  }));
  try {
    fs.mkdirSync(userData);
    fs.writeFileSync(path.join(userData, 'da_model_hidden.json'), '{"hidden":true}');
    fs.writeFileSync(path.join(userData, 'ssh-host-fingerprints.json'), JSON.stringify(trust));
    fs.writeFileSync(settings, '{"selectionEnabled":false}');
    fs.writeFileSync(config, '\ufeff' + [
      'Host demo duplicate', ...target, '  ProxyJump gateway', 'Host gateway', ...jump,
      'Host broken', '  ProxyJump gateway,other', 'Host *', '  User default',
    ].join('\r\n'), 'utf16le');
    for (const phase of ['import', 'reopen']) {
      const { stdout } = await promisify(execFile)(process.execPath, [__filename, root, phase, dir, ...(encrypted ? ['--encrypted'] : [])], { timeout: 60000 });
      console.log(stdout.trim());
      if (phase === 'import') {
        assert.deepEqual(logins, []);
        fs.unlinkSync(config);
      }
    }
    checkNoPhrases(input);
    assert.deepEqual(logins, encrypted ? ['ops', 'ops', 'deploy', 'ops', 'deploy'] : ['ops', 'deploy']);
    console.log('PASS saved jump and target keys authenticate in order after restart');
  } finally {
    for (const server of servers) server.close();
  }
}

async function checkWindow() {
  async function until(check, label) {
    for (let i = 0; i < 300; i++) {
      const result = await check();
      if (result) return result;
      await delay(50);
    }
    const status = await BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('window=chat'))
      ?.webContents.executeJavaScript('document.querySelector(".ssh-status")?.innerText');
    throw Error('Timed out: ' + label + ' (' + (status || 'no SSH status') + ')');
  }
  const chat = await until(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('window=chat')), 'chat');
  const evaluate = script => chat.webContents.executeJavaScript(script);
  async function click(selector, label) {
    const match = '[...document.querySelectorAll(' + JSON.stringify(selector) +
      ')].find(b => b.textContent.trim() === ' + JSON.stringify(label) + ')';
    await until(() => evaluate('!!' + match), label);
    await evaluate(match + '.click()');
  }
  await click('.app-rail-foot button', '设置');
  await click('.settings-menu-item', '远程主机');
  if (mode === 'import') {
    dialog.showOpenDialog = async options => {
      assert.equal(options.defaultPath, path.join(os.homedir(), '.ssh', 'config'));
      return { canceled: false, filePaths: [config] };
    };
    await click('.ssh-config button', '导入 SSH 配置');
    await until(() => evaluate('!!document.querySelector(".ssh-import-preview")'), 'preview');
    const preview = await evaluate('document.querySelector(".ssh-import-preview").textContent');
    assert.match(preview, /ops@127\.0\.0\.1:/);
    assert.match(preview, /broken/);
    await click('[role=dialog] button', '取消');
    assert.equal(readSettings().sshHosts?.length || 0, 0);
    await until(() => evaluate('!document.querySelector(".ssh-import-preview")'), 'dismiss preview');
    await click('.ssh-config button', '导入 SSH 配置');
    await click('[role=dialog] button', '确认导入');
    await until(() => readSettings().sshHosts?.length === 2, 'saved hosts');
    const { sshHosts, sshCredentials } = readSettings();
    assert.equal(sshCredentials.length, 2);
    assert.equal(sshHosts[0].proxyJumpCredentialId, sshHosts[1].credentialId);
    assert(sshHosts[0].credentialId && !sshHosts[0].privateKeyPath);
    assert.doesNotMatch(fs.readFileSync(settings, 'utf8'), /PRIVATE KEY/);
    console.log('PASS preview, cancel, UTF-16LE import, duplicate and unsupported route handling');
    return;
  }
  await until(() => evaluate('document.querySelector(".ssh-host-name")?.textContent === "demo"'), 'imported host');
  async function unlock(selector, answers) {
    const inputs = JSON.stringify(selector + ' input');
    await until(() => evaluate('!!document.querySelector(' + inputs + ')'), 'key prompt');
    const fields = await evaluate('[...document.querySelectorAll(' + inputs + ')].map(i => [i.name,i.type,i.value.length])');
    assert.deepEqual(fields, Object.keys(answers).map(name => [name, 'password', 0]));
    for (const [role, value] of Object.entries(answers)) {
      const field = JSON.stringify(selector + ' input[name=' + role + ']');
      await evaluate('document.querySelector(' + field + ').value = ' + JSON.stringify(value));
    }
    await click(selector + ' button', selector === '.ssh-key-test' ? '解锁并测试' : '解锁并连接');
  }
  const both = { jump: phrases.ops, target: phrases.deploy };
  if (encrypted) {
    for (const [position, answers] of [['last', { target: phrases.ops }], ['first', both]]) {
      const host = '.ssh-host-item:' + position + '-child .ssh-host-actions';
      await click(host + ' button', '测试');
      await unlock('.ssh-key-test', answers);
      await until(() => evaluate('!!document.querySelector(' + JSON.stringify(host + ' .test-btn.ok') + ')'), 'connection test');
    }
    console.log('PASS direct and jump host connection tests with encrypted keys');
  }
  await click('.ssh-host-item:first-child .ssh-host-actions button', '连接');
  if (encrypted) {
    await click('.ssh-key-login button', '取消');
    await click('.ssh-status button', '重新连接');
    await unlock('.ssh-key-login', { ...both, target: phrases.wrong });
    await until(() => evaluate('document.querySelector(".ssh-status")?.textContent.includes("目标主机私钥解锁失败")'), 'wrong passphrase');
    await click('.ssh-status button', '重新连接');
    await unlock('.ssh-key-login', both);
  }
  await until(() => evaluate('!!document.querySelector(".tc-history-toggle")'), 'saved host login');
  await verifySftpDownload(evaluate, until, userData);
  if (encrypted) {
    checkNoPhrases(fs.readFileSync(settings, 'utf8') + await evaluate('JSON.stringify(localStorage)'));
    console.log('PASS separate key prompts, cancellation, wrong passphrase, retry and no stored passphrases');
  }
  require(path.join(root, 'electron/sshService.cjs')).killAllSshSessions();
}

if (mode) {
  const originalGetPath = app.getPath.bind(app);
  app.getPath = name => name === 'appData' ? dir : originalGetPath(name);
  Object.defineProperty(app, 'isPackaged', { value: true });
  require(path.join(root, 'electron/main.cjs'));
} else {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'df-import-controller-')));
}
app.whenReady().then(mode ? checkWindow : run).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  // Chromium utility processes may release their profile handles after app.exit().
  if (!mode) await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
  app.exit(process.exitCode || 0);
}).catch(error => { console.error(error); app.exit(1); });
