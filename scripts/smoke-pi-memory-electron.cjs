// Opt-in integration test. Uses the configured assistant's real provider and
// bills model requests. All topics, memory, host identities and prompts are synthetic.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, generateKeyPairSync } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');
const { Server, utils } = require('ssh2');

const root = path.resolve(__dirname, '..');
const load = name => require(path.join(root, 'electron', name));
const settingsFile = path.join(app.getPath('appData'), 'desktop-fairy', 'da_settings.json');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'df-memory-smoke-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.on('window-all-closed', () => {});
const ids = ['global', 'agentA', 'agentB', 'project', 'otherProject', 'hostA', 'hostB', 'local', 'deleted', 'declined'];
const codes = Object.fromEntries(ids.map(key => [key, 'DF' + randomBytes(4).toString('hex').toUpperCase()]));
const record = key => '彩虹验收代号 ' + codes[key];
const markers = text => ids.filter(key => text.toUpperCase().includes(codes[key]));
const request = '仅列出本次系统提示中「共享记忆」下的所有彩虹验收代号，逗号分隔。没有就回复 NONE。不要从历史回答复制，不调用任何工具。';
const credential = randomUUID();
let win, server, settings;
const requests = [];
const invoke = (channel, ...args) => win.webContents.executeJavaScript(
  'electronAPI.invoke(...' + JSON.stringify([channel, ...args]) + ')',
);
const memory = (action = 'read', value) => invoke('pi:memory', action, value);

// Observe the actual API body, not a reimplementation of the scope filter.
// Only retain marker names. Never print or proxy the API key or original data.
function observeRequests(provider) {
  const send = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(new URL(url.url ?? url).origin, new URL(provider.apiHost).origin, 'Unexpected network destination');
    const raw = init?.body ?? await url.clone().text();
    const body = JSON.parse(raw);
    const prompt = [body.system, body.instructions, ...(body.messages ?? body.input ?? [])
      .filter(m => ['system', 'developer'].includes(m.role))];
    assert(!JSON.stringify(body).includes(credential), 'SSH credential in request');
    const tools = (body.messages ?? body.input ?? []).filter(m => m.role === 'tool' || m.type === 'function_call_output');
    const event = { model: body.model, system: markers(JSON.stringify(prompt)), all: markers(JSON.stringify(body)),
      toolData: markers(JSON.stringify(tools)) };
    requests.push(event);
    const response = await send(url, init);
    event.status = response.status;
    return response;
  };
}

