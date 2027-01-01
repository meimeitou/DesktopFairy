// All keys, settings and hosts belong to this temporary profile.
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const { generateKeyPairSync, createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

// Exercise the real renderer, settings and filesystem. Substitute only the two
// OS UI calls, so a CI run cannot leave Explorer or a modal dialog open.
async function verifyLocalProject(chat, until, userData) {
  const { dialog, shell } = require('electron');
  const evaluate = source => chat.webContents.executeJavaScript(source);
  const button = (container, label) => '[...document.querySelectorAll(' + JSON.stringify(container + ' button') +
    ')].find(b => b.textContent.trim() === ' + JSON.stringify(label) + ' && !b.disabled)';
  const click = async (container, label) => {
    const match = button(container, label);
    await until(() => evaluate('!!' + match), 'button ' + label);
    await evaluate(match + '.click()');
  };
  const folder = path.join(userData, '本机项目 #1 100%');
  const display = folder.replaceAll('\\', '/');
  const note = path.join(folder, '笔记.md');
  fs.mkdirSync(folder);
  fs.writeFileSync(note, 'Windows 项目预览');
  const choose = dialog.showOpenDialog;
  const open = shell.openPath;
  let picks = 0, opened;
  try {
    dialog.showOpenDialog = async (owner, options) => {
      assert.equal(owner, chat);
      assert.deepEqual(options.properties, ['openDirectory']);
      return ++picks === 1 ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [folder] };
    };
    shell.openPath = async file => { opened = file; return ''; };
    await evaluate('window.dispatchEvent(new CustomEvent("workspace:resource", { detail: { action: "project" } }))');
    await click('.df-res .dialog', '选择目录');
    await click('.df-res .dialog', '系统选取目录');
    await until(() => picks === 1, 'cancel native folder picker');
    await click('.df-res .dialog', '系统选取目录');
    await until(() => evaluate('document.querySelector(".df-res [aria-label=目录路径]")?.value').then(value => value === display),
      'normalized project path');
    await click('.df-res .dialog', '创建项目');
    await until(() => evaluate('document.querySelector(".resource-pane h2")?.textContent').then(name => name === path.basename(folder)),
      'local project tab');
    assert.equal(await evaluate('!!' + button('.resource-pane', '新建终端')), false);
    await click('.resource-pane', '文件管理');
    await until(() => evaluate('!!document.querySelector(".df-res .dialog .file button.grow")'), 'local project file');
    await evaluate('document.querySelector(".df-res .dialog .file button.grow").click()');
    await until(() => evaluate('document.querySelector(".df-res .dialog pre")?.textContent === "Windows 项目预览"'), 'preview project note');
    await evaluate('document.querySelector(".df-res .dialog [title=在文件资源管理器中打开当前目录]").click()');
    await until(() => opened === folder, 'Explorer opens the directory, not the file');
    const invalid = await evaluate('window.electronAPI.invoke("resource:inspect", ' +
      JSON.stringify({ action: 'open-directory', hostId: 'local', path: note }) + ')');
    assert(invalid.error && opened === folder);
    const back = 'document.querySelector(".df-res .dialog [title=返回上级目录]").click()';
    await evaluate(back);
    await until(() => evaluate('!document.querySelector(".df-res .dialog pre")'), 'leave preview');
    await evaluate(back);
    await until(() => evaluate('document.querySelector(".df-res .dialog .location .mono")?.textContent')
      .then(value => value === userData.replaceAll('\\', '/')), 'navigate up from project');
    await click('.df-res .dialog', '关闭');
    const saved = JSON.parse(fs.readFileSync(path.join(userData, 'da_settings.json'), 'utf8'));
    assert(saved.workspaceResources.projects.some(p => p.hostId === 'local' && p.path === display));
    console.log('PASS Windows project picker, persistence, preview and Explorer directory handoff without local PTY');
  } finally {
    dialog.showOpenDialog = choose;
    shell.openPath = open;
  }
}

