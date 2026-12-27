// With the Vite dev server running, run: node scripts/smoke-host-restart-electron.cjs
// Three complete Electron processes share an isolated profile and loopback services.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { Server, utils } = require('ssh2');

async function fixture() {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'df-host-restart-'));
  const profile = path.join(dir, 'desktop-fairy');
  fs.mkdirSync(profile);
  const key = require('node:crypto').generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type:'pkcs1', format:'pem' });
  let connects = 0;
  const prompts = [];
  const ssh = new Server({ hostKeys:[key] }, client => {
    fs.writeFileSync(path.join(dir, 'connects'), String(++connects));
    client.on('error', () => {});
    const rejectOnce = connects === 2;
    client.on('authentication', c => !rejectOnce && c.password === 'fixture' ? c.accept() : c.reject(['password']));
    client.on('ready', () => client.on('session', accept => {
      const session = accept();
      session.on('pty', ok => ok()).on('exec', (_, reject) => reject());
      session.on('shell', ok => {
        const stream = ok();
        stream.on('error', () => {});
        stream.write('test shell $ ');
      });
    }));
  });
  const http = require('node:http').createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    prompts.push(JSON.stringify(body.messages));
    res.writeHead(200, { 'Content-Type':'text/event-stream' });
    for (const [delta, finish_reason] of [[{role:'assistant', content:'reply-' + prompts.length},null],[{},'stop']]) {
      res.write('data: ' + JSON.stringify({ id:'fixture', object:'chat.completion.chunk', created:1,
        model:body.model, choices:[{index:0, delta, finish_reason}] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  try {
    await Promise.all([http,ssh].map(server => new Promise(resolve => server.listen(0,'127.0.0.1', resolve))));
    const port = ssh.address().port;
    await require('../electron/sshHostTrust.cjs').createSshHostVerifier(path.join(profile,'ssh-host-fingerprints.json'), async () => true)(
      {host:'127.0.0.1', port, key:utils.parseKey(key).getPublicSSH(), isActive:()=>true});
    fs.writeFileSync(path.join(profile,'da_settings.json'), JSON.stringify({
      sshHosts:[{id:'alias',name:'Alias',host:'127.0.0.1',port,user:'test',authMethod:'password',password:'fixture'}],
      selectionEnabled:false, activeChatAgentId:'personal-assistant',
      providers:[{id:'fixture',name:'Fixture',type:'openai',enabled:true,apiHost:'http://127.0.0.1:'+http.address().port,models:['fixture'],apiKey:'fixture'}],
      agents:[{id:'personal-assistant',name:'测试助手',providerId:'fixture',modelName:'fixture',chatMode:'normal'}],
    }));
    for (const phase of ['create','restart','legacy']) {
      if (phase === 'legacy') {
        const index = path.join(profile,'pi-chat','topics.json');
        const store = JSON.parse(fs.readFileSync(index));
        const topic = store.topics.find(t => t.terminalTabId);
        const legacy = { ...topic, terminalTabId:'ssh_100_old', id:'legacyFixture', name:'Old SSH' };
        delete legacy.terminalBinding;
        const local = { ...legacy, id:'legacyLocal', terminalTabId:'tab_100_local', name:'Old local' };
        store.topics.push(legacy, local);
        fs.writeFileSync(path.join(profile,'pi-chat','views',local.id+'.json'), JSON.stringify({
          version:2, updatedAt:Date.now(), messages:[], draftInput:'local-draft',
        }));
        topic.terminalBinding.hostFingerprint = 'previous@127.0.0.1:2222';
        fs.writeFileSync(index, JSON.stringify(store));
        fs.writeFileSync(path.join(profile,'pi-chat','views',legacy.id+'.json'), JSON.stringify({
          version:2, updatedAt:Date.now(), messages:[], draftInput:'legacy-draft',
        }));
      }
      const child = require('node:child_process').spawn(require('electron'), [__filename, dir, phase], {
        stdio:'inherit', timeout:60000, env:{ ...process.env, ELECTRON_HOT_RELOAD:'0', ZDOTDIR:dir },
      });
      await new Promise((resolve, reject) => child.once('exit', code => code === 0 ? resolve() : reject(Error(phase + ' failed ' + code))));
    }
    assert.equal(connects,5);
    assert.ok(prompts.some(p => p.includes('first-question') && p.includes('follow-up') && p.includes('reply-1')));
    console.log('PASS restart, offline history, manual SSH reconnect, same Pi context, disconnect and reopen');
  } finally {
    ssh.close();
    http.close();
    fs.rmSync(dir, { recursive:true, force:true });
  }
}

async function runApp() {
  const { app, BrowserWindow } = require('electron');
  const [, , dir, phase] = process.argv;
  const profile = path.join(dir, 'desktop-fairy');
  app.setPath('appData', dir);
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  require('../electron/main.cjs');
  let chat;
  const evaluate = code => chat.webContents.executeJavaScript(code);
  const workspace = () => evaluate("JSON.parse(localStorage.getItem('df.workspace.tabs'))");
  async function wait(fn, label) {
    for (let i = 0; i < 200; i++) {
      const result = await fn();
      if (result) return result;
      await delay(75);
    }
    if (chat) console.log(await workspace(), await evaluate('document.body.innerText.slice(0,900)'));
    throw Error('timeout ' + label);
  }
  const until = expression => wait(() => evaluate(expression), expression);
  const windowReady = url => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes(url) && !w.webContents.isLoading());
  const main = await wait(() => windowReady('http://localhost:'), 'main');
  await main.webContents.executeJavaScript("window.electronAPI.invoke('open_chat_window')");
  chat = await wait(() => windowReady('window=chat'), 'chat');
  await until("!!document.querySelector('.terminal-page')");
  const editor = "document.querySelector('.chat-input-editor textarea')";
  const setDraft = text => evaluate(`(() => {
    const field = ${editor};
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,${JSON.stringify(text)});
    field.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const click = label => until(`[...document.querySelectorAll('button')].some(b => {
    if (!b.closest('.terminal-instance:not(.active)') && b.getClientRects().length && (b.getAttribute('aria-label') === '${label}' || b.title === '${label}' || b.innerText.trim() === '${label}') && !b.disabled) { b.click(); return true; }
    return false;
  })`);
  const online = () => until("document.querySelector('.app-rail-history small')?.innerText.includes('已连接')");
  const offline = () => until("!!document.querySelector('.terminal-instance.active .terminal-agent-recovery')");
  const ids = path.join(dir,'split.json');
  if (phase === 'create') {
    await evaluate("window.dispatchEvent(new CustomEvent('terminal:connect-host',{ detail:'alias' }))");
    await online();
    await until(editor + ' != null');
    await setDraft('first-question');
    await click('发送消息');
    await until("document.body.innerText.includes('reply-1')");
    await setDraft('follow-up');
    const split = (await workspace()).split;
    assert.ok(split?.rightTabId.startsWith('terminal:ssh_'));
    fs.writeFileSync(ids, JSON.stringify(split));
    // Quit before the normal debounce expires to exercise the unload flush.
    await until(editor + "?.value === 'follow-up'");
    console.log('PASS first SSH session, chat, draft and split');
  } else if (phase === 'legacy') {
    await offline();
    await until("document.body.innerText.includes('原主机已删除或连接信息已更改')");
    assert.equal(fs.readFileSync(path.join(dir,'connects'),'utf8'),'4');
    await click('Old SSH');
    await until(editor + "?.value === 'legacy-draft'");
    await until("document.body.innerText.includes('历史对话未记录主机')");
    await click('选择主机关联');
    await until("[...document.querySelectorAll('.ssh-picker-item')].some(b => b.innerText.includes('Alias') && (b.click(), true))");
    await until("document.body.innerText.includes('将「Old SSH」')");
    await click('关联并连接');
    await until("document.querySelector('.app-rail-history-open[title=\"Old SSH\"] small')?.innerText.includes('已连接')");
    const list = () => evaluate("electronAPI.invoke('chat:topics:list')");
    const bound = (await list()).topics.find(t => t.id === 'legacyFixture');
    assert.equal(bound.terminalBinding.hostId,'alias');
    assert.equal((await workspace()).split.leftTabId,'chat:legacyFixture');
    await evaluate(`document.querySelector('.app-rail-history-open[title="Old SSH"]').nextElementSibling.click()`);
    await click('断开');
    await until("document.querySelector('.terminal-instance.active .terminal-agent-recovery')?.innerText.includes('重新连接')");
    await evaluate(`document.querySelector('.app-rail-history-open[title="Old SSH"]').nextElementSibling.click()`);
    await click('删除对话');
    await click('删除');
    await wait(async () => !(await list()).topics.some(t => t.id === 'legacyFixture'), 'deleted');
    assert.ok((await list()).topics.some(t => t.terminalTabId));
    await click('Old local');
    await until(editor + "?.value === 'local-draft'");
    await offline();
    await click('重新连接');
    await until(`document.querySelector('.app-rail-history-open[title="Old local"] small')?.innerText.includes('已连接')`);
    assert.equal((await workspace()).split.rightTabId,'terminal:tab_100_local');
    console.log('PASS local PTY reconnect');
    console.log('PASS changed host, legacy SSH manual binding and targeted deletion');
  } else {
    const split = JSON.parse(fs.readFileSync(ids));
    await offline();
    await until("document.body.innerText.includes('reply-1')");
    await until(editor + "?.value === 'follow-up'");
    assert.equal((await workspace()).split.leftTabId, split.leftTabId);
    assert.equal(fs.readFileSync(path.join(dir,'connects'),'utf8'),'1');
    await click('重新连接');
    await until("!!document.querySelector('.terminal-instance.active .ssh-status button')");
    await until("document.querySelector('.app-rail-history small')?.innerText.includes('离线')");
    assert.equal(await evaluate(editor + ".value"), 'follow-up');
    await click('重新连接');
    await online();
    console.log('PASS failed authentication preserved the draft and manual retry succeeded');
    await click('发送消息');
    await until("document.body.innerText.includes('reply-2')");
    await click('会话操作');
    await click('断开');
    await offline();
    await click('会话操作');
    await click('关闭');
    await until("!document.querySelector('.terminal-agent-recovery')");
    await wait(async () => !(await workspace()).tabs.some(t => [split.leftTabId,split.rightTabId].includes(t.id)), 'both tabs closed');
    await evaluate("document.querySelector('.app-rail-history-open').click()");
    await offline();
    await click('重新连接');
    await online();
    assert.equal((await workspace()).split.leftTabId, split.leftTabId);
    assert.equal((await workspace()).split.rightTabId, split.rightTabId);
  }
  app.quit();
}
if (process.versions.electron) runApp().catch(e => { console.error(e); require('electron').app.exit(1); });
else fixture().catch(e => { console.error(e); process.exitCode = 1; });
