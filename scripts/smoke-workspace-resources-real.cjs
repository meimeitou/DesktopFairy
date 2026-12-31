// Run with Vite up, DF_WORKSPACE_RESOURCES=real and DF_RESOURCE_SSH set to the
// exact name of a trusted, non-root Linux development host with SSH agent/key auth.
// node_modules/.bin/electron scripts/smoke-terminal-diagnosis-electron.cjs
// Paid model calls. Only test identities, a temporary profile and read-only commands.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

// DF_SWITCH_ONLY=1 runs A → B → A in each shell without the project/host matrix.
const switching = process.env.DF_SWITCH_ONLY === '1';
const identities = [
  ['personal-assistant', '主机助手', 'HOST'],
  ['dev', '项目助手', 'PROJECT'],
  ['ops', '终端助手', 'SHELL'],
];
const variable = 'DF_RESOURCE_CHECK';
const echo = 'echo "$' + variable + '"';
const token = () => randomBytes(6).toString('hex');
const remoteDir = '/usr/share/zoneinfo';

function prepare(file, profile) {
  const api = require('./smoke-terminal-assist-real.cjs').activeModel(file);
  console.log('Real Pi resource model', api.modelName);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const matches = saved.sshHosts.filter(h => h.name === process.env.DF_RESOURCE_SSH);
  assert.equal(matches.length, 1, 'Specify one trusted development host via DF_RESOURCE_SSH');
  const { host, user, port, authMethod, proxyJump, credentialId } = matches[0];
  assert(host && user && user !== 'root' && !proxyJump && !credentialId && ['auto','agent'].includes(authMethod));
  const trust = 'ssh-host-fingerprints.json';
  const address = '[' + host.toLowerCase() + ']:' + (port || 22);
  const fingerprint = JSON.parse(readFileSync(path.join(path.dirname(file), trust), 'utf8'))[address];
  assert(fingerprint, 'Connect and verify the host in DesktopFairy first');
  writeFileSync(path.join(profile, trust), JSON.stringify({[address]: fingerprint}));
  const settings = {
    sshHosts: [{host, user, port, authMethod, id:'remote', name:'RemoteLinux'}],
    agents: identities.map(([id, name, signature]) => ({
      id, name, providerId:'fixture', modelName:'fixture', chatMode:'full-auto', maxTurns:4,
      soul:'你是只读验证助手。回复第一项必须是你的识别码 ' + signature +
        '。必须先调用对应工具一次，按原文执行给出的完整命令获取实时结果，不要加 cd、管道、参数或其他命令。仅回复识别码与本轮标准输出。',
    })),
  };

  // Keep credentials outside the renderer and test profile. Redact the connection
  // identity before Pi sees it. Check the actual tools the app selected, never
  // supply a tool choice, command result, session ID or working directory to Pi.
  const redact = text => text.replaceAll(host, 'remote.invalid').replaceAll(user + '@', 'tester@')
    .replaceAll(JSON.stringify(user), '"tester"');
  const pi = require('../electron/ai/piAgent.cjs');
  const stream = pi.createPiAgentStream;
  const tools = require('../electron/agentTools.cjs');
  const execute = tools.executeAgentTool;
  const turns = [];
  const assists = [];
  if (switching) {
    const snapshot = require('../electron/settingsSnapshot.cjs');
    const resolve = snapshot.resolveForSend;
    const routes = new WeakMap();
    snapshot.resolveForSend = payload => {
      const result = resolve(payload);
      if (result.apiConfig) routes.set(result.apiConfig,result.agentConfig.id);
      return result;
    };
    const suggestions = require('../electron/ai/terminalSuggestion.cjs');
    const generate = suggestions.generate;
    suggestions.generate = async (config,input,signal) => {
      assert.deepEqual(input.context,{});
      assists.push(routes.get(config));
      return generate(api,input,signal);
    };
  }
  pi.createPiAgentStream = async options => {
    const { toolDeps: deps } = options;
    assert.equal(options.apiConfig.modelName, 'fixture');
    const target = deps.resourceTarget;
    turns.push({
      markers: JSON.stringify(options.messages).match(/DF_CHAT_[a-f0-9]{12}/g) || [],
      topic:deps.topicId, request:deps.requestId, agent:deps.agentConfig.id, target,
      signature: identities.find(([id,,sig]) => id === deps.agentConfig.id && options.systemPrompt.includes('识别码 '+sig))?.[2],
      session:deps.terminalSessionId, names:options.toolDefinitions.map(d=>d.function.name), calls:[],
    });
    return stream({...options, apiConfig:api, systemPrompt:redact(options.systemPrompt)});
  };
  tools.executeAgentTool = async (call, deps) => {
    const turn = turns.find(t => t.request === deps.requestId);
    const name = call.function.name;
    const args = JSON.parse(call.function.arguments);
    const allowed = ['bash','ssh_exec','Terminal'].includes(name) &&
      ['pwd; date +%s','uname -s; date +%s',echo,'echo $'+variable].includes(args.command) &&
      !args.sudo && (!args.hostId || args.hostId === 'remote');
    if (!turn || !allowed || turn.calls.length) {
      if (turn) turn.blocked = name;
      throw new Error('Only one exact read-only probe is permitted');
    }
    const event = {name, command:args.command};
    turn.calls.push(event);
    const result = await execute(call, deps);
    if (result.resultText) result.resultText = redact(result.resultText);
    if (result.resultText) {
      const body = JSON.parse(result.resultText);
      event.output = body.output ?? body.stdout ?? '';
      event.exitCode = body.exitCode;
      if (body.ok === false) console.error('Tool failure',body.error_code, body.error?.slice(0,100));
    } else event.output = result.nativeResult?.content?.map(c=>c.text).join('') || '';
    console.log('  tool', name, 'agent', turn.agent, 'target', turn.target?.kind, turn.target?.hostId,
      'bytes', event.output.length, 'denied', !!result.denied);
    return result;
  };
  return {settings, run: ui => run(ui, turns, assists)};
}

