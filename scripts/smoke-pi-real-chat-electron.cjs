// Run against the source app or pass the unpacked app.asar as argv[2].
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const appSettings = JSON.parse(fs.readFileSync(path.join(app.getPath('appData'), 'desktop-fairy', 'da_settings.json'), 'utf8'));
const agent = appSettings.agents.find(({ id }) => id === 'personal-assistant');
const provider = appSettings.providers.find(({ id, enabled }) => id === agent?.providerId && enabled);
assert(provider && agent?.modelName, 'No configured personal assistant model');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'df-pi-real-chat-'));
app.setPath('userData', profile);
app.on('window-all-closed', () => {});
let win;
let server;
let topicId;
let manager;
const load = (name) => require(path.join(root, 'electron', name));
const onPage = (expression) => win.webContents.executeJavaScript(expression);
const invoke = (channel, payload) => onPage(`electronAPI.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload)})`);
const session = () => invoke('chat:session:load', topicId);

async function until(check, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  const snapshot = topicId && win ? await session() : {};
  const statuses = snapshot.messages?.filter(({ type }) => type === 'tool')
    .map(({ toolName, toolStatus }) => [toolName, toolStatus]);
  throw new Error(`Timed out: ${label} ${JSON.stringify(statuses || [])}`);
}

async function openWindow() {
  win = new BrowserWindow({
    width: 1280, height: 850, show: false,
    webPreferences: { preload: path.join(root, 'electron/preload.cjs'), contextIsolation: true, webviewTag: true },
  });
  await win.loadFile(path.join(root, 'dist/index.html'), { query: { window: 'chat' } });
  await until(() => onPage('!!document.querySelector(\'.chat-input-editor textarea:not([disabled])\')'), 'local chat composer');
  const topics = await invoke('chat:topics:list');
  if (topicId) assert.equal(topics.activeId, topicId);
  topicId = topics.activeId;
  assert(topicId, 'No active local chat topic');
}

