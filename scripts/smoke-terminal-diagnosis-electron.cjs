// Start npm run dev:vite, then run node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
const { app, BrowserWindow } = require('electron');
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createServer } = require('node:http');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { Server, utils } = require('ssh2');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

// Capture the path before redirecting appData to the disposable test profile.
const liveResources = process.env.DF_WORKSPACE_RESOURCES === 'real';
const realSettingsFile = (process.env.DF_SMOKE_ASSIST === 'real' || liveResources) &&
  path.join(app.getPath('appData'), 'desktop-fairy', 'da_settings.json');
const dir = mkdtempSync(path.join(tmpdir(), 'df-diagnosis-'));
const profile = path.join(dir, 'desktop-fairy');
mkdirSync(profile);
app.setPath('appData', dir);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
process.env.ELECTRON_HOT_RELOAD = '0';
process.env.SHELL = '/bin/zsh';
process.env.ZDOTDIR = dir;

const requests = [];
const resources = process.env.DF_WORKSPACE_RESOURCES;
const handoff = process.env.DF_AGENT_HANDOFF;
if (handoff && process.env.DF_RESTORE_REFERENCES) {
  require('node:fs').cpSync(path.join(process.env.DF_BLOCK_SHOTS, 'saved-chat'), path.join(profile, 'pi-chat'), {recursive:true});
}
const scenario86 = process.env.DF_SMOKE_86;
const calls86 = [];
let connections = 0, businessExecs = 0, probes = 0, launches = 0, otherExecs = 0;
let otherServer;
let longSession;
const advanced = process.env.DF_SMOKE_83;
const slowShell = process.env.DF_SMOKE_SLOW_SHELL;
const policy = process.env.DF_SMOKE_POLICY;
let decisions = 0;
const vaultDir = path.join(dir,'reports');
const vaultId = randomUUID();
const planCommands = [];
let health = 503;
let workflowCall = false;
let toolCommand = resources ? 'pwd' : 'printf DF_CHECK';
const http = createServer(async (req, res) => {
  if (req.url === '/health') { res.writeHead(health); res.end(); return; }
  let data = '';
  for await (const chunk of req) data += chunk;
  const body = JSON.parse(data);
  if (req.url === '/v1/systemone') {
    decisions++;
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify({answers:{lowRisk:{type:'noul',noul:0.99}}}));
    return;
  }
  requests.push(body);
  if (realSettingsFile) {
    res.writeHead(500);
    return res.end('A real-model run cannot use the local model fixture.');
  }
  if (longSession && requests.length === 3) {
    // Fill the real virtual list without executing hundreds of commands.
    const { latest } = await evaluate(`window.electronAPI.invoke('terminal:command:state',${JSON.stringify(longSession)})`);
    for (let i = 0; i < 300; i++) {
      chat.webContents.send('agent:stream:tool', {
        requestId: latest.tool.requestId, toolName: 'terminal_context', status: 'done',
        toolCallId: 'scroll-'+i, toolArgs: '{}', message: '状态样例 '+i,
      });
    }
    await delay(400);
  }
  console.log('Pi request', requests.length, body.tools?.map(t => t.function.name) ?? []);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
    id: 'pi-diagnosis', object: 'chat.completion.chunk', created: 1, model: body.model,
    choices: [{ index: 0, delta, finish_reason }],
  }) + '\n\n');
  const prompt = JSON.stringify(body.messages);
  if (resources && requests.length === 1 && body.tools?.some(t=>t.function.name === 'bash')) {
    send({ role:'assistant', tool_calls:[{ index:0,id:'project_pwd',type:'function',function:{name:'bash',arguments:JSON.stringify({command:'pwd'})} }] });
    send({},'tool_calls');
  } else if (resources && body.tools?.some(t=>t.function.name === 'ssh_read') &&
      JSON.stringify(body.messages.at(-1)).includes('DF_REMOTE_READ')) {
    send({role:'assistant', tool_calls:[{index:0,id:'fixture_read',type:'function',function:{name:'ssh_read',arguments:JSON.stringify({path:'README.md',hostId:'alias'})}}]});
    send({},'tool_calls');
  } else if (process.env.DF_SMOKE_ASSIST && !body.tools?.length) {
    const content = body.messages.at(-1).content;
    const data = JSON.parse(typeof content === 'string' ? content : content[0].text);
    const reply = data.mode === 'complete' ? {kind:'command',command:data.question + ' DF_PREFIX',explanation:'追加参数', cautions:[]} :
      data.mode === 'cmd' && data.question === 'DF_NO_CHANGE' ? {kind:'command',command:'查看内存',explanation:'保持原文',cautions:[]} :
      data.mode === 'cmd' ? {kind:'command',command:'printf DF_GENERATED',explanation:'打印标记',cautions:[]} :
        {kind:'answer',text:'分析完成 ' + data.mode};
    send({role:'assistant',content:JSON.stringify(reply)});
    send({},'stop');
  } else if (process.env.DF_SFTP_EDITOR && prompt.includes('DF_FILE_EDIT')) {
    assert(!body.tools?.length);
    send({role:'assistant',content:JSON.stringify({kind:'edit',replacement:'port=9090',explanation:'修改端口'})});
    send({},'stop');
  } else if (scenario86 && calls86.length && body.tools?.length) {
    const [name, args] = calls86.shift();
    assert(body.tools.some(tool => tool.function.name === name), name);
    send({role:'assistant',tool_calls:[{index:0,id:'fixture_'+requests.length,type:'function',
      function:{name,arguments:JSON.stringify(args)}}]});
    send({},'tool_calls');
  } else if (advanced && !body.tools?.length && /验证建议助手|排障计划助手|排障报告助手/.test(prompt)) {
    const reply = prompt.includes('排障计划助手') ? {steps:[
      { title:'查看内核',purpose:'确定系统',kind:'check',command:'uname -s' },
      { title:'查看运行时间',purpose:'检查负载',kind:'check',command:'uptime' },
      { title:'等待人工决定',purpose:'不自动执行',kind:'change',command:'printf DF_NEVER' },
      { title:'不可越过人工步骤',purpose:'不自动执行',kind:'check',command:'pwd' },
    ]} : prompt.includes('验证建议助手') ? {checks:[{description:'健康检查',kind:'outputEquals',code:0,text:'200',command:toolCommand}]} :
      {analysis:'可能存在临时异常',advice:'定期检查服务'};
    send({role:'assistant',content:JSON.stringify(reply)});
    send({},'stop');
  } else if (advanced && body.tools?.length && !body.tools.some(t=>t.function.name==='terminal_context') &&
      planCommands.length && body.messages.at(-1).role === 'user') {
    send({role:'assistant',tool_calls:[{index:0,id:'fixture_1',type:'function',
      function:{name:'Terminal',arguments:JSON.stringify({command:planCommands.shift(),timeout:5})}}]});
    send({},'tool_calls');
  } else if (process.env.DF_SMOKE_WORKFLOW && /命令建议助手|你是终端助手。/.test(prompt)) {
    send({ role: 'assistant', content: JSON.stringify({kind:'command', command:'printf DF_GENERATED', explanation:'打印测试标记', cautions:[]}) });
    send({}, 'stop');
  } else if (!scenario86 && body.tools?.some(tool => tool.function.name === 'Terminal') && (resources ? body.messages.at(-1).role === "user" : process.env.DF_SMOKE_WORKFLOW ? workflowCall : !body.messages.some(message => message.role === 'tool'))) {
    workflowCall = false;
    send({ role: 'assistant', tool_calls: [{ index: 0, id: 'fixture_1', type: 'function',
      function: { name: 'Terminal', arguments: JSON.stringify({command:toolCommand, timeout:5}) } }] });
    send({}, 'tool_calls');
  } else {
    send({ role: 'assistant', content: '诊断样例回复' + requests.length });
    send({}, 'stop');
  }
  res.end('data: [DONE]\n\n');
});
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
const password = randomUUID();
let sshWrites = 0, rejectAuth = false;
const { startupCommand } = require('../electron/sshShellStartup.cjs');
const shellHome = path.join(dir, 'shell-home');
mkdirSync(shellHome);
const profiles = ['.bash_profile', '.zshrc', '.zshenv', '.zprofile'];
for (const filename of profiles) writeFileSync(path.join(shellHome, filename), '# fixture\nexport DF_PROFILE=preserved\n');
// Keep Electron's N-API environment alive until the fixture shells report exit.
const fixtureShells = new Set();
const ssh = new Server({ hostKeys: [key] }, (client) => {
  connections++;
  client.on('error', () => {});
  let shell;
  client.on('authentication', (ctx) => {
    if (rejectAuth || ctx.password !== password) return ctx.reject(['password']);
    shell = ['bash', 'zsh'].includes(ctx.username) ? ctx.username : null;
    ctx.accept();
  });
  if (process.env.DF_SMOKE_FORWARD) client.on('ready', () =>
    require('./smoke-ssh-forward-electron.cjs').attach(client));
  client.on('ready', () => client.on('session', (accept) => {
    const session = accept();
    if (resources || (process.env.DF_SMOKE_SFTP && process.env.DF_SFTP_OPENSSH)) {
      session.on('subsystem', (ok, reject, { name }) => {
        if (name !== 'sftp') return reject();
        const stream = ok();
        const server = require('node:child_process').spawn('/usr/libexec/sftp-server', process.env.DF_SFTP_ACCESS || resources ? ['-R'] : [], { cwd:shellHome });
        stream.pipe(server.stdin);
        server.stdout.pipe(stream);
        server.stdin.on('error', () => {});
        stream.on('close', () => server.kill());
      });
    } else if (process.env.DF_SMOKE_SFTP) session.on('sftp', acceptSftp => require('./fixtures/sftp.cjs').serveSftp(
      acceptSftp(), path.join(dir, 'remote'), utils.sftp, {disconnect:()=>client.end(),onStall:()=>{}}));
    let size = {};
    session.on('pty', (ok, reject, { cols, rows }) => { size = { cols, rows }; ok(); });
    session.on('exec', async (ok, reject, { command }) => {
      if (command === require('../electron/sshResources.cjs').command) {
        if (!process.env.DF_SMOKE_RESOURCES) return reject();
        return require('./smoke-ssh-resources-electron.cjs').serve(ok());
      }
      if (!shell) return reject();
      if (process.env.DF_SFTP_ACCESS && command.includes('/usr/bin/sudo -k ')) {
        return require('./smoke-sftp-access-electron.cjs').serve(ok(), command, shellHome);
      }
      const bin = '/bin/' + shell;
      const env = { HOME: shellHome, SHELL: bin, PATH: '/bin:/usr/bin', TERM: 'xterm-256color', HISTFILE: '/dev/null' };
      if (process.env.DF_SMOKE_ASSIST) env.LANG = 'en_US.UTF-8';
      if (command.startsWith('printf ') && command.includes('DF_SHELL:')) {
        const stream = ok();
        probes++;
        if (process.env.DF_SMOKE_GRID) {
          const [width, height] = chat.getSize();
          chat.setSize(width - 200, height - 130);
          await delay(450);
        }
        if (scenario86 === 'timeout') return;
        if (slowShell === 'probe') await delay(2600);
        if (!stream.writable || stream.destroyed) return;
        const reply = require('node:child_process').execFileSync(bin, ['-c', command], { env });
        stream.write(reply);
        stream.exit(0);
        stream.end();
        return;
      }
      if (process.env.DF_SMOKE_CHILD && command.startsWith('LC_ALL=C ps -A ')) {
        // The unprivileged fixture uses a shell function instead of a real sudo monitor.
        const pid = Number(command.match(/-v root=(\d+)/)?.[1]);
        assert([...fixtureShells].some(child => child.pid === pid), 'bound login shell PID');
        const stream = ok();
        stream.write('DF_CHILD_SHELL:bash\n');
        stream.exit(0);
        stream.end();
        return;
      }
      const prefix = resources && command.startsWith("cd '") ? "cd '"+path.join(dir,"project")+"' || exit 1\n" : "";
      if (command !== prefix + startupCommand(shell, command.match(/633;D;([a-f0-9-]{36});/)?.[1])) { businessExecs++; return reject(); }
      const stream = ok();
      launches++;
      if (scenario86 === 'recovery' && launches === 1) {
        stream.on('data', () => sshWrites++);
        stream.write('DF_PREVIOUS_PROMPT\r\nuser@host:~$ ');
        return;
      }
      if (slowShell === 'prompt') await delay(2200);
      if (!stream.writable || stream.destroyed) return;
      const child = require('node-pty').spawn(bin, ['-c', command], { env, cwd: shellHome, ...size });
      session.on('window-change', (accept, reject, { cols, rows }) => {
        if (cols && rows) child.resize(cols, rows);
        accept?.();
      });
      stream.on('data', (data) => { sshWrites++; child.write(data.toString()); });
      child.onData((data) => { if (stream.writable) stream.write(data); });
      fixtureShells.add(child);
      child.onExit(() => {
        fixtureShells.delete(child);
        if (stream.writable) { stream.exit(0); stream.end(); }
      });
      stream.on('close', () => child.kill());
    });
    session.on('shell', (ok) => {
      const stream = ok();
      stream.on('data', (data) => {
        sshWrites++;
        if (data.toString().includes('fixture')) {
          stream.write('\x1b]633;E;fixture\x07\x1b]633;C\x07远程中文错误\r\n\x1b]633;D;7\x07$ ');
        }
      });
      if (slowShell) return stream.write('Last login: test\r\nuser@host:~$ ');
      setTimeout(() => stream.write('SSH_SCREEN_FIXTURE\r\n$ '), 300);
    });
  }));
});