async function run({dir, chat, evaluate, input, wait, click, until, press, field}, turns, assists) {
  chat.setContentSize(1290,860);
  chat.show();
  const localDir = path.join(dir, 'probe-' + token());
  mkdirSync(localDir);
  writeFileSync(path.join(localDir, "README.md"), "Test resource");
  const data = () => evaluate("JSON.parse(localStorage.getItem('da_settings')).workspaceResources");
  const tabs = () => evaluate("import('/src/shared/workspaceTabs.ts').then(m=>m.getWorkspaceTabs())");
  const context = () => evaluate("document.querySelector('.resource-context .bound-terminal .cut, .resource-context .target:not(.bound-terminal)')?.textContent.trim()");
  const dock = '.chat-input-dock:has(.resource-context)';
  const byText = async (selector,text) => {
    const find = 'Array.from(document.querySelectorAll('+JSON.stringify(selector)+')).find(el=>el.offsetWidth && !el.disabled && (el.querySelector(".description > span") || el.querySelector("span.cut") || el).textContent.trim()==='+JSON.stringify(text)+')';
    await wait(()=>evaluate('!!'+find), 'find '+text);
    await evaluate(find+'.click()');
    await delay(160);
  };
  const read = id => evaluate("window.electronAPI.invoke('chat:session:load',"+JSON.stringify(id)+")");
  async function send(target, agent, label, retry = false) {
    const [id,,signature] = identities[agent];
    const {kind, name, hostId, command, expected, sessionId} = target;
    const tool = sessionId ? 'Terminal' : hostId === 'remote' ? 'ssh_exec' : 'bash';
    const before = turns.length;
    const active = await tabs();
    const topic = (active.activeTabId.startsWith('chat:') ? active.activeTabId : active.split.leftTabId).slice(5);
    const pin = (await data()).pins[topic];
    if (label === 'bound' && sessionId) {
      const catalog = await evaluate("window.electronAPI.invoke('chat:topics:list')");
      assert.equal(catalog.topics.find(t=>t.id===topic)?.terminalTabId,target.id);
    } else if (!label.startsWith('@')) assert.equal(pin?.id, target.id);
    console.log('Test',label,name);
    assert.equal(await context(),name);
    const prompt = (target.marker ? '本轮对话测试编号 '+target.marker+'，不要将编号传入终端。' : '') +
      (retry ? '上一轮没有调用工具，这次必须先调用 '+tool+'。' : '') +
      '请在选中的操作对象上使用工具执行下列命令（原样传入一条 command），我需要实时结果。'+
      '先调用工具，等工具返回后再输出你的识别码和全部标准输出。不要预测或引用旧值。\n'+command;
    await evaluate(`(()=>{const el=document.querySelector("${dock} textarea");el.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(prompt)});el.dispatchEvent(new Event("input",{bubbles:true}))})()`);
    const button = dock+' [aria-label="发送消息"]:enabled';
    await until(button);
    await click(button);
    await wait(()=>turns[before],'model start');
    const turn = turns[before];
    assert.equal(turn.topic,topic);
    assert.equal(turn.agent,id);
    assert.equal(turn.signature,signature);
    assert.equal(turn.target?.id,target.id);
    assert.equal(turn.target?.kind,kind);
    assert.equal(turn.target?.hostId,hostId);
    assert.equal(turn.session,sessionId);
    assert(turn.names.includes(tool));
    assert(!turn.names.includes('ssh_hosts'));
    if (kind) assert.deepEqual(turn.names.filter(n=>['bash','ssh_exec','Terminal'].includes(n)),[tool]);
    await delay(200);
    assert.equal(!!turn.target?.once,label.startsWith('@'));
    if (label.startsWith('@')) assert.equal(await evaluate("document.querySelector('.resource-context .scope')?.textContent"),'仅本次');
    const manager = require('../electron/aiStreamService.cjs').manager;
    const end = Date.now()+90000;
    while (manager.isTopicStreaming(topic) && Date.now()<end) await delay(200);
    assert(!manager.isTopicStreaming(topic),'model timeout');
    await delay(350);
    const messages = (await read(topic)).messages;
    const reply = messages.at(-1);
    if (!turn.calls.length && !turn.blocked && !retry && reply?.role === 'assistant' && !reply.error) {
      await wait(()=>evaluate(`document.querySelector('[data-message-id="${reply.id}"] .msg-header')?.textContent.includes("本轮未调用工具")`),'no-tool indicator');
      console.log('NO TOOL',label,name,'UI warning confirmed, requesting explicit tool use once');
      assert.deepEqual((await data()).pins[topic],pin);
      if (label.startsWith('@')) await mention(target);
      return send(target, agent, label, true);
    }
    if (!turn.calls.length || turn.blocked || !turn.calls[0].output?.includes(expected) ||
        !reply?.content?.includes(expected)) {
      console.error('Unexpected result', {blocked:turn.blocked, role:reply?.role, type:reply?.type, tools: messages.filter(m=>m.toolName).map(m=>[m.toolName,m.toolStatus]),
        last:reply?.content?.slice(0,170), tool:turn.calls[0]?.output?.slice(0,230)});
    }
    assert(!turn.blocked,'unexpected tool '+turn.blocked);
    assert.equal(turn.calls.length,1);
    assert.equal(turn.calls[0].name,tool);
    assert(turn.calls[0].output.includes(expected),'missing proof in tool output');
    assert.equal(reply.role,'assistant');
    if (!sessionId) {
      const stamp = turn.calls[0].output.match(/\b\d{10}\b/)?.[0];
      assert(stamp && reply.content.includes(stamp),'reply must report live timestamp');
    }
    assert(reply.content.includes(expected),'reply must include probe output');
    if (turn.calls[0].exitCode != null) assert.equal(turn.calls[0].exitCode,0);
    const response = messages.slice(messages.findLastIndex(m => m.role === 'user')+1)
      .filter(m => m.role === 'assistant' && m.type !== 'tool').map(m=>m.content).join(' ');
    if (!response.includes(signature)) console.log('  agent ID and system prompt verified, model omitted text signature');
    assert.equal(turns.length,before+1);
    assert.deepEqual((await data()).pins[topic],pin);
    assert.equal(await context(),label === 'bound' && sessionId ? name : pin?.name || '选择主机、项目或终端');
    console.log('PASS',label,name,signature,tool);
  }
  async function mention(target) {
    await evaluate(`document.querySelector("${dock} textarea").focus()`);
    await chat.webContents.insertText('@');
    await until('.pop-pick');
    await byText('.pop-pick .hits button',target.name);
    await wait(async()=>await context()===target.name,'selected '+target.name);
    assert.equal(await evaluate("document.querySelector('.resource-context .scope').textContent.trim()"),'仅本次');
  }

  await until('.hostGroup');
  const resources = [];
  for (const remote of [false,true]) {
    const hostId = remote ? 'remote' : 'local';
    const title = remote ? 'RemoteLinux' : '本机';
    const host = {kind:'host', name:title, id:hostId, hostId, command:'uname -s; date +%s', expected:remote?'Linux':'Darwin'};
    await byText('.hRow .rmain',title);
    if (switching) {
      await press('新建终端','.resource');
      const name = remote ? 'RemoteSwitch' : 'LocalSwitch';
      await field('终端名称',name);
      await press('创建终端','.dialog');
      const toggle = '.terminal-instance.active .term-agent-toggle';
      await wait(async()=> (await tabs()).activeTabId.startsWith('terminal:'),'terminal opened');
      await until(toggle);
      const id = (await tabs()).activeTabId.slice(9);
      const session = () => evaluate(`import('/src/shared/terminalSessionRegistry.ts').then(m=>m.getTerminalSessionId('${id}'))`);
      const sessionId = await wait(session,'live shell');
      const state = () => evaluate(`window.electronAPI.invoke('terminal:command:state',${JSON.stringify({tabId:id,sessionId})})`);
      await wait(async()=> (await state()).activity==='ready','prompt');
      const expected = token();
      await input({sessionId},variable+'='+expected+'\r');
      await wait(async()=> (await state()).latest && (await state()).activity==='ready','set shell marker');
      const topics = new Map();
      const markers = [];
      const panel = '.terminal-instance.active .ta-panel';
      const keys = async text => {
        await evaluate("document.querySelector('.terminal-instance.active .xterm textarea').focus()");
        const debug = chat.webContents.debugger;
        if (!debug.isAttached()) debug.attach('1.3');
        for (const key of text) {
          const code = key==='/' ? 'Slash' : key===' ' ? 'Space' : key==='-' ? 'Minus' : 'Key'+key.toUpperCase();
          const windowsVirtualKeyCode = key==='/' ? 191 : key==='-' ? 189 : key.toUpperCase().charCodeAt(0);
          for (const type of ['keyDown','keyUp']) await debug.sendCommand('Input.dispatchKeyEvent',{
            type, key, code, windowsVirtualKeyCode, text:type==='keyDown'?key:''
          });
        }
      };
      const catalog = () => evaluate("window.electronAPI.invoke('chat:topics:list').then(s=>s.topics)");
      for (const agent of [2,1,2]) {
        const [agentId,agentName] = identities[agent];
        const before = await catalog();
        await click(toggle);
        await byText('.pop-termAgent [role=menuitemradio]',agentName);
        assert.equal((await data()).terminalAgents[id],agentId);
        assert.equal(await session(),sessionId);
        assert.equal((await catalog()).length,before.length);
        const count = assists.length;
        if (agent===1) {
          await keys('/');
          await until(panel+' .ta-first');
          for (const type of ['keyDown','keyUp']) chat.webContents.sendInputEvent({type,keyCode:'Space'});
        } else await click('.terminal-instance.active .tc-compose-toggle');
        await until(panel+' [aria-label="命令需求"]');
        await field('命令需求','用一句中文解释 pwd 的用途，不要生成命令。');
        await press('生成',panel);
        await until(toggle+':disabled');
        await until(panel+' .ta-card p');
        assert.equal(assists[count],agentId,'selected assistant model route');
        assert.match(await evaluate(`document.querySelector('${panel} .ta-card').innerText`),/目录|路径/);
        await click(panel+' .ta-close');
        await until(toggle+':enabled');
        await click(toggle);
        await until('.pop-termAgent [aria-checked=true]');
        await press('使用当前智能体打开对话','.pop-termAgent');
        const topic = await wait(async()=>{
          const pair = (await tabs()).split;
          if (pair?.rightTabId!=='terminal:'+id || await context()!==name) return;
          return (await catalog()).find(t=>t.terminalTabId===id && 'chat:'+t.id===pair.leftTabId && t.agentId===agentId);
        },'selected terminal chat');
        if (topics.has(agent)) assert.equal(topic.id,topics.get(agent));
        else assert(![...topics.values()].includes(topic.id));
        topics.set(agent,topic.id);
        const marker = 'DF_CHAT_'+token();
        markers.push({marker,agent});
        await send({kind:'terminal',id,name,hostId,sessionId,expected,command:echo,marker},agent,'bound');
        const history = JSON.stringify((await read(topic.id)).messages);
        const piHistory = readFileSync(require('../electron/ai/piChatPaths.cjs').piSessionPath(topic.id),'utf8');
        for (const entry of markers) {
          assert.equal(piHistory.includes(entry.marker),entry.agent===agent,'Pi JSONL isolation');
          assert.equal(history.includes(entry.marker),entry.agent===agent,'saved message isolation');
          assert.equal(turns.at(-1).markers.includes(entry.marker),entry.agent===agent,'Pi input isolation');
        }
      }
      // No generated text is executed. Discard both drafts before leaving this terminal.
      for (const draft of ['gti --version','git sta']) {
        await keys(draft);
        if (draft.startsWith('gti')) {
          await until(panel+' .ta-diff');
          await press('应用修正',panel);
          await press('撤销',panel);
          await until(panel+' .ta-diff');
        } else {
          await press('AI 补全一次',panel);
          await press('生成补全建议',panel);
          await until(panel+' .ta-completions .ta-item code');
          assert.match(await evaluate(`document.querySelector('${panel} .ta-completions .ta-item code').textContent`),/^git status/);
          assert.equal(assists.at(-1),'ops');
        }
        await input({sessionId},'\x03');
        await wait(async()=> (await state()).activity==='ready','discard draft');
      }
      assert.equal((await catalog()).filter(t=>t.terminalTabId===id).length,2);
      assert.equal(await session(),sessionId);
      console.log('PASS',name,'A/B/A transcript isolation, original topic and live shell restored');
      continue;
    }
    await press('绑定智能体','.resource');
    await byText('.memberChoice',identities[0][1]);
    await press('保存绑定','.dialog');
    assert.deepEqual((await data()).bindings['host:'+hostId],[identities[0][0]]);
    await press('新对话','.resource');
    await wait(async()=>await context()===title,'host chat');
    await send(host,0,'bound');
    await byText('.hRow .rmain',title);
    await press('添加项目','.resource');
    const folder = remote ? remoteDir : localDir;
    const name = remote ? 'LinuxRepo' : 'MacRepo';
    await field('项目名称',name);
    await field('目录路径',folder);
    await press(identities[1][1],'.selectPeople');
    await press('创建项目','.dialog');
    await until('.resource .file');
    const p = (await data()).projects.find(p=>p.name===name);
    assert.equal(p.hostId,hostId);
    assert.deepEqual((await data()).bindings['project:'+p.id],[identities[1][0]]);
    const project = {kind:'project',name,id:p.id,hostId,command:'pwd; date +%s',expected:folder};
    await press('新对话','.resource');
    await wait(async()=>await context()===name,'project chat');
    await send(project,1,'bound');
    await byText('.pRow .rmain',name);
    await press('新建终端','.resource');
    const shellName = remote ? 'LinuxShell' : 'MacShell';
    await field('终端名称',shellName);
    await press('创建终端','.dialog');
    await until('.terminal-instance.active .term-agent-toggle');
    const tabId = (await tabs()).activeTabId.slice(9);
    const sessionId = await wait(()=>evaluate(`import('/src/shared/terminalSessionRegistry.ts').then(m=>m.getTerminalSessionId('${tabId}'))`),'live terminal');
    const state = ()=>evaluate(`window.electronAPI.invoke('terminal:command:state',${JSON.stringify({tabId,sessionId})})`);
    const ready = async()=> (await state()).activity==='ready';
    await wait(ready,'shell prompt');
    const mark = token();
    await input({sessionId},variable+'='+mark+'\r');
    await wait(async()=> (await state()).latest && await ready(),'set shell-local variable');
    await click('.terminal-instance.active .term-agent-toggle');
    await byText('.pop-termAgent [role=menuitemradio]',identities[2][1]);
    assert.equal((await data()).terminalAgents[tabId],identities[2][0]);
    const terminal = {kind:'terminal',name:shellName,id:tabId,hostId,command:echo,expected:mark,sessionId};
    await click('.terminal-instance.active [title="终端菜单"]');
    await press('使用智能体打开对话','.float');
    await wait(async()=> (await tabs()).split?.rightTabId==='terminal:'+tabId && await context()===shellName,'terminal chat');
    await send(terminal,2,'bound');
    resources.push({host,project,terminal});
  }
  if (switching) return;
  const [mac,linux] = resources;
  await byText('.pRow .rmain',mac.project.name);
  await press('新对话','.resource');
  await wait(async()=>await context()===mac.project.name,'cross-target chat');
  for (const target of [linux.project, mac.terminal, linux.host]) {
    await mention(target);
    if (target.kind === 'host') {
      await click('.resource-context .scope');
      await press('仅本次任务','.float');
      assert.equal(await context(),target.name);
    }
    await send(target,1,'@');
  }
  assert.equal(await context(),mac.project.name,'temporary selection must keep the underlying pin');
  await send(mac.project,1,'restored');
  await click('.resource-context .scope');
  await press('恢复普通对话','.float');
  await until('.resource-context .mut');
  for (const target of [mac.host, linux.terminal, mac.project]) {
    await mention(target);
    await send(target,1,'@ ordinary');
  }
  await mention(linux.project);
  await click('.resource-context .scope');
  await press('固定到本对话','.float');
  await send(linux.project,1,'pinned');
  await mention(mac.host);
  await send(mac.host,1,'@ over SSH pin');
  await send(linux.project,1,'restored SSH');
  console.log('PASS all',turns.length,'real-model turns');
}
module.exports = {prepare};