// Drive the rendered panel and preload bridge. Only the OS file picker and
// Explorer are stubbed, and the transfer itself uses the loopback SSH server.
async function verifySftpDownload(evaluate, until, userData) {
  const { dialog, shell } = require('electron');
  const { showSaveDialog } = dialog;
  const { showItemInFolder } = shell;
  const target = path.join(userData, '本地 100%.txt');
  let revealed;
  const click = async selector => {
    const button = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await until(() => evaluate('!!' + button), selector);
    await evaluate(button + '.click()');
  };
  try {
    dialog.showSaveDialog = async () => ({ filePath: target });
    shell.showItemInFolder = file => { revealed = file; };
    await click('button[aria-label="远程文件"]');
    await click('.sf-panel .sf-name[title="远程.txt"]');
    const download = '[...document.querySelectorAll(".sf-panel button")].find(b => b.textContent.trim() === "下载所选")';
    await until(() => evaluate('!!' + download), 'download action');
    await until(() => evaluate(`(() => {
      const panel = document.querySelector('.terminal-tools');
      const close = panel?.querySelector('.tt-close');
      return close && close.getBoundingClientRect().right <= innerWidth + 1
        && panel.getBoundingClientRect().right <= innerWidth + 1;
    })()`), 'SFTP panel and close button fit inside the workspace');
    await evaluate(download + '.click()');
    await click('.sf-job button[aria-label="在文件资源管理器中显示"]');
    await until(() => revealed === target, 'reveal saved file');
    assert.equal(fs.readFileSync(target, 'utf8'), 'SFTP 下载');
    assert.equal(await evaluate('document.querySelector(".sf-job span")?.textContent'), path.basename(target));
    await click('button[aria-label="远程文件"]');
    console.log('PASS Windows SFTP panel downloads and reveals the chosen local file');
  } finally {
    dialog.showSaveDialog = showSaveDialog;
    shell.showItemInFolder = showItemInFolder;
  }
}

async function openPasswordLogin(evaluate, until, port) {
  const click = async (selector, label) => {
    const target = '[...document.querySelectorAll(' + JSON.stringify(selector) +
      ')].find(b => b.textContent.trim() === ' + JSON.stringify(label) + ')';
    await until(() => evaluate('!!' + target), label);
    await evaluate(target + '.click()');
  };
  await click('.app-rail-foot button', '设置');
  await click('.settings-menu-item', '远程主机');
  await click('.ssh-config button', '快速连接');
  await click('.ssh-auth-methods button', '密码');
  assert.equal(await evaluate('document.querySelector(".settings-embedded-drag")?.offsetHeight ?? 0'), 0);
  await until(() => evaluate(`(() => {
    const form = document.querySelector('.ssh-form-modal form');
    const actions = form?.querySelector('.provider-modal-footer');
    if (!actions || !actions.offsetHeight) return false;
    if (form.scrollHeight <= form.clientHeight) return true;
    const gap = form.getBoundingClientRect().bottom - actions.getBoundingClientRect().bottom;
    return Math.abs(gap) <= 1 && parseFloat(getComputedStyle(form).scrollPaddingBottom) >= actions.offsetHeight;
  })()`), 'SSH actions cover the scroll edge and leave space for keyboard focus');
  await until(() => evaluate('document.querySelector(".ssh-form-modal").innerText.includes("连接时输入密码")'), 'temporary password option');
  for (const [selector, value] of [
    ['input[placeholder="我的服务器"]', 'temporary'], ['.ssh-form-host input', '127.0.0.1'],
    ['.ssh-form-port input', String(port)], ['input[placeholder="root"]', 'test'],
  ]) {
    await evaluate('(() => { const input = document.querySelector(' + JSON.stringify('.ssh-form-modal ' + selector) + ');' +
      'Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input, ' + JSON.stringify(value) + ');' +
      'input.dispatchEvent(new Event("input", {bubbles:true})); })()');
  }
  await click('.ssh-form-modal button', '连接');
  const prompt = async () => {
    await until(() => evaluate('!!document.querySelector(".terminal-instance.active .ssh-login input[type=password]")'), 'masked password');
    assert.equal(await evaluate('document.querySelector(".ssh-login bdi").textContent'), 'test@127.0.0.1:' + port);
    assert.equal(await evaluate('document.querySelector(".ssh-login input").value'), '');
  };
  await prompt();
  await click('.ssh-login button', '取消');
  await click('.ssh-status button', '重新连接');
  await prompt();
  for (const value of ['invalid-fixture', '测试凭据-fixture']) {
    await evaluate('document.querySelector(".ssh-login input").value = ' + JSON.stringify(value));
    await click('.ssh-login button', '连接');
    if (value === 'invalid-fixture') {
      await click('.ssh-status button', '重新连接');
      await prompt();
    }
  }
}