async function send(text, queued = false) {
  await onPage(`{
    const input = document.querySelector('.chat-input-editor textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  const button = queued ? '发送补充' : '发送消息';
  await until(() => onPage(`{
    const button = document.querySelector('button[aria-label="${button}"]:not([disabled])');
    button?.click();
    Boolean(button);
  }`), button);
}

async function pendingApproval(name) {
  return until(() => onPage(`[...document.querySelectorAll('.agent-tool-permission')].find(
    card => card.textContent.includes(${JSON.stringify(name)}) && [...card.querySelectorAll('button')].some(
      button => button.textContent.trim() === '允许' && !button.disabled)
  )?.dataset.toolApprovalId`), `approval card for ${name}`);
}

async function decide(approvalId, decision) {
  assert(await onPage(`{
    const card = [...document.querySelectorAll('.agent-tool-permission')].find(
      element => element.dataset.toolApprovalId === ${JSON.stringify(approvalId)});
    const button = [...(card?.querySelectorAll('button') || [])].find(
      element => element.textContent.trim() === ${JSON.stringify(decision)} && !element.disabled);
    button?.click();
    Boolean(button);
  }`), `Missing ${decision} button`);
}

async function completed(check, label) {
  await until(async () => !manager.isTopicStreaming(topicId) && check((await session()).messages), label, 60000);
}

function setup() {
  const settingsSnapshot = load('settingsSnapshot.cjs');
  const catalog = load('agentBuiltinCatalogData.json');
  const browserTools = ['browser_tabs', 'browser_navigate', 'browser_snapshot', 'browser_act'];
  const settings = {
    providers: [provider],
    agents: [{
      id: agent.id, name: agent.name || '个人助手', builtinRole: agent.builtinRole, providerId: provider.id,
      modelName: agent.modelName, maxTurns: 10, chatMode: 'normal', enabledSkillIds: [],
      toolOverrides: Object.fromEntries(catalog.tools.map(({ id }) => [id, browserTools.includes(id)])),
      soul: '仅操作本机验收页面或调用指定的 Pi 测试扩展。遵守请求中给出的工具和步骤。',
    }],
    piExtensions: [{ path: path.join(__dirname, 'fixtures/piHelloExtension.mjs'), enabled: true }],
  };
  settingsSnapshot.setSnapshot(settings);
  ipcMain.on('settings:load:sync', (event) => { event.returnValue = JSON.stringify(settingsSnapshot.getSnapshot()); });
  ipcMain.handle('settings:sync', (_event, next) => {
    const revision = settingsSnapshot.setSnapshot(next);
    return { persisted: true, revision };
  });
  for (const channel of ['agent:skills:scan', 'mcp:servers:list', 'knowledge:list_bases', 'agent:skills:list', 'live2d:list_models']) {
    ipcMain.handle(channel, () => []);
  }
  for (const channel of ['live2d:command', 'live2d:bubble']) ipcMain.handle(channel, () => null);

  const { piChatPath } = load('ai/piChatPaths.cjs');
  const { deletePiSession } = load('ai/piSessionHistory.cjs');
  const { registerAiStreamHandlers, manager: streamManager } = load('aiStreamService.cjs');
  manager = streamManager;
  load('ai/agentInputRuntime.cjs').configure(piChatPath('inputs'));
  const topicStore = load('chatSessionService.cjs').registerChatSessionHandlers({
    ipcMain, sessionPath: () => piChatPath('legacy.json'), topicsIndexPath: () => piChatPath('topics.json'),
    sessionsDir: () => piChatPath('sessions'), toolResultsDir: () => piChatPath('tool-results'),
    chatLogsDir: () => piChatPath('logs'), deleteAgentSession: deletePiSession,
    getAbortHandler: (id) => () => manager.abort(id),
  });
  const { registerToolApprovalHandlers, abortRequestApprovals } = load('agentToolApproval.cjs');
  registerToolApprovalHandlers(ipcMain);
  load('agentToolAbort.cjs').registerToolAbortHandlers(ipcMain);
  load('agentService.cjs').registerAgentHandlers(ipcMain);
  const getWindows = () => [win].filter(Boolean);
  const hostConversationService = load('hostConversationService.cjs').createHostConversationService({
    topicStore, settingsSnapshot, manager, abortRequestApprovals, getWindows,
    settingsPath: () => path.join(profile, 'da_settings.json'),
  });
  registerAiStreamHandlers(ipcMain, {
    getWindows, getParentWindow: () => win, hostConversationService,
    getTopicMcpServerIds: (id) => topicStore.getMcpServerIds(id), protectedDir: () => profile,
  });
  const service = load('browserService.cjs');
  service.registerBrowserHandlers(ipcMain, { getChatWindow: () => win });
  app.on('web-contents-created', (_event, contents) => {
    service.attachWindowOpenHandler(contents);
    contents.on('will-attach-webview', (event, preferences, params) => {
      delete preferences.preload;
      preferences.nodeIntegration = false;
      preferences.contextIsolation = true;
      if (params.partition !== 'persist:browser') event.preventDefault();
    });
  });
  return service;
}

app.whenReady().then(async () => {
  const service = setup();
  server = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><meta charset="utf-8"><title>Pi 本地浏览器验收</title>
      <button id="finish">完成验收</button><p id="result">等待操作</p>
      <script>document.querySelector('#finish').onclick = (event) => {
        document.querySelector('#result').textContent = event.isTrusted ? 'BROWSER_CLICK_OK' : 'synthetic';
      };</script>`);
  });
  await new Promise((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve); });
  await openWindow();
  const url = `http://127.0.0.1:${server.address().port}/`;
  await invoke('browser:ui', { action: 'open', url });
  const tab = await until(() => [...service.browser.tabs.values()].find((item) => item.wc?.getURL() === url), 'browser fixture');
  await send('使用内嵌浏览器工具执行此任务。先 browser_tabs list 找到标题为“Pi 本地浏览器验收”的已打开标签，再 browser_snapshot 读取按钮，最后用 browser_act click 点击“完成验收”，然后停止调用工具。');
  await until(() => tab.wc.executeJavaScript('document.querySelector("#result")?.textContent === "BROWSER_CLICK_OK"'), 'trusted click from live model', 60000);
  await completed((messages) => messages.some((message) => message.toolName === 'browser_act' && message.toolStatus === 'done'), 'browser tool in history');
  console.log('PASS real-model browser: React composer, Pi tools, trusted click, saved tool result');

  const hello = (name) => `只调用一次 pi_hello 工具，参数 name 必须是 ${name}。如果工具未执行就停止。工具执行后回复工具的原文。`;
  await send(hello('ApproveMarker'));
  const approvalId = await pendingApproval('ApproveMarker');
  await send('补充消息 QueueMarker，请在工具完成后原样回复 QueueMarker。', true);
  await until(async () => (await invoke('ai:stream_inputs', { topicId })).items.some(({ status }) => status === 'pending'), 'message queued during approval');
  win.destroy();
  await openWindow();
  assert.equal(await pendingApproval('ApproveMarker'), approvalId, 'Reopened approval has a different ID');
  await decide(approvalId, '允许');
  await completed((messages) =>
    messages.filter((message) => message.role === 'user' && message.content.includes('QueueMarker')).length === 1 &&
    messages.some((message) => message.toolName === 'pi_hello' && message.toolStatus === 'done' &&
      message.toolResultPreview?.includes('Hello, ApproveMarker!')), 'approved tool and queued input saved');
  console.log('PASS real-model approval: queued input, window recreation, recovered card, allow');

  await send(hello('DenyMarker'));
  await decide(await pendingApproval('DenyMarker'), '拒绝');
  await completed((messages) => messages.some((message) => message.toolName === 'pi_hello' && message.toolStatus === 'denied'), 'denial saved');
  await send(hello('StopMarker'));
  await pendingApproval('StopMarker');
  assert(await onPage(`{
    const stop = document.querySelector('button[aria-label="停止生成"]');
    stop?.click();
    Boolean(stop);
  }`), 'Missing stop button');
  await completed((messages) => messages.some((message) => message.toolName === 'pi_hello' && message.toolStatus === 'error'), 'stop saved');

  // Hydrating ChatPage discards empty assistant placeholders.
  const records = (messages) => messages.filter((message) => message.role === 'user' || message.type ||
    message.content || message.reasoning || message.error || message.attachments?.length);
  const before = records((await session()).messages);
  assert.deepEqual(before.filter(({ toolName }) => toolName === 'pi_hello').map(({ toolStatus }) => toolStatus), ['done', 'denied', 'error']);
  win.destroy();
  await openWindow();
  assert.deepEqual(records((await session()).messages), before, 'Saved chat changed after reopening');
  await until(() => onPage('document.querySelectorAll(".chat-messages-virtual-row").length > 0'), 'restored rendered messages');
  console.log('PASS real-model approval: deny, stop, complete transcript after reopening');
  console.log('PASS Pi real local chat');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  win?.destroy();
  server?.closeAllConnections();
  server?.close();
  app.exit(process.exitCode || 0);
});