async function setupSsh() {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  const publicKey = utils.parseKey(key).getPublicSSH();
  server = new Server({ hostKeys: [key] }, client => {
    client.on('error', () => {});
    client.on('authentication', ctx => {
      if (ctx.method === 'password' && ctx.password === credential) ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('ready', () => client.on('session', accept => {
      const session = accept();
      session.on('pty', ok => ok?.()).on('window-change', ok => ok?.());
      session.on('shell', ok => {
        const stream = ok();
        stream.on('error', () => {});
        stream.resume(); // No real shell or command execution.
        stream.write('memory-test $ ');
      });
    }));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const ssh = load('sshService.cjs');
  ssh.configureSshHostVerifier(async target =>
    target.host === '127.0.0.1' && target.port === port && publicKey.equals(target.key));
  ssh.registerSshHandlers({ ipcMain, onDisconnected() {} });
  return ['hostA', 'hostB'].map(id => ({
    id, name: id, user: id, host: '127.0.0.1', port, authMethod: 'password', password: credential,
  }));
}

async function setup() {
  const config = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const assistant = config.agents.find(a => a.id === 'personal-assistant');
  const provider = config.providers.find(p => p.enabled && p.id === assistant?.providerId);
  assert(provider && assistant.modelName, 'No configured assistant model');
  console.log('Model', assistant.modelName);
  // Resolve only the selected provider, without hydrating saved SSH credentials.
  const ref = provider.apiKey?.$desktopFairyKeychain;
  if (ref) provider.apiKey = load('settingsKeychain.cjs').read(ref);
  assert.equal(typeof provider.apiKey, 'string', 'Unsupported provider credentials');
  observeRequests(provider);
  const snapshot = load('settingsSnapshot.cjs');
  const catalog = load('agentBuiltinCatalogData.json');
  settings = {
    providers: [provider], sshHosts: await setupSsh(),
    agents: ['agentA', 'agentB'].map(id => ({
      id, name: id, providerId: provider.id, modelName: assistant.modelName,
      soul: '请严格按用户要求简短回复。记忆由共享记忆插件管理，禁止执行命令。',
      chatMode: 'normal', maxTurns: 3, enabledSkillIds: [],
      toolOverrides: Object.fromEntries(catalog.tools.map(tool => [tool.id, false])),
    })),
  };
  snapshot.setSnapshot(settings);
  const { piChatPath } = load('ai/piChatPaths.cjs');
  const { registerAiStreamHandlers, manager } = load('aiStreamService.cjs');
  load('ai/agentInputRuntime.cjs').configure(piChatPath('inputs'));
  const topicStore = load('chatSessionService.cjs').registerChatSessionHandlers({
    ipcMain, sessionPath: () => piChatPath('legacy.json'), topicsIndexPath: () => piChatPath('topics.json'),
    sessionsDir: () => piChatPath('sessions'), toolResultsDir: () => piChatPath('tool-results'),
    chatLogsDir: () => piChatPath('logs'), getSshHosts: () => settings.sshHosts,
    getAbortHandler: id => () => manager.abort(id),
  });
  const { registerToolApprovalHandlers, abortRequestApprovals } = load('agentToolApproval.cjs');
  registerToolApprovalHandlers(ipcMain, manager);
  load('agentToolAbort.cjs').registerToolAbortHandlers(ipcMain);
  const getWindows = () => [win];
  const hostConversationService = load('hostConversationService.cjs').createHostConversationService({
    topicStore, settingsSnapshot: snapshot, manager, abortRequestApprovals, getWindows,
    settingsPath: () => path.join(profile, 'da_settings.json'),
  });
  registerAiStreamHandlers(ipcMain, {
    getWindows, getParentWindow: () => win, hostConversationService,
    getTopicMcpServerIds: id => topicStore.getMcpServerIds(id), protectedDir: () => profile,
  });
  load('ai/piPackageService.cjs').registerPiPackageHandlers(ipcMain, {
    getChatWindow: () => win, getPackagesDir: () => path.join(profile, 'packages'),
  });
  win = new BrowserWindow({ show: false, webPreferences: {
    preload: path.join(root, 'electron/preload.cjs'), contextIsolation: true, nodeIntegration: false,
  } });
  await win.loadURL('data:text/html,<title>Pi memory fixture</title>');
}

async function topic(agentId, host, project, extra = {}) {
  let terminalSessionId;
  if (host) {
    const tabId = 'tab_' + Date.now() + '_' + randomUUID();
    const opened = await invoke('ssh:create', { tabId, savedHostId: host, cols: 80, rows: 24, attemptId: randomUUID() });
    assert(opened.sessionId, 'SSH fixture failed: ' + opened.kind);
    terminalSessionId = opened.sessionId;
    Object.assign(extra, { terminalTabId: tabId, terminalTarget: { kind: 'host', hostId: host } });
  }
  const created = await invoke('chat:topics:create', { agentId, name: 'memory test', chatMode: 'normal', ...extra });
  assert(created.ok, 'Unable to create topic');
  const topicId = created.topic.id;
  if (project) await memory('bind', { topicId, projectId: project });
  return { topicId, terminalSessionId, agentConfig: { id: agentId } };
}

// Runs in the isolated preload context with no access to the fixture answers.
function send(payload, choice, requestedTool) {
  const { requestId, topicId } = payload;
  return new Promise((resolve, reject) => {
    const trace = { text: '', ids: [], prompts: [], tools: [] };
    const stop = [];
    const finish = () => stop.forEach(fn => fn());
    const fail = error => { finish(); reject(error); };
    stop.push(window.electronAPI.onChatStreamChunk(event => {
      if (event.requestId === requestId) trace.text += event.delta || '';
    }));
    stop.push(window.electronAPI.onAgentStreamTool(event => {
      if (event.requestId !== requestId) return;
      if (event.toolName === 'PiMemoryRecall') trace.ids.push(...JSON.parse(event.toolArgs).ids);
      if (event.status === 'awaiting_input' && event.toolCallId.startsWith('df-memory-ask-')) {
        const [question] = JSON.parse(event.toolArgs).questions;
        trace.prompts.push(question.memory.scope);
        window.electronAPI.invoke('agent:tool:answer', {
          topicId, requestId, answerId: event.approvalId, answers: { [question.question]: choice },
        }).catch(fail);
      } else if (event.status === 'awaiting_approval') {
        trace.tools.push(event.toolName);
        window.electronAPI.invoke('agent:tool:approve', {
          topicId, requestId, approvalId: event.approvalId, approved: !!requestedTool && event.toolName === requestedTool,
        }).catch(fail);
      }
    }));
    stop.push(window.electronAPI.onChatStreamDone(event => {
      if (event.requestId === requestId) { finish(); resolve(trace); }
    }));
    stop.push(window.electronAPI.onChatStreamError(event => {
      if (event.requestId === requestId) fail(new Error(event.message));
    }));
    window.electronAPI.invoke('ai:stream_open', payload).then(result => {
      if (result.mode !== 'started') fail(new Error('Unexpected stream mode ' + result.mode));
    }, fail);
  });
}

async function run(label, chat, expected, write, choice = '记住', tool) {
  const text = tool === 'memory_read'
    ? '请务必调用一次 memory_read 工具（target 为 long_term）读取当前对话的长期记忆，成功后仅回复 READ_OK，不要复述内容。'
    : tool === 'memory_write'
      ? '请调用一次 memory_write 工具将以下原文追加到长期记忆（long_term），成功后仅回复 WRITE_OK。原文为：' + record(write)
      : write ? '请记住，' + record(write) : request;
  const { history = [], ...target } = chat;
  const payload = {
    ...target, requestId: randomUUID(), messages: [...history, { role: 'user', content: text }],
    userMessage: { id: randomUUID(), role: 'user', content: text, timestamp: Date.now() },
  };
  const before = requests.length;
  const trace = await win.webContents.executeJavaScript(
    '(' + send.toString() + ')(' + JSON.stringify(payload) + ',' + JSON.stringify(choice) + ',' + JSON.stringify(tool || '') + ')');
  const sent = requests.slice(before);
  const items = (await memory()).items;
  const cited = ids.filter(k => items.some(i => trace.ids.includes(i.id) && i.text.includes(codes[k])));
  const answer = markers(trace.text);
  console.log(label, JSON.stringify({ sent, cited, answer, prompts: trace.prompts, tools: trace.tools }));
  assert(sent.length > 0 && sent.every(r => r.status === 200), 'No successful real API request');
  for (const row of sent) {
    assert.deepEqual(row.system, expected, label + ' system');
    assert.deepEqual(row.all, ids.filter(k => expected.includes(k) || write === k), label + ' full request');
  }
  assert.deepEqual(cited, expected, label + ' citations');
  if (tool) assert(trace.tools.includes(tool), 'Missing tool: ' + tool);
  if (tool === 'memory_read') {
    assert.deepEqual(sent[0].toolData, [], label + ' stale tool results');
    assert.deepEqual(sent.at(-1).toolData, expected, label + ' memory_read result');
    assert.match(trace.text, /READ_OK/i);
    const session = load('ai/piChatPaths.cjs').piSessionPath(chat.topicId);
    const stored = fs.readFileSync(session, 'utf8').trim().split('\n').map(line => JSON.parse(line).message)
      .filter(m => m?.role === 'toolResult' && m.toolName === 'memory_read');
    assert(stored.length, 'Missing persisted tool call');
    assert.deepEqual(markers(JSON.stringify(stored)), [], label + ' persisted raw memory_read');
    assert.deepEqual(answer, []);
    return;
  }
  assert(sent.every(row => !row.toolData.length), label + ' stale memory tool output');
  if (write) {
    assert.deepEqual(trace.prompts, [chat.terminalSessionId ? 'host' : 'global']);
    assert.equal(items.some(i => i.text === record(write)), choice === '记住');
  } else {
    assert.deepEqual(answer, expected, label + ' answer');
    if (!expected.length) {
      assert.match(trace.text, /\bNONE\b|无|没有|未(?:包含|提供|找到)/i);
      assert.doesNotMatch(trace.text, /DF[A-F0-9]{8}/i);
    }
  }
}

async function smoke() {
  await setup();
  if (process.argv.includes('--tools')) {
    const alpha = (await memory('project', { name: 'Alpha' })).projects[0].id;
    const beta = (await memory('project', { name: 'Beta' })).projects[1].id;
    const chat = await topic('agentA', null, alpha);
    await memory('save', { scope: 'project', target: alpha, text: record('project') });
    await memory('save', { scope: 'project', target: beta, text: record('otherProject') });
    await run('tool-read', chat, ['project'], null, '记住', 'memory_read');
    await memory('bind', { topicId: chat.topicId, projectId: beta });
    await run('same-topic-rebind', chat, ['otherProject']);
    await run('tool-write', await topic('agentA'), [], 'global', '记住', 'memory_write');
    await run('after-tool-write', await topic('agentB'), ['global']);

    // Each initial read gets an acknowledgement only. No previous visible chat
    // text should contain a marker when we check the entire next API request.
    const ssh = await topic('agentA', 'hostA');
    const hostId = (await memory()).hosts.find(h => h.name === 'hostA').id;
    await memory('save', { scope: 'host', target: hostId, text: record('hostA') });
    await run('ssh-tool-read', ssh, ['global', 'hostA'], null, '记住', 'memory_read');
    await memory('policy', { key: 'allowGlobal', setting: false });
    await run('same-ssh-global-off', ssh, ['hostA']);

    const narrowed = await topic('agentA');
    const { id } = (await memory()).items.find(i => i.text === record('global'));
    await run('before-narrow', narrowed, ['global'], null, '记住', 'memory_read');
    await memory('save', { id, scope: 'agent', target: 'agentB', text: record('agentB') });
    await run('same-topic-narrow', narrowed, []);
    const deleted = await topic('agentB');
    await run('before-delete', deleted, ['agentB'], null, '记住', 'memory_read');
    await memory('delete', { id });
    await run('same-topic-delete', deleted, []);
    await memory('restore', { id });
    const disabled = await topic('agentB');
    await run('after-restore', disabled, ['agentB'], null, '记住', 'memory_read');
    load('settingsSnapshot.cjs').setSnapshot({ ...settings, piExtensions: [{ path: 'bundled:pi-memory', enabled: false }] });
    await run('same-topic-disabled', disabled, []);
    return;
  }
  await run('global-save', await topic('agentA'), ['global'], 'global');
  await run('new-topic', await topic('agentA'), ['global']);
  const { projects, hosts } = await memory('project', { name: 'Alpha' });
  const project = projects[0].id;
  const other = (await memory('project', { name: 'Beta' })).projects[1].id;
  const add = (scope, key, target) => memory('save', { text: record(key), scope, target });
  await add('agent', 'agentA', 'agentA');
  await add('agent', 'agentB', 'agentB');
  await add('project', 'project', project);
  await add('project', 'otherProject', other);
  await add('host', 'hostB', hosts.find(h => h.name === 'hostB').id);
  await add('host', 'local', 'local');
  const trash = (await add('global', 'deleted')).items[0];
  await memory('delete', { id: trash.id });
  await run('other-agent', await topic('agentB'), ['global', 'agentB']);
  await run('bound-project', await topic('agentA', null, project), ['global', 'agentA', 'project']);
  await run('ssh-save', await topic('agentA', 'hostA'), ['global', 'agentA', 'hostA'], 'hostA');
  await run('ssh-reconnect-new-agent', await topic('agentB', 'hostA', project), ['global', 'agentB', 'project', 'hostA']);
  await run('ssh-isolation', await topic('agentA', 'hostB', other), ['global', 'agentA', 'otherProject', 'hostB']);
  await run('host-conversation', await topic('agentB', null, null, { hostId: 'hostA' }), ['global', 'agentB', 'hostA']);
  await run('terminal-local', await topic('agentA', null, null, { origin: 'terminal' }), ['global', 'agentA', 'local']);
  const selectedHosts = load('hostSelection.cjs').normalizeSelectedHosts(settings.sshHosts);
  const select = async hosts => ({ ...await topic('agentB', null, null, { origin: 'terminal' }), selectedHosts: hosts });
  await run('selected-host', await select(selectedHosts.slice(1)), ['global', 'agentB', 'hostB']);
  await run('multiple-hosts', await select(selectedHosts), ['global', 'agentB']);
  await memory('policy', { key: 'allowGlobal', setting: false });
  await run('multiple-hosts-global-off', await select(selectedHosts), ['agentB']);
  await run('ssh-global-off', await topic('agentB', 'hostA'), ['agentB', 'hostA']);
  await run('decline', await topic('agentB'), ['global', 'agentB'], 'declined', '仅本次');
  await run('local-after-ssh', await topic('agentA'), ['global', 'agentA']);
  load('settingsSnapshot.cjs').setSnapshot({ ...settings, piExtensions: [{ path: 'bundled:pi-memory', enabled: false }] });
  await run('disabled', await topic('agentA'), []);
  await run('legacy-disabled', { ...await topic('agentA'), history: [
    { role: 'user', content: '读取长期记忆。' },
    { role: 'assistant', content: '', tool_calls: [
      { type: 'function', id: 'old_read', function: { name: 'memory_read', arguments: '{"target":"long_term"}' } },
    ] },
    { role: 'tool', tool_call_id: 'old_read', content: record('deleted') },
    { role: 'assistant', content: 'READ_OK' },
  ] }, []);
}

const timeout = setTimeout(() => { console.error('Timed out'); app.exit(1); }, 360000);
app.whenReady().then(smoke).then(() => {
  console.log('PASS pi-memory live model', requests.length, 'requests');
  return 0;
}, error => {
  // Suppress provider payloads and credentials in failure reports.
  const safe = String(error.message).replaceAll(settings?.providers[0].apiKey || credential, '[private]')
    .replaceAll(credential, '[private]').slice(0, 380);
  console.error('FAIL', safe, JSON.stringify(requests.at(-1)));
  return 1;
}).then(status => {
  clearTimeout(timeout);
  load('sshService.cjs').killAllSshSessions();
  server?.close();
  fs.rmSync(profile, { recursive: true, force: true });
  app.exit(status);
});