async function verifySsh(root, chat, until, userData, temporary, checkKeyboard = true) {
  const evaluate = script => chat.webContents.executeJavaScript(script);
  const { serveSftp } = require('./sftp.cjs');
  const remote = path.join(userData, 'sftp-server');
  fs.mkdirSync(remote);
  fs.writeFileSync(path.join(remote, '远程.txt'), 'SFTP 下载');
  const { Server, utils } = require(path.join(root, 'node_modules/ssh2'));
  const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  let input = '', connected = false;
  const server = new Server({ hostKeys: [hostKey] }, client => {
    client.on('error', () => {});
    client.on('authentication', context => {
      if (context.method === 'password' && context.username === 'test' && context.password === '测试凭据-fixture') context.accept();
      else context.reject(['password']);
    });
    client.on('ready', () => client.on('session', accept => {
      const channel = accept();
      channel.on('exec', (_accept, reject) => reject());
      channel.on('sftp', acceptSftp => serveSftp(acceptSftp(), remote, utils.sftp, {}));
      channel.on('pty', acceptPty => acceptPty());
      channel.on('shell', acceptShell => {
        const stream = acceptShell();
        stream.on('data', chunk => { input += chunk.toString(); });
        stream.write('fixture$ ');
        connected = true;
      });
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const port = server.address().port;
    const fingerprint = createHash('sha256').update(utils.parseKey(hostKey).getPublicSSH()).digest('base64').replace(/=+$/, '');
    fs.writeFileSync(path.join(userData, 'ssh-host-fingerprints.json'), JSON.stringify({ ['[127.0.0.1]:' + port]: 'SHA256:' + fingerprint }));
    if (temporary) {
      await openPasswordLogin(evaluate, until, port);
      await until(() => connected && evaluate('!!document.querySelector(".tc-history-toggle")'), 'temporary login');
      await verifySftpDownload(evaluate, until, userData);
      const file = path.join(userData, 'da_settings.json');
      await until(() => JSON.parse(fs.readFileSync(file, 'utf8')).sshRecent?.[0]?.host?.name === 'temporary', 'connection history');
      const disk = fs.readFileSync(file, 'utf8');
      const recent = JSON.parse(disk).sshRecent[0].host;
      assert.equal(recent.authMethod, 'password');
      assert(!recent.password && !recent.credentialId);
      assert.doesNotMatch(disk + await evaluate('JSON.stringify(localStorage)') + input, /测试凭据-fixture|invalid-fixture|win32:v1:/);
      console.log('PASS Windows SSH prompt, cancellation, rejection and retry without persisting passwords');
      return;
    }
    const host = { name: 'keyboard', host: '127.0.0.1', port, user: 'test', authMethod: 'password', credentialId: 'loopback' };
    await evaluate('window.dispatchEvent(new CustomEvent("terminal:open-session", {detail:' +
      JSON.stringify({ requestId: 'keyboard', target: { kind: 'quick', host } }) + '}))');
    const tabId = await until(() => evaluate('window.__dfTerminals?.[0]?.id'), 'SSH tab');
    await evaluate('window.dispatchEvent(new CustomEvent("workspace:open-tab", {detail:' +
      JSON.stringify({ kind: 'terminal', refId: tabId }) + '}))');
    await until(() => connected && evaluate('!!document.querySelector(".tc-history-toggle")'), 'SSH login with reloaded password');
    console.log('PASS Windows credentials survive a new process and authenticate SSH');
    await verifySftpDownload(evaluate, until, userData);
    if (!checkKeyboard) return;
    chat.focus();
    await until(() => chat.isFocused(), 'workspace focus');
    const key = (keyCode, modifiers = ['control']) => {
      for (const type of ['keyDown', 'keyUp']) chat.webContents.sendInputEvent({ type, keyCode, modifiers });
    };
    const focus = () => evaluate('document.querySelector(".xterm-helper-textarea").focus()');
    await focus();
    input = '';
    for (const k of ['A', 'R', 'K', 'W', 'F', 'I']) key(k);
    const controlKeys = '\x01\x12\x0b\x17\x06\x09';
    await until(() => input.includes(controlKeys), 'remote control sequence');
    for (const [letter, selector] of [['F', '.terminal-search-input'], ['H', '.ch-panel'], ['I', '.tc-composer']]) {
      await focus();
      key(letter, ['control', 'shift']);
      const present = '!!document.querySelector("' + selector + '")';
      await until(() => evaluate(present), 'terminal shortcut ' + letter);
      key('Escape', []);
      await until(async () => !await evaluate(present), 'close panel ' + letter);
    }
    // Interrupt last. The fixture never sends a new shell prompt, so after
    // Ctrl+C the assistant correctly stays disabled until recovery.
    await focus();
    key('C');
    await until(() => input.includes('\x03', input.indexOf(controlKeys) + controlKeys.length), 'Ctrl+C after UI shortcuts');
    assert.equal(await evaluate('window.__dfTerminals[0]?.id'), tabId);
    assert(!/[\x06\x08\x09]/.test(input.slice(input.indexOf(controlKeys) + controlKeys.length)), 'UI shortcuts leaked to SSH');
    console.log('PASS SSH control keys, search, history and assistant kept the session open');
  } finally {
    require(path.join(root, 'electron/sshService.cjs')).killAllSshSessions();
    server.close();
  }
}

function windowsWorkspace(root, userData) {
  const child = mode => [path.join(__dirname, 'windows-profile.cjs'), mode, root, userData];
  execFileSync(process.execPath, child('seed'), { timeout: 30000, stdio: 'inherit' });

  const resources = [];
  async function restore(chat, until) {
    assert(!chat.isVisible());
    await promisify(execFile)(process.execPath, child('second'), { timeout: 20000 });
    await until(() => chat.isVisible(), 'second instance restores the same chat');
    chat.minimize();
    await until(() => chat.isMinimized(), 'minimize chat');
    await promisify(execFile)(process.execPath, child('second'), { timeout: 20000 });
    await until(() => !chat.isMinimized() && chat.isVisible(), 'restore minimized chat');
    console.log('PASS single instance restores hidden and minimized workspace');
    // Chromium omits custom protocol loads from the Resource Timing API.
    chat.webContents.session.webRequest.onCompleted(({ url, statusCode }) => {
      if (statusCode === 200 && url.startsWith('dfmodel://local/')) resources.push(decodeURIComponent(url));
    });
  }

  async function verify(chat, until) {
    chat.webContents.session.webRequest.onCompleted(null);
    const evaluate = script => chat.webContents.executeJavaScript(script);
    const folder = path.join(userData, '模型 #1 100%');
    const validated = await evaluate('window.electronAPI.invoke("live2d:validate_model_path",' + JSON.stringify(folder) + ')');
    assert.equal(validated.path, path.join(folder, 'Hiyori.model3.json'));
    for (const file of ['Hiyori.model3.json', 'Hiyori.2048/texture_00.png']) {
      assert(resources.some(url => url.endsWith('/模型 #1 100%/' + file)), 'loaded external model via dfmodel: ' + file);
    }
    console.log('PASS custom Live2D model from a Unicode folder with spaces, # and %');

    await verifySsh(root, chat, until, userData, false);
    await verifyLocalProject(chat, until, userData);
  }
  return { restore, verify };
}
// Simulate an unreadable credential in an isolated profile before main starts.
function lockedProfile(userData) {
  const { dialog } = require('electron');
  const file = path.join(userData, 'da_settings.json');
  const original = JSON.stringify({
    selectionEnabled: false, theme: 'dark',
    sshCredentials: [{ id: 'locked', name: 'Test', password: { $desktopFairyKeychain: 'win32:v1:?' } }],
  });
  fs.writeFileSync(file, original);
  let warning;
  dialog.showMessageBox = async options => {
    warning = options;
    return { response: 1 };
  };
  return async chat => {
    assert.match(warning?.message, /Windows 凭据读取失败/);
    const result = await chat.webContents.executeJavaScript(
      'window.electronAPI.invoke("settings:sync", { sshCredentials: [], theme: "light" })');
    assert.equal(result.persisted, false);
    assert.equal(result.retryable, false);
    assert.match(result.error, /暂停保存/);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    console.log('PASS unreadable Windows credential blocks migration and renderer overwrite');
  };
}

module.exports = { windowsWorkspace, verifySsh, verifySftpDownload, lockedProfile };