let chat;
async function wait(fn, name) {
  for (let i = 0; i < 120; i++) {
    const result = await fn();
    if (result) return result;
    await delay(100);
  }
  throw new Error('Timeout ' + name);
}
const evaluate = code => chat.webContents.executeJavaScript(code, true);
const has = text => evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`);
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const connect = async target => {
  const tab = await evaluate(`import('/src/shared/hostWorkspace.ts').then(m=>m.connectHostWorkspace(${JSON.stringify(target)}))`);
  const sessionId = await wait(() => evaluate(`import('/src/shared/terminalSessionRegistry.ts').then(m=>m.getTerminalSessionId('${tab.tabId}'))`), 'session');
  return { ...tab, sessionId };
};
const input = ({sessionId}, data) => evaluate(`window.electronAPI.invoke('${sessionId.startsWith('ssh_') ? 'ssh' : 'pty'}:input', ${JSON.stringify({sessionId, data})})`);
const bar = '.terminal-instance.active .terminal-command-bar';
const statusBar = bar + ':has(> span[aria-live])';
const historyPanel = '.terminal-instance.active .terminal-tools .tc-history';
const lastPrompt = () => JSON.stringify(requests.at(-1).messages.at(-1));
async function sendDraft(count) {
  await wait(() => has('取消排障'), 'draft');
  await delay(250);
  assert.equal(requests.length, count, 'staging must not send');
  await evaluate(`(() => {
    const field = document.querySelector('.diagnosis-draft + .chat-input-dock textarea');
    if (!field) throw new Error('no draft editor');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,field.value+' 请重点检查环境变量');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await delay(100);
  assert.equal(requests.length, count);
  await click('.diagnosis-draft + .chat-input-dock .chat-send-btn');
  await wait(() => requests.length > count,'manual submit');
  assert.match(lastPrompt(), /请重点检查环境变量/);
}
async function verifyBlock(target, name, expected) {
  const { sessionId, tabId } = target;
  const read = () => evaluate(`window.electronAPI.invoke("terminal:command:state",${JSON.stringify({sessionId,tabId,includeRecent:true})})`);
  const state = await read();
  const agent = state.recent.find(row => row.source === 'agent');
  assert(agent?.tool?.requestId && agent.tool.topicId === target.topicId, 'capture belongs to topic: '+JSON.stringify(agent));
  const mark = '.terminal-instance.active .tc-mark[data-command-id="'+agent.commandId+'"]';
  const locate = '.agent-terminal-locate';
  if (name === 'local' && longSession) {
    await wait(() => evaluate(`!!document.querySelector('${mark}:not([hidden])')`), 'Pi marker');
    assert.equal(await evaluate(`!!document.querySelector('${locate}')`), false, 'original card unmounted');
    await click(mark);
    await wait(() => evaluate(`(() => {
      const card = document.querySelector('${locate}')?.closest('.agent-tool-card');
      if (!card) return false;
      const rect = card.getBoundingClientRect();
      return rect.top > 0 && rect.bottom < innerHeight && !!card.getAnimations().length;
    })()`), 'virtualized card visible');
    console.log('PASS original card located across 300 extra tool rows');
  }
  await wait(() => evaluate(`!!document.querySelector('${locate}') && !!document.querySelector('${mark}:not([hidden])')`), name+' marker and card');
  const currentRow = () => evaluate(`(() => {
    const button = document.querySelector('${mark}');
    const rows = Array.from(button.closest('.terminal-instance').querySelectorAll('.xterm-rows > div'));
    const y = button.getBoundingClientRect().top;
    return rows.filter(el=>Math.abs(el.getBoundingClientRect().top-y)<2).map(r=>r.textContent).join('');
  })()`);
  console.log('marker row', name, await currentRow());
  assert((await currentRow()).includes(expected), 'marker on original command');
  if (name === 'local') {
    const [width, height] = chat.getSize();
    chat.setSize(width + 96, height);
    await delay(250);
    assert((await currentRow()).includes(expected), 'marker after resize');
    chat.setSize(width, height);
    await delay(250);
    await input(target, "printf '%s\\n' {1..90}\r");
    await wait(() => evaluate(`document.querySelector('${mark}')?.hidden`), 'marker scrolled away');
  }
  const count = requests.length;
  const writes = sshWrites;
  assert.equal(await evaluate(`document.querySelectorAll('${locate}').length`), 1);
  await click(locate);
  await wait(() => evaluate(`!!document.querySelector('${mark}.selected:not([hidden])')`), 'chat to terminal');
  await wait(() => evaluate(`!!document.querySelector('.terminal-instance.active .tc-line-flash')`), 'terminal highlight');
  assert((await currentRow()).includes(expected), 'highlight is on correct command');
  await click(mark);
  await wait(() => evaluate(`document.querySelector('${locate}').closest('.agent-tool-card').getAnimations().length>0`), 'terminal to chat');
  if (process.env.DF_BLOCK_SHOTS) writeFileSync(path.join(process.env.DF_BLOCK_SHOTS, 'df81-'+name+'.png'), (await chat.capturePage()).toPNG());
  await click(bar+' button[aria-label="最近命令与排障选项"]');
  const history = historyPanel+' .ch-entry[data-command-id="'+agent.commandId+'"]';
  await wait(() => evaluate(`!!document.querySelector('${history}')`), 'agent history');
  await click(history+' [title="定位命令"]');
  await wait(() => has('返回最新'), 'history reveal');
  await click(bar+' .tc-cta');
  if (name === 'local' && !longSession) {
    const tabs = fn => evaluate(`import('/src/shared/workspaceTabs.ts').then(m=>${fn})`);
    const topic = JSON.stringify('chat:'+target.topicId);
    const terminal = JSON.stringify('terminal:'+tabId);
    const original = await tabs('m.getWorkspaceTabs().tabs.map(t=>t.id)');
    await tabs(`{ m.clearWorkspaceSplit(); m.activateWorkspaceTab(${topic}, {restoreHostSplit:false}); }`);
    await wait(() => tabs(`m.getWorkspaceTabs().activeTabId === ${topic} && !m.getWorkspaceTabs().split`), 'chat only');
    await click(locate);
    // The gutter and xterm rows render on separate frames when a tab becomes visible.
    await wait(async () => await evaluate(`!!document.querySelector('${mark}.selected:not([hidden])')`) &&
      (await currentRow()).includes(expected), 'correct command after reflow');
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    assert((await currentRow()).includes(expected), 'command remains aligned after reflow');
    await click(mark);
    await wait(() => tabs(`m.getWorkspaceTabs().activeTabId === ${topic} && !m.getWorkspaceTabs().split`), 'reveal hidden chat');
    await wait(() => evaluate(`document.querySelector('${locate}')?.closest('.agent-tool-card').getAnimations().length > 0`), 'hidden chat card highlighted');
    assert.deepEqual(await tabs('m.getWorkspaceTabs().tabs.map(t=>t.id)'), original);
    await tabs(`m.bindWorkspaceSplit(${topic}, ${terminal})`);
    console.log('PASS navigation between separate tabs without creating a new tab or split');
  }
  assert.equal(requests.length, count);
  assert.equal(sshWrites, writes);
  console.log('PASS',name,'precise marker, both directions and history without extra input');
  if (name === 'local' && longSession) {
    const allMarks = '.terminal-instance.active .tc-mark';
    const markerCount = () => evaluate(`document.querySelectorAll('${allMarks}').length`);
    await input(target, 'true\r'.repeat(25));
    await wait(async () => (await markerCount()) >= 28, '25 more commands');
    assert.equal((await read()).recent.length, 20);
    await click(locate);
    await wait(() => has('返回最新'), 'locate beyond evidence limit');
    assert.equal(await evaluate(`!!document.querySelector('${bar} button[title="将本条命令和输出加入排障草稿"]')`), false);
    await click(bar+' .tc-cta');
    await input(target, 'true\r'.repeat(185));
    await wait(() => evaluate(`!document.querySelector('${mark}') && !document.querySelector('${locate}')`), 'evicted Pi block');
    await wait(async () => (await read()).activity === 'ready' && (await markerCount()) === 200, 'block limit');
    await evaluate(`document.querySelector('.terminal-instance.active .xterm textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',metaKey:true,bubbles:true,cancelable:true}))`);
    await wait(async () => (await markerCount()) === 0, 'clear screen');
    await delay(150);
    assert.equal(await evaluate(`!!document.querySelector('input[placeholder^="跳转到"]')`), false);
    assert.equal(requests.length, count);
    console.log('PASS 20 evidence rows, 200 anchors, Cmd+K cleanup');
    await input(target, "true\ryes 0123456789012345678901234567890123456789 | head -c 10485760; printf '\\nDF_%s\\n' END\r");
    await wait(() => evaluate("document.querySelector('.terminal-instance.active .xterm-rows').textContent.includes('DF_END')"), '10 MiB of output');
    assert.equal(await markerCount(), 0, 'scrollback disposed the starting rows');
    console.log('PASS 10 MiB output and scrollback cleanup');
  }
}
async function verifyControl(target, takeover) {
  const service = require('../electron/sshService.cjs');
  const activity = () => evaluate(`window.electronAPI.invoke('terminal:command:state', ${JSON.stringify(target)}).then(s=>s.activity)`);
  const until = (name) => wait(async () => (await activity()) === name, name);
  const exec = (command, timeout) => service.runCommandInSshSession(target.sessionId, command, timeout);
  const blocked = async () => {
    const count = sshWrites;
    await assert.rejects(exec('echo MUST_NOT_RUN'), /终端状态已变化|上一条命令/);
    assert.equal(sshWrites, count);
  };
  await input(target, 'echo partial');
  await until('editing');
  await blocked();
  await input(target, '\x03');
  await until('ready');
  await input(target, 'vim -Nu NONE -i NONE -n\r');
  await until('interactive');
  await blocked();
  await input(target, '\x1b:q!\r');
  await until('ready');
  console.log('PASS partial line, vim and prompt restoration');
  toolCommand = "printf 'Password: '; read -s response; printf '\\nDF_RESUMED\\n'";
  if (takeover) toolCommand = 'sleep 30';
  const count = requests.length;
  if (!await evaluate("!!document.querySelector("+JSON.stringify(bar+' button[aria-label="排查当前屏幕"]')+")"))
    await click(bar+' [aria-label="最近命令与排障选项"]');
  const fromHistory = await evaluate("!!document.querySelector('.ch-head')");
  if (fromHistory) await click(historyPanel+' [aria-label="历史设置与排障"]');
  await click((fromHistory ? historyPanel : bar)+' button[aria-label="排查当前屏幕"]');
  if (fromHistory) {
    await wait(() => has("加入输入框"), "screen preview");
    await click(bar + " .tc-preview .tc-cta");
  }
  await sendDraft(count);
  await wait(() => has('诊断样例回复'+(count+1)), 'diagnosis before authentication');
  await wait(() => has('继续排查'), 'follow up');
  await click('.diagnosis-followup button');
  await click('.diagnosis-followup button');
  if (takeover) {
    await wait(() => has('接管'), 'Pi takeover');
    await wait(() => evaluate(`!!document.querySelector('.agent-terminal-locate') &&
      !!document.querySelector('.terminal-instance.active .tc-mark[data-source="agent"][data-status="running"]')`), 'running Pi link');
    const writes = sshWrites;
    await click('.agent-terminal-locate');
    await wait(() => evaluate(`!!document.querySelector('.terminal-instance.active .tc-mark.selected')`), 'running command navigation');
    assert.equal(sshWrites, writes);
    await click(bar+' button[title^="停止本轮"]');
    await until('recovering');
    await wait(() => has('没有运行中的工具'), 'Pi aborted');
    assert.equal(sshWrites, writes);
    await blocked();
    await input(target, '\x03');
    await until('ready');
    await delay(400);
    assert.equal(requests.length, count+2, 'Pi must not retry after takeover');
    await verifyBlock(target, 'zsh', 'sleep 30');
    console.log('PASS Pi aborted on takeover without disturbing the running program');
    return;
  }
  await until('password');
  await wait(() => has('前往终端输入'), 'password handback');
  await click(bar+' button[title^="直接在终端"]');
  assert.equal(await evaluate("document.activeElement.closest('.terminal-instance.active')?.querySelector('.xterm textarea') === document.activeElement"), true, 'terminal focus');
  await delay(5500);
  assert.equal(await activity(), 'password', 'the normal five-second timeout is suspended');
  const secret = 'fixture-' + randomUUID();
  await input(target, secret+'\r');
  await until('ready');
  await wait(() => has('诊断样例回复'+(count+3)), 'Pi resumed');
  assert.match(lastPrompt(), /DF_RESUMED/);
  assert(!JSON.stringify(requests).includes(secret));
  assert(!await has(secret));
  console.log('PASS Pi password handback, focused xterm, resumed without sending credential');
  await verifyBlock(target, 'bash', 'Password:');
  const foreground = exec('sleep 20');
  const cancelled = assert.rejects(foreground, /接管/);
  await wait(() => has('接管'), 'takeover button');
  const before = sshWrites;
  await click(bar+' button[title^="停止本轮"]');
  await cancelled;
  await until('recovering');
  await blocked();
  assert.equal(sshWrites, before, 'no injected keystrokes on handover');
  await input(target, '\x03');
  await until('ready');
  const pending = assert.rejects(exec('sleep 20'), /接管/);
  await until('running');
  await delay(300);
  await input(target, '\x03');
  await pending;
  await until('ready');
  await assert.rejects(exec('sleep 20', 5000), /超时/);
  await until('ready');
  assert.match((await exec('printf DF_AFTER_INTERRUPT')).output, /DF_AFTER_INTERRUPT/);
  console.log('PASS manual takeover, physical Ctrl+C, timeout and subsequent execution');
}
async function smoke() {
  await Promise.all([http,ssh].map(server => new Promise(resolve => server.listen(0,'127.0.0.1', resolve))));
  const port = ssh.address().port;
  await require('../electron/sshHostTrust.cjs').createSshHostVerifier(path.join(profile, 'ssh-host-fingerprints.json'), async () => true)(
    {host:'127.0.0.1', port, key:utils.parseKey(key).getPublicSSH(), isActive:()=>true});
  const sshHosts = [{id:'alias',name:'Alias',host:'127.0.0.1',port,user:'bash',authMethod:'password',password}];
  if (scenario86 === 'route') {
    otherServer = new Server({hostKeys:[key]}, client => {
      client.on('error',()=>{});
      client.on('authentication', ctx => ctx.password === password ? ctx.accept() : ctx.reject(['password']));
      client.on('ready',()=>client.on('session',accept=>accept().on('exec',(ok,reject,{command})=>{
        otherExecs++;
        if (command !== 'hostname') return reject();
        const stream = ok();
        stream.write('DF_OTHER_HOST');
        stream.exit(0);
        stream.end();
      })));
    });
    await new Promise(resolve=>otherServer.listen(0,'127.0.0.1',resolve));
    const other = {...sshHosts[0], id:'beta', name:'Beta',port:otherServer.address().port};
    sshHosts.push(other);
    await require('../electron/sshHostTrust.cjs').createSshHostVerifier(path.join(profile,'ssh-host-fingerprints.json'),async()=>true)(
      {host:other.host,port:other.port,key:utils.parseKey(key).getPublicSSH(),isActive:()=>true});
  }
  if (advanced || process.env.DF_SMOKE_RECONNECT) {
    mkdirSync(vaultDir);
    mkdirSync(path.join(profile,'vault-knowledge'),{recursive:true});
    writeFileSync(path.join(profile,'vault-knowledge','vaults.json'), JSON.stringify({
      vaults:[{id:vaultId,path:require('node:fs').realpathSync(vaultDir),name:'临时验证库',excludes:[],createdAt:Date.now()}]
    }));
  }
  const live = liveResources && require('./smoke-workspace-resources-real.cjs').prepare(realSettingsFile, profile);
  writeFileSync(path.join(profile,'da_settings.json'), JSON.stringify({
    ...((scenario86 || handoff || resources) && {sshHosts}),
    selectionEnabled: false, activeChatAgentId:'personal-assistant',
    ...(policy === 'smart' && {defaultModels:{decision:{providerId:'fixture',modelName:'decision'}}}),
    providers: [{id:'fixture',decisionModels:['decision'], name:'Fixture', type:'openai', enabled:true, apiHost:'http://127.0.0.1:'+http.address().port, models:handoff ? ['fixture','ops-model'] : ['fixture'], apiKey:'fixture'}],
    agents: [{id:'personal-assistant', name:'测试助手', knowledgeBaseIds:advanced || process.env.DF_SMOKE_RECONNECT?[vaultId]:[], providerId:'fixture', modelName:'fixture',
      chatMode: policy==='plan' || policy==='smart' ? policy : process.env.DF_SMOKE_APPROVAL || scenario86==='denied' ? 'normal' : 'full-auto'},
      ...(handoff || resources ? [
        {id:'ops',name:'运维助手',providerId:'fixture',modelName:'ops-model',chatMode:'full-auto',soul:'DF_OPS_ONLY'},
        {id:'dev',name:'研发助手'},
        {id:'data',name:'数据分析助手 · 日志分析和资源使用情况'},
      ] : [])],
    ...(live && live.settings),
  }));
  // Terminal is scene-gated, and migration deliberately strips per-agent overrides.
  // Restrict the isolated main process only, leaving the renderer to read actual availability.
  if (policy === 'disabled') require('../electron/agentEnvironmentPolicy.json').contexts.terminal.blocked.push('Terminal');
  require('../electron/main.cjs');
  const main = await wait(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL() && !w.webContents.isLoading()), 'main');
  await main.webContents.executeJavaScript("window.electronAPI.invoke('open_chat_window')");
  chat = await wait(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('window=chat') && !w.webContents.isLoading()), 'chat');
  await wait(() => evaluate("!!document.querySelector('.terminal-page')"), 'terminal page');
  if (live) {
    await live.run({dir, chat, evaluate, input, wait, click, ...smokeControls()});
    assert.equal(requests.length, 0, 'Unexpected use of fixture model');
    return;
  }
  if (resources) return require('./smoke-workspace-resources-electron.cjs')({
    dir, chat, evaluate, click, wait, has, requests, ...smokeControls(),
  });
  if (handoff) return require('./smoke-agent-handoff-electron.cjs')({
    profile, chat, evaluate, click, wait, has, requests, connect, input, connections:()=>connections, writes:()=>sshWrites, ...smokeControls(),
  });
  if (process.env.DF_SMOKE_RESOURCES) return require('./smoke-ssh-resources-electron.cjs').verify({
    chat, port, password, connect, input, evaluate, click, wait, has, requests, sendDraft,
    writes: () => sshWrites, ...smokeControls()
  });
  if (process.env.DF_SMOKE_FORWARD) return require('./smoke-ssh-forward-electron.cjs').verify({
    profile, chat, port, password, connect, input, evaluate, click, wait, has, requests, ...smokeControls()
  });
  if (process.env.DF_COMMAND_HISTORY) return require('./smoke-command-history-electron.cjs')({
    profile, chat, port, password, connect, input, evaluate, click, wait, has, requests, ...smokeControls()
  });
  if (process.env.DF_SMOKE_SFTP && !process.env.DF_SMOKE_SIDEBAR) return require('./smoke-sftp-electron.cjs')({dir,connect,port,password,evaluate,click,wait,chat,input,requests});
  if (process.env.DF_SMOKE_CHILD) {
    const target = await connect({kind:'quick',host:{id:'child',name:'子 Shell 验证',host:'127.0.0.1',port,user:'bash',authMethod:'password',password}});
    const read = () => evaluate("window.electronAPI.invoke('terminal:command:state',"+JSON.stringify({tabId:target.tabId,sessionId:target.sessionId,includeRecent:true})+")");
    const {btn} = smokeControls();
    const ready = () => wait(async () => (await read()).activity === 'ready', 'ready');
    await ready();
    // Local fixture only: shadow sudo with a function launching a second, unprivileged Bash.
    await input(target, "sudo() { PS1='[root@demo tmp]# ' /bin/bash --noprofile --norc -i; }; [[ $(type -t sudo) = function ]]\r");
    await wait(async () => (await read()).latest?.exitCode === 0, 'fixture function');
    await ready();
    const before = sshWrites + 1;
    await input(target, 'sudo su\r');
    await wait(async () => {
      const state = await read();
      return state.inChild && state.activity === 'ready';
    }, 'automatic child recognition');
    assert.equal(sshWrites,before+1);
    assert(!await has('启用命令识别'));
    console.log('PASS automatic child integration, no manual click');
    toolCommand = 'printf "DF_CHILD_%s\\n" OK';
    await evaluate("(()=>{const el=document.querySelector('.chat-input-dock textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'验证'); el.dispatchEvent(new Event('input',{bubbles:true}));})()");
    await delay(100);
    await click('.chat-input-dock .chat-send-btn');
    await wait(() => has('拒绝'), 'approval card');
    assert.equal(sshWrites,before+1);
    await btn('允许');
    await wait(() => requests.length >= 2, 'child result');
    assert.match(lastPrompt(),/DF_CHILD_OK/);
    assert.equal(sshWrites,before+2);
    assert.equal((await read()).latest.source,'agent');
    console.log('PASS Pi approval, single command and result');
    await input(target,'exit\r');
    await wait(async () => (await read()).latest?.source === 'user','parent');
    await ready();
    await input(target,'true\r');
    await wait(async () => (await read()).recent[0]?.label === 'true','parent command');
    assert(!(await read()).inChild);
    console.log('PASS original shell recovered');
    return;
  }
  if (scenario86) return verify86(port);
  if (slowShell) {
    const target = await connect({kind:'quick',host:{id:'slow',name:'慢速 SSH',host:'127.0.0.1',port,user:'bash',authMethod:'password',password}});
    toolCommand = 'printf "DF_HOST_%s\\n" INFO';
    const state = () => evaluate(`window.electronAPI.invoke('terminal:command:state',${JSON.stringify({sessionId:target.sessionId,tabId:target.tabId,includeRecent:true})})`);
    await wait(()=>evaluate("!!document.querySelector('.chat-input-dock textarea')"),'input');
    await evaluate(`(()=>{const el=document.querySelector('.chat-input-dock textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'机器信息'); el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await delay(100);
    await click('.chat-input-dock .chat-send-btn');
    await wait(()=>requests.length>=2,'Terminal result');
    const status = await state();
    console.log('startup',slowShell,status.activity,status.integrated,'writes',sshWrites);
    assert(!lastPrompt().includes('尚未确认 Shell 提示符'),'终端状态已变化，未发送命令。尚未确认 Shell 提示符');
    assert.match(lastPrompt(),/DF_HOST_INFO/);
    assert.equal(sshWrites,1);
    assert.equal(status.recent.length,1);
    assert.equal(status.recent[0].exitCode,0);
    assert.equal(status.recent[0].source,'agent');
    console.log('PASS slow',slowShell,'Pi command on bound SSH terminal exactly once');
    return;
  }
  if (process.env.DF_SMOKE_RECONNECT) return reconnectSmoke(port);
  const local = await connect({ kind: 'local' });
  if (process.env.DF_SMOKE_ASSIST) return require('./smoke-terminal-assist-electron.cjs')({
    realSettingsFile, dir, chat, local, input, wait, evaluate, click, requests, connect, port, password, ...smokeControls()
  });
  if (process.env.DF_SMOKE_SIDEBAR) return require('./smoke-terminal-sidebar-electron.cjs')({
    dir, chat, local, input, wait, evaluate, click, requests, connect, port, password, ...smokeControls()
  });
  if (process.env.DF_SMOKE_GRID) return require('./smoke-terminal-grid-electron.cjs')({
    chat, local, wait, evaluate, connect, input, port, password
  });
  if (process.env.DF_SMOKE_COPY) return require('./smoke-terminal-copy-electron.cjs')({ dir, chat, local, input, wait, evaluate });
  if (process.env.DF_SMOKE_VIM) return require('./smoke-vim-electron.cjs')({
    dir, chat, local, input, wait, evaluate
  });
  if (process.env.DF_SMOKE_WORKFLOW) {
    await workflow(local, 'local');
    if (policy) return;
    for (const shell of ['zsh', 'bash']) {
      const target = await connect({kind:'quick',host:{id:shell,name:shell,host:'127.0.0.1',port,user:shell,authMethod:'password',password}});
      await workflow(target, shell);
      await input(target, 'exit\r');
      await wait(() => !fixtureShells.size, 'SSH shell exit');
    }
    return;
  }
  if (process.env.DF_SMOKE_LONG && !process.env.DF_SMOKE_APPROVAL) longSession = local;
  await delay(800);
  await input(local, 'false\r');
  await wait(() => has('退出 1'), 'local failure');
  assert.equal(requests.length, 0);
  const manual = '.terminal-instance.active .tc-mark[data-source="user"][data-status="failed"]';
  await wait(() => evaluate(`!!document.querySelector('${manual}:not([hidden])')`), 'manual failure marker');
  await click(manual);
  await wait(() => has('返回最新'), 'manual block selected');
  await click(bar+' button[title="将本条命令和输出加入排障草稿"]');
  await wait(() => has('取消排障'), 'first draft');
  await click('.diagnosis-draft button');
  assert.equal(requests.length, 0);
  await click(bar+' .tc-cta');
  await wait(async () => !await has('返回最新'), 'resume latest command');
  await click(bar+' .tc-cta');
  await sendDraft(0);
  await wait(() => has('诊断样例回复1'), 'local diagnosis');
  assert.match(lastPrompt(), /false/);
  assert.match(lastPrompt(), /退出码 1/);
  assert.equal(requests[0].tools?.length || 0, 0);
  console.log('PASS local command & no tool exposure');
  await wait(() => has('继续排查'), 'follow up');
  await click('.diagnosis-followup button');
  await click('.diagnosis-followup button');
  if (process.env.DF_SMOKE_APPROVAL) {
    await wait(() => has('拒绝'), 'approval card');
    assert.equal(await evaluate("!!document.querySelector('.agent-terminal-locate')"), false);
    await input(local, 'echo partial');
    await delay(100);
    await evaluate("Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim()==='允许').click()");
  }
  await wait(() => has('诊断样例回复3'), 'follow up response');
  assert.deepEqual(requests[1].tools.map(t => t.function.name).sort(), ['Terminal', 'terminal_context']);
  if (!process.env.DF_SMOKE_APPROVAL) assert.match(lastPrompt(), /DF_CHECK/);
  const result = await evaluate(`window.electronAPI.invoke('terminal:command:state', ${JSON.stringify({...local, includeRecent:true})})`);
  if (process.env.DF_SMOKE_APPROVAL) {
    assert.equal(result.latest.source, 'user');
    assert.match(lastPrompt(), /等待期间用户已操作终端，未发送命令/);
    console.log('PASS blocked after user typed while approval pending');
  } else {
    assert.equal(result.latest.source, 'agent');
    assert.equal(result.latest.exitCode, 0);
    assert.equal(result.recent.filter(r=>r.source==='agent').length,1);
    console.log('PASS scoped follow-up, Pi executed command once');
    await verifyBlock(local, 'local', 'DF_CHECK');
  }
  const remote = await connect({kind:'quick',host:{id:'test',name:'SSH test', host:'127.0.0.1',port,user:'test',authMethod:'password',password}});
  await delay(1100);
  const before = sshWrites;
  await assert.rejects(require('../electron/sshService.cjs').runCommandInSshSession(remote.sessionId, 'echo blocked'), /未启用命令识别，未发送命令/);
  assert.equal(sshWrites, before, 'plain shell rejects the command without sending any input');
  await click(bar+' button[aria-label="排查当前屏幕"]');
  await sendDraft(3);
  await wait(() => has('诊断样例回复4'), 'screen diagnosis');
  assert.match(lastPrompt(), /SSH_SCREEN_FIXTURE/);
  assert.match(lastPrompt(), /退出码未知/);
  assert.equal(sshWrites, before);
  console.log('PASS unmarked SSH screen, no terminal writes');
  await input(remote, 'fixture\r');
  await wait(() => has('退出 7'), 'SSH marker');
  await click(bar+' .tc-cta');
  await sendDraft(4);
  await wait(() => has('诊断样例回复5'), 'SSH failure diagnosis');
  assert.match(lastPrompt(), /远程中文错误/);
  assert.match(lastPrompt(), /退出码 7/);
  assert.equal(sshWrites, before+1);
  assert.equal(requests.length, 5);
  if (process.env.DF_SMOKE_SCREENSHOT) writeFileSync(process.env.DF_SMOKE_SCREENSHOT, (await chat.capturePage()).toPNG());
  assert(requests.slice(3).every(r => !r.tools?.length));
  console.log('PASS SSH failure, UTF-8, session isolation, no extra writes');
  await assert.rejects(evaluate(`window.electronAPI.invoke('terminal:diagnosis:prepare', ${JSON.stringify({...local,sessionId:remote.sessionId, source:{kind:'screen',text:'wrong session'}})})`));
  console.log('PASS mismatched binding rejected');
  await evaluate("window.dispatchEvent(new CustomEvent('terminal:diagnose', { detail: {tabId:'"+remote.tabId+"', selection:'TEST_SELECTION\\npassword=FAKE_PASSWORD\\nREMOVE_THIS'} }))");
  await wait(() => has('加入输入框'), 'redaction preview');
  assert(!await has('FAKE_PASSWORD'));
  await evaluate("Array.from(document.querySelectorAll('.tc-popover label')).find(label => label.textContent.includes('REMOVE_THIS')).querySelector('input').click()");
  await click(bar+' .tc-popover .tc-cta');
  await sendDraft(5);
  await wait(() => has('诊断样例回复6'), 'selection diagnosis');
  assert.match(lastPrompt(), /TEST_SELECTION/);
  assert.doesNotMatch(lastPrompt(), /FAKE_PASSWORD|REMOVE_THIS|SSH_SCREEN_FIXTURE/);
  console.log('PASS selection redaction and line removal');
  for (const [index, shell] of ['bash','zsh','bash'].entries()) {
    const before = sshWrites;
    const target = await connect({kind:'quick',host:{id:shell,name:shell,host:'127.0.0.1',port,user:shell,authMethod:'password',password}});
    await wait(() => evaluate(`document.querySelector('${statusBar}')?.innerText.includes('${shell} · 命令识别已启用')`), shell+' automatic integration');
    assert.equal(sshWrites, before, 'no bootstrap text written to PTY');
    await input(target, 'test "$DF_PROFILE" = preserved && (exit 7)\r');
    await wait(() => evaluate(`document.querySelector('${statusBar}')?.innerText.includes('退出 7')`), shell+' exit');
    assert.equal(sshWrites, before + 1);
    const state = await evaluate(`window.electronAPI.invoke('terminal:command:state', ${JSON.stringify({...target,includeRecent:true})})`);
    assert.equal(state.recent.length, 1);
    assert.equal(state.detectedShell, shell);
    for (const file of profiles) assert.equal(readFileSync(path.join(shellHome,file),'utf8'), '# fixture\nexport DF_PROFILE=preserved\n');
    console.log('PASS', shell, 'automatic markers and unchanged remote profiles');
    if (!process.env.DF_SMOKE_APPROVAL && index < 2) await verifyControl(target, index === 1);
    await input(target, 'exit\r');
    await delay(300);
  }
}
smoke().then(() => finish(0)).catch(async err => {
  console.error(err);
  if (chat && !liveResources) {
    console.error(await evaluate('document.body.innerText.slice(-900)').catch(()=> ''));
    if (process.env.DF_BLOCK_SHOTS) writeFileSync(path.join(process.env.DF_BLOCK_SHOTS, 'df81-error.png'), (await chat.capturePage()).toPNG());
  }
  return finish(1);
});
async function finish(code) {
  require('../electron/ptyService.cjs').killAllSessions();
  require('../electron/sshService.cjs').killAllSshSessions();
  http.close();
  ssh.close();
  otherServer?.close();
  for (const child of fixtureShells) child.kill();
  for (let i = 0; i < 40 && fixtureShells.size; i++) await delay(50);
  if (fixtureShells.size) {
    console.error('SSH fixture shells still running at shutdown');
    code = 1;
  }
  await delay(300); // Drain local PTY exit callbacks before app.exit tears down Node.
  try { rmSync(dir, {recursive:true, force:true, maxRetries:3}); } finally { app.exit(code); }
}

function smokeControls() {
  const until = async (selector, name) => wait(() => evaluate("!!document.querySelector("+JSON.stringify(selector)+")"), name || selector);
  const btn = async (text, root = 'body') => {
    const find = "Array.from(document.querySelectorAll("+JSON.stringify(root)+")).flatMap(r=>Array.from(r.querySelectorAll('button'))).find(b=>!b.disabled && !!b.offsetWidth && b.textContent.trim()==="+JSON.stringify(text)+")";
    await wait(() => evaluate("!!"+find), 'button '+text);
    await evaluate(find+'.click()');
  };
  const press = async (text, root = 'body') => {
    const find = "Array.from(document.querySelector("+JSON.stringify(root)+")?.querySelectorAll('button,[role=menuitem]')??[]).find(b=>!b.disabled && !!b.offsetWidth && b.textContent.trim()==="+JSON.stringify(text)+")";
    await wait(() => evaluate("!!"+find), 'visible '+text);
    const point = await evaluate("(()=>{const b="+find+"; b.scrollIntoView({block:'nearest'}); const r=b.getBoundingClientRect(); const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);return {x,y,ok:b.contains(document.elementFromPoint(x,y))}})()");
    assert(point.ok,'covered '+text);
    for (const type of ['mouseMove','mouseDown','mouseUp']) chat.webContents.sendInputEvent({type, x:point.x, y:point.y,button:'left',clickCount:1});
    await delay(125);
  };
  const field = async (label, text) => {
    const selector = '[aria-label="'+label+'"]';
    await until(selector);
    await evaluate("(()=>{const el=document.querySelector("+JSON.stringify(selector)+"); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,"+JSON.stringify(text)+"); el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));})()");
    await delay(80);
  };
  return {until,btn,press,field};
}

async function workflow(target, shell) {
  const { tabId, sessionId } = target;
  const read = () => evaluate("window.electronAPI.invoke('terminal:command:state',"+JSON.stringify({tabId,sessionId,includeRecent:true})+")");
  const {until,btn,press,field} = smokeControls();
  const shot = async name => {
    await delay(250);
    if (process.env.DF_BLOCK_SHOTS) writeFileSync(path.join(process.env.DF_BLOCK_SHOTS,(advanced?'df84-':'df82-')+shell+'-'+name+'.png'), (await chat.capturePage()).toPNG());
  };
  await wait(async () => (await read()).activity === 'ready', 'ready');
  const n = requests.length;
  if (advanced) {
    await evaluate("window.electronAPI.invoke('chat:topics:updateMeta',"+JSON.stringify({topicId:target.topicId,knowledgeBaseIds:[vaultId]})+")");
    const writes = sshWrites;
    for (let i=1;i<=2;i++) {
      await input(target,'df84_unknown_command\r');
      await wait(async () => (await read()).recent.length === i && (await read()).activity === 'ready','incident '+i);
    }
    const incident = (await read()).incident;
    assert.equal(incident.commandIds.length,1);
    if (shell !== 'bash') assert.equal(incident.count,2);
    await shot('incident');
    assert.equal(requests.length,n);
    if (shell !== 'local') assert.equal(sshWrites,writes+2);
    await btn('排障',bar);
    if (incident.category !== '命令失败') await btn('加入输入框',bar);
    await sendDraft(n);
    await wait(() => has('继续排查'),'toolbar visible');
    await shot('toolbar');
    if (shell === 'local') {
      await press('验证结果','.df-actions');
      await field('生成补充要求','保留此目标');
      await press('继续排查','.df-actions');
      await field('排障追问','保留追问');
      assert(!await evaluate("!!document.querySelector('.df-check-panel')"));
      for (const type of ['keyDown','keyUp']) chat.webContents.sendInputEvent({type,keyCode:'Escape'});
      await wait(()=>evaluate("!document.querySelector('[aria-label=排障追问]')"),'escape');
      await press('验证结果','.df-actions');
      await until('[aria-label=生成补充要求]');
      assert.equal(await evaluate("document.querySelector('[aria-label=生成补充要求]').value"),'保留此目标');
      await press('继续排查','.df-actions');
      assert.equal(await evaluate("document.querySelector('[aria-label=排障追问]').value"),'保留追问');
      await btn('取消','.df-actions');
      assert.equal(requests.length,n+1);
      console.log('PASS exclusive panels, Esc, retained drafts, zero model calls');
    }
    const reachable = selector => evaluate("(()=>{const b=document.querySelector("+JSON.stringify(selector)+");const r=b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()");
    assert(await reachable('.df-actions > button'), 'actions not covered by composer');
    await press('更多','.df-actions');
    await press('排障计划');
    await btn('生成排障计划');
    await btn('确认生成');
    await btn('保存计划');
    await until('.df-plan code');
    await shot('plan');
    if (policy === 'disabled' || policy === 'plan') {
      assert(!await has('执行所选检查'));
      await press('验证结果','.df-actions');
      await btn('手动填写');
      await field('验证目标','手动检查');
      await field('检查命令','uname -s');
      assert(await has('开始手动验证'));
      assert(!await has('确认并验证'));
      assert.equal((await read()).recent.length,2);
      console.log('PASS no automated execution under',policy);
      return;
    }
    if (shell === 'local') {
      await click('.df-plan fieldset input');
      await wait(()=>has('执行所选检查 · 1'),'deselect');
      await click('.df-plan fieldset input');
      await wait(()=>has('执行所选检查 · 2'),'reselect');
    }
    assert(await reachable('.df-plan > footer .df-primary'), 'batch button is visible');
    assert.equal(requests.length,n+2);
    assert.equal((await read()).recent.length,2);
    planCommands.push('uname -s','uptime');
    await press('执行所选检查 · 2');
    if (process.env.DF_SMOKE_APPROVAL) {
      await wait(() => has('拒绝'), 'plan approval');
      await input(target,'echo partial');
      await input(target,'\x15');
      await btn('允许');
      await wait(() => has('诊断样例回复'+(n+4)), 'approval ended');
      assert.equal((await read()).recent.length,2);
      assert.equal(planCommands.length,1);
      console.log('PASS plan blocks pending tool after manual edit');
      await input(target,'\x03');
      await wait(async () => (await read()).activity==='ready','shell recovered');
      planCommands.length=0;
      return;
    }
    if (policy === 'smart') {
      await wait(async () => (await read()).recent.length >= 4,'smart checks');
      assert(decisions>0);
      console.log('PASS smart approval via loopback decision model',decisions);
      return;
    }
    if (shell === 'zsh') {
      await wait(async () => (await read()).recent.length===3,'first step before hide');
      chat.hide();
      await delay(900);
      chat.show();
      await delay(660);
      assert.equal((await read()).recent.length,3);
      await btn('执行所选检查 · 1');
      console.log('PASS hide and restore do not resume the batch');
    }
    if (shell === 'local') {
      await wait(async () => (await read()).recent.length===3,'first step only');
      await btn('收起','.df-plan');
      await btn('暂停','.df-actions');
      await delay(850);
      assert.equal((await read()).recent.length,3);
      console.log('PASS pause between steps suppresses next command');
      await btn('查看计划 · 剩余 3 步');
      await btn('执行所选检查 · 1');
    }
    await wait(async () => (await read()).recent.length >= 4,'two approved steps');
    await wait(() => evaluate("document.querySelector('.df-plan')?.textContent.includes('已执行 · 退出 0') && !document.querySelector('.df-plan')?.innerText.includes('执行中')"),'plan settled');
    await delay(900);
    await shot('steps');
    const rows = (await read()).recent;
    assert.equal(rows.length,4);
    assert.deepEqual(rows.slice(0,2).map(r=>r.label),['uptime','uname']);
    if (shell !== 'local') assert.equal(sshWrites,writes+4);
    console.log('PASS',shell,'error recognition, approved steps, independent change stopped');
    await btn('收起','.df-plan');
    const beforeVerify = requests.length;
    const beforeWrites = sshWrites;
    toolCommand = "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:"+http.address().port+"/health";
    await press('验证结果','.df-actions');
    await until('.df-generate details');
    assert.equal(requests.length,beforeVerify);
    assert.equal(sshWrites,beforeWrites);
    await press('生成验证方案');
    await wait(() => has('确认并验证'),'AI checks');
    await shot('checks');
    assert.equal(requests.length,beforeVerify+1);
    assert.equal(sshWrites,beforeWrites);
    assert.equal((await read()).recent.length,4);
    for (health of [503,200]) {
      if (health === 200) await btn('重新验证','.df-check-panel');
      workflowCall = true;
      await press('确认并验证 · 1 项');
      await wait(() => evaluate("document.querySelector('.df-check-panel')?.innerText.includes('实际输出 "+health+"')"), 'health '+health);
      await wait(() => evaluate("document.querySelector('.df-check-panel')?.innerText.includes('"+(health === 503?'验证未通过':'所选检查已通过')+"')"), 'judge '+health);
    }
    await press('确认已恢复');
    await wait(() => has('用户确认已恢复'),'confirmation');
    const requestsBeforeShare = requests.length;
    const writesBeforeShare = sshWrites;
    await wait(() => evaluate("Array.from(document.querySelectorAll('.df-progress')).some(d => d.textContent.includes('用户确认已恢复') && d.textContent.includes('引用结果'))"), 'share confirmed result');
    await evaluate("Array.from(document.querySelectorAll('.df-progress')).findLast(d=>d.textContent.includes('用户确认已恢复')).open=true");
    await btn('引用结果');
    await until('.ref-picker');
    await click('.ref-picker [aria-label="取消选择"]');
    assert.equal(requests.length, requestsBeforeShare);
    assert.equal(sshWrites, writesBeforeShare);
    console.log('PASS',shell,'share confirmed verification without sending');
    await click('.df-check-panel button[aria-label="收起验证"]');
    if (!await evaluate("Array.from(document.querySelectorAll('.df-actions > button')).some(b=>b.textContent==='生成报告')")) {
      await press('更多','.df-actions');
    }
    await press('生成报告');
    const content = () => evaluate("document.querySelector('.df-report textarea')?.value");
    await until('.df-report textarea');
    assert.match(await content(),/实际输出 503[\s\S]*用户确认已恢复[\s\S]*实际输出 200/);
    await click('.df-report > details > summary');
    await btn('AI 整理说明');
    await btn('确认生成');
    await wait(async () => (await content()).includes('可能存在临时异常'),'AI report');
    await btn('更改','.df-report');
    await field('报告路径','排障记录/'+shell+'-df84.md');
    const pathToNote = path.join(vaultDir,'排障记录',shell+'-df84.md');
    const draft = await content();
    await btn('关闭','.df-report');
    await press('生成报告');
    await until('.df-report textarea');
    assert.equal(await content(),draft);
    assert(!require('node:fs').existsSync(pathToNote));
    await shot('report');
    if (shell === 'local') {
      const existing = path.join(vaultDir,'existing.md');
      writeFileSync(existing,'original fixture');
      await field('报告路径','existing.md');
      await btn('保存到知识库');
      await wait(() => has('同名笔记已存在'),'name collision');
      assert.equal(readFileSync(existing,'utf8'),'original fixture');
      await field('报告路径','排障记录/'+shell+'-df84.md');
      console.log('PASS conflicting report path leaves the existing file intact');
    }
    await evaluate("(()=>{const b=document.querySelector('.df-report > footer .df-primary');b.click(); b.click()})()");
    await wait(() => has('已保存到知识库'),'save');
    assert.equal(readFileSync(path.join(vaultDir,'排障记录',shell+'-df84.md'),'utf8'),await content());
    assert.equal(require('node:fs').readdirSync(path.dirname(pathToNote)).filter(name=>name.startsWith(shell)).length,1);
    await btn('关闭','.df-report');
    console.log('PASS',shell,'AI checks 503 -> 200, confirmation, Markdown saved');
    const before = requests.length;
    await input(target,'df84_another_unknown\r');
    await wait(async () => (await read()).recent.length===7,'new failure');
    await click(bar+' [aria-label="最近命令与排障选项"]');
    await btn('多选',historyPanel);
    await until(historyPanel+' input');
    await click(historyPanel+' input');
    await btn('预览并排障',historyPanel);
    await until('.tc-reference summary');
    await click('.tc-reference summary');
    await btn('搜索知识库');
    await until('.tc-reference > button');
    await click('.tc-reference > button');
    await until('[aria-label="历史摘录"]');
    await field('历史摘录','历史参考 DF84，先检查服务');
    await shot('reference');
    await btn('加入输入框',bar);
    await sendDraft(before);
    await wait(() => has('继续排查'),'history referenced');
    assert.match(lastPrompt(),/H1.*历史参考 DF84/);
    console.log('PASS',shell,'search, read and explicitly include H1');
    await input(target,'df84_failure\r');
    await wait(async () => (await read()).recent.length===8 && (await read()).activity==='ready','new incident');
    await input(target,'pwd');
    await wait(async () => (await read()).activity==='editing','editing');
    assert(!await evaluate("!!document.querySelector("+JSON.stringify(bar+' .tc-cta')+")"));
    await input(target,'\r');
    await wait(async () => (await read()).recent.length===9 && (await read()).activity==='ready','pwd');
    assert(!(await read()).incident?.id);
    assert.equal(requests.length,before+1);
    console.log('PASS editing and pwd clear the previous incident');
    return;
  }
  await input(target, 'false\r');
  await wait(async () => (await read()).latest?.exitCode === 1, 'failed command');
  const manual = '.terminal-instance.active .tc-mark[data-source="user"][data-status="failed"]:not([hidden])';
  await until(manual);
  // Let the initial split layout and xterm scroll settle before opening the popover.
  // Both resize and outside scroll intentionally dismiss it.
  await delay(500);
  await evaluate("document.querySelector("+JSON.stringify(manual)+").dispatchEvent(new MouseEvent('contextmenu',{clientX:650,clientY:125,bubbles:true,cancelable:true}))");
  await until('.tc-block-menu');
  await shot('menu');
  if (shell === 'local') {
    await btn('解释命令', '.tc-block-menu');
    await wait(() => has('取消排障'), 'command explanation draft');
    assert.match(await evaluate("document.querySelector('.diagnosis-draft + .chat-input-dock textarea').value"), /解释/);
    await btn('取消排障', '.diagnosis-draft');
    await evaluate("document.querySelector("+JSON.stringify(manual)+").dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}))");
    await until('.tc-block-menu');
  }
  await btn('加入排障','.tc-block-menu');
  await until(historyPanel+' input:checked');
  await click(bar+' [aria-label="最近命令与排障选项"]');
  const writes = sshWrites;
  await evaluate("document.querySelector('.terminal-instance.active .xterm textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'i',code:'KeyI',metaKey:true,bubbles:true,cancelable:true}))");
  await field('命令需求','打印 DF_GENERATED');
  await click(bar+' .tc-options label:nth-child(2) input');
  await wait(() => evaluate("document.querySelector('"+bar+" .tc-composer pre')?.textContent.includes('false')"), 'context preview');
  assert.equal(requests.length, n);
  await btn('生成',bar);
  await until(bar+' .tc-code');
  await btn('解释',bar);
  await shot('suggest');
  assert.equal(requests.length,n+1);
  assert.equal(requests[n].tools?.length || 0,0);
  assert.match(JSON.stringify(requests[n].messages), /false/);
  assert.equal(sshWrites,writes);
  await btn('填入终端',bar);
  await wait(async () => (await read()).activity === 'editing', 'insert without submit');
  assert.equal((await read()).recent.length,1);
  if (shell !== 'local') assert.equal(sshWrites,writes+1);
  await input(target,'\r');
  await wait(async () => (await read()).recent.length === 2,'submit by hand');
  assert.equal((await read()).latest.source,'user');
  console.log('PASS', shell, 'menu, isolated generation, one insert, waits for Enter');
  await click(bar+' [aria-label="最近命令与排障选项"]');
  await until(historyPanel+' input:not(:checked)');
  await click(historyPanel+' input:not(:checked)');
  await btn('预览并排障',historyPanel);
  await until(bar+' .tc-preview');
  await shot('preview');
  await btn('加入输入框',bar);
  await sendDraft(n+1);
  await wait(() => has('继续排查'),'joint analysis');
  const prompt = lastPrompt();
  assert(prompt.includes('false') && prompt.indexOf('false') < prompt.indexOf('DF_GENERATED'));
  assert.equal(requests[n+1].tools?.length || 0,0);
  assert.equal(requests.length,n+2);
  await until('.df-progress');
  await click('.df-progress summary');
  await click('.df-progress button');
  await wait(() => evaluate("!!document.querySelector('.terminal-instance.active .tc-mark.selected[data-status=failed]')"), 'evidence E1 navigates to original failure');
  await shot('progress');
  assert.equal(requests.length,n+2);
  await btn('验证结果');
  await btn('手动填写');
  await field('验证目标','健康检查返回 200');
  await field('检查类型','outputEquals');
  toolCommand = "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:"+http.address().port+"/health";
  await field('检查命令',toolCommand);
  await field('期望输出','200');
  await btn('开始手动验证');
  await until('.df-result');
  console.log('PASS',shell,'joint ordered evidence, editable draft and no tools');
  for (health of [503, 200]) {
    if (health === 200) {
      await btn('重新验证','.df-check-panel');
      await btn('开始手动验证');
      await until('.df-result.df-pending');
    }
    workflowCall = true;

    const count = requests.length;
    await delay(100);
    assert.equal(requests.length,count);
    await btn('确认并验证','.df-check-panel');
    await wait(() => requests.length >= count+2,'verification result');
    const expected = health === 503 ? '验证未通过' : '所选检查已通过';
    await wait(() => evaluate("document.querySelector('.df-check-panel')?.innerText.includes("+JSON.stringify(expected)+")"), expected);
    const state = await read();
    assert.equal(state.latest.exitCode,0);
    assert.equal(state.latest.source,'agent');
    await wait(() => evaluate("document.querySelector('.df-check-panel')?.innerText.includes('实际输出 "+health+"')"), 'actual status');
    await shot(String(health));
    console.log('PASS',shell,'HTTP',health,expected);
  }
  await btn('确认已恢复');
  await wait(() => has('用户确认已恢复'),'manual confirmation');
  assert.equal((await read()).recent.length,4);
  assert.equal(await evaluate("document.querySelectorAll('.df-progress').length"), 3);
  await wait(() => evaluate("document.querySelector('.df-check-panel')?.innerText.includes('实际输出 200')"), 'numeric result');
  await btn('重新验证','.df-check-panel');
    await btn('编辑条件');
  await field('验证目标','确认手动检查');
  await field('检查类型','manual');
  await btn('开始手动验证');
  await btn('人工确认通过');
  await wait(() => evaluate("document.querySelector('.df-check-panel')?.innerText.includes('用户人工核对')"),'manual result');
  if (shell !== 'bash') {
    await btn('重新验证','.df-check-panel');
    await btn('编辑条件');
    await field('检查类型','exit');
    await field('检查命令','printf DF_GENERATED');
    await btn('开始手动验证');
    await until('.df-result.df-pending');
    assert(!await evaluate("!!document.querySelector('.df-check-panel button[data-candidate]')"));
    await btn('填入终端','.df-check-panel');
    await wait(async () => (await read()).activity === 'editing','manual check inserted');
    assert.equal((await read()).recent.length, 4);
    await input(target,'\r');
    await until('.df-check-panel button[data-candidate]');
    await click('.df-check-panel button[data-candidate]');
    await until('.df-check-panel .df-passed');
  }
  if (shell !== 'bash') {
    const before = (await read()).recent.length;
    const marker = '.terminal-instance.active .tc-mark[data-source="user"][data-status="success"]:not([hidden])';
    await evaluate("document.querySelector("+JSON.stringify(marker)+").dispatchEvent(new MouseEvent('contextmenu',{clientX:655,clientY:140,bubbles:true,cancelable:true}))");
    await btn('填入终端','.tc-block-menu');
    await btn('确认填入','.tc-block-menu');
    await wait(async () => (await read()).activity === 'editing', 'history filled without Enter');
    assert.equal((await read()).recent.length,before);
    await input(target,'\x03');
  }
  await wait(async () => (await read()).activity === 'ready', 'ready before exit');
  assert.equal(requests.length,n+6);
  console.log('PASS',shell,'manual checks require fresh evidence, no auto-submit');
}

// A real TCP reset (distinct from clean SSH exit) at a controlled loopback proxy.
async function reconnectSmoke(port) {
  const net = require('node:net');
  const {until,btn,press,field} = smokeControls();
  const sockets = [];
  let drop = false, stall = false;
  const proxy = net.createServer(socket => {
    sockets.push(socket);
    if (stall) { socket.on('error',()=>{}); socket.resume(); return; }
    if (drop) { socket.on('error',()=>{}); socket.resetAndDestroy(); return; }
    const upstream = net.connect(port,'127.0.0.1');
    for (const [a,b] of [[socket,upstream],[upstream,socket]]) {
      a.on('error',()=>{});
      a.on('close',()=>b.destroy());
      a.pipe(b);
    }
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  try {
    const host = {id:'reconnect',name:'断线测试',host:'127.0.0.1',port:proxy.address().port,user:'zsh',authMethod:'password',password};
    await require('../electron/sshHostTrust.cjs').createSshHostVerifier(path.join(profile,'ssh-host-fingerprints.json'),async()=>true)(
      {host:host.host,port:host.port,key:utils.parseKey(key).getPublicSSH(),isActive:()=>true});
    const other = await connect({kind:'quick',host});
    const target = await connect({kind:'quick',host});
    const id = (tab=target) => evaluate(`import('/src/shared/terminalSessionRegistry.ts').then(m=>m.getTerminalSessionId('${tab.tabId}'))`);
    const state = (sessionId=target.sessionId) => evaluate("window.electronAPI.invoke('terminal:command:state',"+JSON.stringify({sessionId,tabId:target.tabId,includeRecent:true})+")");
    const live = async before => wait(async () => {
      const value = await id();
      return value && value!==before && (await state(value)).activity==='ready' ? value : null;
    },'reconnected shell');
    const status = async text => wait(()=>evaluate(`document.querySelector('.terminal-instance.active .ssh-status')?.innerText.includes('${text}')`),text);
    const shot = async name => {
      await delay(140);
      if (process.env.DF_BLOCK_SHOTS) writeFileSync(path.join(process.env.DF_BLOCK_SHOTS,'df85-'+name+'.png'),(await chat.capturePage()).toPNG());
    };
    await live('');
    if (process.env.DF_SMOKE_RECONNECT === 'identity') {
      rejectAuth = true;
      sockets.at(-1).resetAndDestroy();
      await status('认证失败');
      assert.equal(sockets.length,3);
      assert(!await id());
      rejectAuth = false;
      await click(bar+' button');
      await live(target.sessionId);
      const trustFile = path.join(profile,'ssh-host-fingerprints.json');
      writeFileSync(trustFile,'{}');
      sockets.at(-1).resetAndDestroy();
      await status('手动连接以核对');
      assert(!await id());
      assert.equal(sockets.length,5);
      assert.equal(sshWrites,0);
      assert.equal(requests.length,0);
      assert.equal(await id(other),other.sessionId);
      console.log('PASS authentication blocked, manual recovery, unknown fingerprint stops without prompting');
      return;
    }
    if (process.env.DF_SMOKE_RECONNECT === 'edges') {
      const inputBox = '.chat-input-dock textarea';
      const type = async value => {
        await evaluate(`(()=>{const el=document.querySelector('${inputBox}'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'${value}'); el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
        await delay(100);
      };
      const enter = async value => {
        await type(value);
        await evaluate(`document.querySelector('${inputBox}').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true}))`);
      };
      toolCommand = "printf 'Password: '; read -s response";
      await enter('DF_RUN_FIRST');
      await wait(async () => (await state()).activity === 'password','password before loss');
      const writes = sshWrites;
      await enter('DF_STALE_PENDING');
      await wait(()=>has('待处理 · 下一步生效'),'queued');
      await type('DF_EDITING');
      stall = true;
      sockets.at(-1).resetAndDestroy();
      await status('重连 1/3');
      await wait(()=>has('取回编辑'),'pending is historical');
      await wait(()=>sockets.length===3,'pending dial');
      const half = sockets.at(-1);
      await click(bar+' button');
      await status('重新连接');
      await wait(()=>half.destroyed,'pending connection destroyed');
      stall = false;
      await click(bar+' button');
      const second = await live(target.sessionId);
      assert.equal(sshWrites,writes);
      assert.equal(requests.length,1);
      assert.equal(await evaluate(`document.querySelector('${inputBox}').value`),'DF_EDITING');
      toolCommand = "printf DF_NEXT";
      await enter('DF_NEW_USER_REQUEST');
      await wait(()=>requests.length>1,'explicit next request');
      await delay(500);
      assert(!JSON.stringify(requests).includes('DF_STALE_PENDING'));
      await btn('取回编辑');
      await wait(()=>evaluate(`document.querySelector('${inputBox}').value.includes('DF_STALE_PENDING')`),'pending manually recovered');
      console.log('PASS password wait, pending inputs, composer, cancelled in-flight dial, explicit next request');
      await input({sessionId:second},'vim -Nu NONE -i NONE -n\r');
      await wait(async () => (await state(second)).activity==='interactive','alternate screen');
      const count = sockets.length;
      sockets.at(-1).resetAndDestroy();
      await live(second);
      assert.equal(sockets.length,count+1);
      assert.equal(await id(other),other.sessionId);
      console.log('PASS alternate screen reset leaves a fresh ready shell');
      return;
    }
    await input(target,"printf 'DF_PREVIOUS_ONLY\\n'; false\r");
    await wait(async () => (await state()).latest?.exitCode===1,'history source');
    const before = sshWrites;
    const initial = sockets.length;
    assert.equal(initial,2);
    assert.equal(sockets.filter(s=>!s.destroyed).length,2);
    sockets.at(-1).resetAndDestroy();
    await status('重连 1/3');
    await shot('waiting');
    assert(!await id());
    const second = await live(target.sessionId);
    assert.equal(await id(other),other.sessionId);
    assert.equal(sockets.length,initial+1);
    assert.equal(requests.length,0);
    assert.equal(sshWrites,before);
    assert.equal((await state(second)).recent.length,0);
    assert(!await evaluate("document.querySelector('.terminal-instance.active .xterm-rows').textContent.includes('DF_PREVIOUS_ONLY')"));
    await click(bar+' [aria-label="最近命令与排障选项"]');
    await click(historyPanel+' [aria-label="历史设置与排障"]');
    await wait(()=>has('上次连接'),'history menu');
    await evaluate(`Array.from(document.querySelector('${historyPanel}').querySelectorAll('button')).find(b=>b.textContent==='上次连接').click()`);
    await wait(()=>evaluate("document.querySelector('.ssh-archive pre')?.textContent.includes('DF_PREVIOUS_ONLY')"),'read-only archive');
    await shot('archive');
    await click('.ssh-archive header button');
    console.log('PASS real network reset, same tab, independent sibling, isolated archive and zero replay');
    target.sessionId = second;
    await input(target,'false\r');
    await wait(async () => (await state()).latest?.exitCode===1,'new evidence');
    await click(bar+' .tc-cta');
    await sendDraft(0);
    await wait(()=>has('继续排查'),'follow-up');
    await press('更多','.df-actions');
    await press('生成报告');
    await field('报告正文','DF_KEEP_REPORT');
    await btn('关闭','.df-report');
    const marker = path.join(shellHome,'side-effect');
    toolCommand = 'printf x >> side-effect; sleep 15';
    await click('.diagnosis-followup button');
    await click('.diagnosis-followup button');
    const approval = !!process.env.DF_SMOKE_APPROVAL;
    if (approval) await wait(()=>has('拒绝'),'pending approval');
    else await wait(()=>require('node:fs').existsSync(marker),'real write');
    const writes = sshWrites;
    const calls = requests.length;
    sockets.at(-1).resetAndDestroy();
    await status('重连');
    await click(bar+' button');
    await status('重新连接');
    await delay(2300);
    assert.equal(sockets.length,initial+1);
    assert(!await has('拒绝'));
    if (!approval) await wait(()=>has('连接中断 · 结果未知'),'disconnect fact');
    await shot(approval?'denied':'unknown');
    await click(bar+' button');
    const third = await live(second);
    await delay(400);
    assert.equal(sshWrites,writes);
    assert.equal(requests.length,calls);
    if (approval) assert(!require('node:fs').existsSync(marker));
    else assert.equal(readFileSync(marker,'utf8'),'x');
    console.log('PASS cancel retry, manual reconnect, no replay after',approval?'approval':'uncertain command');
    await wait(()=>evaluate(`Array.from(document.querySelectorAll('details button')).some(b=>b.textContent==='恢复报告草稿')`),'recovered draft');
    await evaluate(`Array.from(document.querySelectorAll('details button')).find(b=>b.textContent==='恢复报告草稿').click()`);
    await until('.df-report textarea');
    assert.equal(await evaluate("document.querySelector('.df-report textarea').value"),'DF_KEEP_REPORT');
    await btn('更改','.df-report');
    await field('报告路径','排障记录/df85.md');
    await btn('保存到知识库','.df-report');
    await wait(()=>has('已保存到知识库'),'saved');
    assert.equal(readFileSync(path.join(vaultDir,'排障记录/df85.md'),'utf8'),'DF_KEEP_REPORT');
    await btn('关闭','.df-report');
    console.log('PASS unsaved report recovered from historical text, reviewed and saved once');
    await input({sessionId:third},'exit\r');
    await wait(async()=>!await id(),'normal exit');
    await delay(2300);
    assert.equal(sockets.length,initial+2);
    assert.equal(await id(other),other.sessionId);
    console.log('PASS normal exit never reconnects, sibling unaffected');
    if (!approval) {
      const started = Date.now();
      sockets[0].pause(); // model a half-open route until keepalive fails
      await delay(12000);
      await wait(async()=>!await id(other),'keepalive timeout');
      console.log('PASS keepalive detected silent route after',Date.now()-started,'ms');
      drop = true;
      // 2 + 5 + 10 seconds is a minimum. Wait for the last dial to settle
      // before counting sockets, including when the renderer throttles timers.
      await delay(17000);
      // The foreground tab exited above. Check the sibling's retries while it
      // is still hidden, then open that exact tab to verify its visible status.
      await wait(()=>sockets.length >= initial+5,'background retry budget');
      const sibling = JSON.stringify('terminal:'+other.tabId);
      await evaluate(`import('/src/shared/workspaceTabs.ts').then(m=>m.activateWorkspaceTab(${sibling}, {restoreHostSplit:false}))`);
      await status('已尝试 3 次');
      assert.equal(sockets.length,initial+5);
      assert(!await id(other));
      await shot('exhausted');
      console.log('PASS exactly three automatic attempts on persistent network failure');
    }
  } finally {
    proxy.close();
    for (const socket of sockets) socket.destroy();
  }
}

async function verify86(port) {
  const { btn } = smokeControls();
  const target = await connect({kind:'quick',host:{id:'current',name:'Alpha',host:'127.0.0.1',port,user:'bash',authMethod:'password',password}});
  const id = () => evaluate(`import('/src/shared/terminalSessionRegistry.ts').then(m=>m.getTerminalSessionId('${target.tabId}'))`);
  const state = (sessionId=target.sessionId) => evaluate(`window.electronAPI.invoke('terminal:command:state',${JSON.stringify({sessionId,tabId:target.tabId,includeRecent:true})})`);
  const sendChat = async () => {
    await wait(()=>evaluate("!!document.querySelector('.chat-input-dock textarea')"),'input');
    await evaluate(`(()=>{const el=document.querySelector('.chat-input-dock textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'机器信息'); el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await delay(150);
    await click('.chat-input-dock .chat-send-btn');
  };
  const shot = async () => {
    await delay(450);
    if (process.env.DF_BLOCK_SHOTS) writeFileSync(path.join(process.env.DF_BLOCK_SHOTS,'df86-'+scenario86+'.png'),(await chat.capturePage()).toPNG());
  };
  if (scenario86 === 'denied') {
    await wait(async()=>(await state()).activity==='ready','ready');
    calls86.push(['Terminal',{command:'hostname'}],['ssh_exec',{hostId:'alias',command:'hostname'}],
      ['Terminal',{command:'hostname'}],['terminal_context',{mode:'status'}]);
    await sendChat();
    await btn('拒绝');
    await wait(()=>requests.length===5,'rejected command and status query');
    assert.equal(sshWrites,0);
    assert.equal(connections,1);
    assert.equal(businessExecs,0);
    assert.match(lastPrompt(),/ready/);
    console.log('PASS approval denied, no retry or independent connection, status still readable');
    return;
  }
  if (['recovery','timeout'].includes(scenario86)) {
    calls86.push(['Terminal',{command:'pwd'}],['ssh_exec',{hostId:'alias',command:'hostname'}],['Terminal',{command:'pwd'}]);
    await sendChat();
    const timeout = scenario86 === 'timeout';
    await wait(()=>has(timeout?'Shell 探测超时':'未收到 Shell 就绪标记'),'online recovery');
    await wait(()=>requests.length===4,'fallback blocked');
    assert.equal(sshWrites,0);
    assert.equal(businessExecs,0);
    assert.equal(connections,1);
    assert.equal((await state()).startupIssue,timeout?'timeout':'missing');
    await shot();
    await btn('重新连接',bar);
    await btn('取消','[role=dialog]');
    assert.equal(await id(),target.sessionId);
    await btn('重新连接',bar);
    const repeat = () => evaluate(`window.electronAPI.invoke('ssh:kill',${JSON.stringify({...target,intent:'reconnect',epoch:0})})`);
    if (timeout) {
      await input(target,'manual');
      await wait(async()=>!await has('将结束当前 SSH 会话'),'dialog invalidation');
      await assert.rejects(repeat(),/状态已变化/);
      assert.equal(await id(),target.sessionId);
      assert.equal(sshWrites,1);
      console.log('PASS probe timeout stays manual, stale reconnect blocked, no Pi writes');
      return;
    }
    await btn('重新连接','[role=dialog]');
    const second = await wait(async()=>{const value=await id();return value!==target.sessionId && value;},'fresh shell');
    await wait(async()=>(await state(second)).activity==='ready','new prompt');
    await assert.rejects(repeat(),/状态已变化/);
    assert.equal((await state(second)).recent.length,0);
    assert.equal(connections,2);
    assert.equal(sshWrites,0);
    await click(bar+' [aria-label="最近命令与排障选项"]');
    await click(historyPanel+' [aria-label="历史设置与排障"]');
    await btn('上次连接',historyPanel);
    await wait(()=>evaluate("document.querySelector('.ssh-archive pre')?.textContent.includes('DF_PREVIOUS_PROMPT')"),'archive');
    console.log('PASS missing marker, no fallback, cancel and single confirmed restart, old archive');
    return;
  }
  await wait(async()=>(await state()).activity==='ready','ready');
  if (scenario86 === 'route') {
    await input(target,'cd /tmp && export DF_LOCAL=only_in_pty\r');
    await wait(async()=>(await state()).latest?.exitCode===0,'manual preparation');
    const before = sshWrites;
    calls86.push(['ssh_exec',{hostId:'alias',command:'hostname'}],['Terminal',{command:'printf "%s/%s\\n" "$PWD" "$DF_LOCAL"'}],
      ['ssh_exec',{hostId:'beta',command:'hostname'}]);
    await sendChat();
    await wait(()=>has('将通过独立 SSH'),'confirm other target');
    assert.match(JSON.stringify(requests[1].messages),/当前主机命令只能/);
    assert.match(JSON.stringify(requests[2].messages),/tmp\/only_in_pty/);
    assert.equal(sshWrites,before+1);
    assert.equal(otherExecs,0);
    assert(await has('Beta'));
    await wait(()=>evaluate(`Array.from(document.querySelectorAll('.agent-tool-ask-question *')).find(el=>!el.children.length && el.textContent.startsWith('Beta ('))?.offsetWidth > 0`),'Beta option');
    await evaluate(`Array.from(document.querySelectorAll('.agent-tool-ask-question *')).find(el=>!el.children.length && el.textContent.startsWith('Beta (')).click()`);
    await btn('提交回答');
    await wait(()=>requests.length===4,'other host');
    assert.match(lastPrompt(),/DF_OTHER_HOST/);
    assert.equal(otherExecs,1);
    assert.equal(sshWrites,before+1);
    assert.deepEqual([connections,probes,launches,businessExecs],[1,1,1,0]);
    console.log('PASS same endpoint blocked; exact PTY, cwd and environment retained; other host confirmed once');
  } else {
    calls86.push(['Terminal',{command:'printf DF_FIRST; (exit 7)'}],['Terminal',{command:'hostname'}]);
    await sendChat();
    await wait(()=>requests.length===3,'two terminal results');
    await wait(()=>evaluate(`document.querySelectorAll('.agent-terminal-row').length===2 && /s$/.test(document.querySelectorAll('.agent-terminal-result')[1]?.textContent)`),'duration');
    assert.equal(await evaluate("document.querySelector('.agent-terminal-result').textContent"),'退出 7');
    assert.equal(sshWrites,2);
    await shot();
    await click('.agent-terminal-toggle');
    await wait(()=>evaluate("document.querySelector('.agent-tool-body')?.innerText.includes('DF_FIRST')"),'details');
    await click('.agent-terminal-command');
    await wait(()=>has('返回最新'),'locate');
    console.log('PASS exit 7 then success, duration, details and command navigation');
  }
}
