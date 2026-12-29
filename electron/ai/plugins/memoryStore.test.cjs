const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMemoryStore, enabled, memoryContext, LOCAL_HOST } = require('./memoryStore.cjs');
const { redactMemoryHistory } = require('../piSessionHistory.cjs');
const { toPiMessages } = require('../piMessages.cjs');
const { hostFingerprint } = require('../../chatSessionService.cjs');
const { dispatchUserAnswer } = require('../../agentToolApproval.cjs');
const { createMemoryExtension, requestedMemory, chooseItems, loadMemory } = require('./piMemory.cjs');

let directory, config, store;
const agent = { id: 'dev', name: '开发助手' };
const local = { agentId: agent.id, topicId: 'thread', host: null, from: agent.name };
function save(text, scope = 'global', target = '') {
  return store.change('save', { text, scope, target });
}
function visible(context) {
  return store.view(context).items.map(i => i.text);
}
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'df-memory-test-'));
  config = {
    agents: [agent, { id: 'other', name: '写作搭档' }],
    sshHosts: [{ id: 'server', name: '开发', host: 'dev.invalid', user: 'deploy' }],
  };
  store = createMemoryStore({ directory, getSettings: () => config });
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

it('enables the bundled plugin by default, retaining existing disable decisions', () => {
  expect(enabled()).toBe(true);
  expect(enabled({ piExtensions: [{ path: 'bundled:pi-preferences', enabled: false }] })).toBe(false);
  expect(enabled({ piExtensions: [{ source: 'npm:pi-memory@0.4.2', enabled: false }] })).toBe(false);
  expect(enabled({ piExtensions: [{ path: 'bundled:pi-memory', enabled: false }] })).toBe(false);
});

it('migrates preferences once while keeping historical content local by default', () => {
  const legacy = path.join(directory, 'preferences.json');
  fs.writeFileSync(legacy, JSON.stringify({ items: [{ text: '旧偏好', id: '1' }], confirm: false }));
  expect(visible(local)).toEqual(['旧偏好']);
  expect(visible({ ...local, host: LOCAL_HOST })).toEqual([]);
  expect(store.snapshot().policy.confirm).toBe(false);
  store.change('delete', { id: '1' });
  expect(visible(local)).toEqual([]);
  expect(fs.existsSync(legacy)).toBe(true);
  expect(store.snapshot().items[0].removed).toBe(true);
});

it('persists multiline text and metadata, preserving identity on edit, delete and restore', () => {
  const text = '第一行\n\n<!-- 内容 -->\n> 第三行';
  const { id } = save(text);
  expect(store.snapshot().items[0]).toMatchObject({ id, text });
  expect(() => save(text)).toThrow(/已有相同/);
  expect(() => save('x'.repeat(801))).toThrow();
  expect(() => save(' ', 'host', 'bad')).toThrow();
  expect(() => save('foo', 'agent', 'missing')).toThrow();
  expect(() => store.change('policy', { key: 'confirm', setting: 'false' })).toThrow();
  store.change('save', { id, scope: 'host', target: 'local', text: '仅本机终端' });
  store.change('delete', { id });
  expect(visible({ ...local, host: LOCAL_HOST })).toEqual([]);
  store.change('restore', { id });
  expect(visible({ ...local, host: LOCAL_HOST })).toEqual(['仅本机终端']);
  expect(visible(local)).toEqual([]);
  expect(fs.statSync(path.join(directory, 'pi-memory/library.md')).mode & 0o777).toBe(0o600);
});

it('shares across agents and topics only within the selected scope and binding', () => {
  store.change('project', { name: 'Atlas' });
  const target = store.snapshot().projects[0].id;
  save('共享');
  save('智能体', 'agent', 'dev');
  save('主机', 'host', 'local');
  save('项目', 'project', target);
  for (const topicId of ['thread', 'another']) store.change('bind', { topicId, projectId: target });
  expect(visible(local)).toEqual(['项目', '智能体', '共享']);
  expect(visible({ ...local, topicId: 'another', agentId: 'other', host: LOCAL_HOST })).toEqual(['项目', '主机', '共享']);
  store.change('policy', { key: 'allowGlobal', setting: false });
  expect(visible({ ...local, topicId: 'new', host: LOCAL_HOST })).toEqual(['主机', '智能体']);
  store.change('bind', { topicId: 'thread', projectId: '' });
  expect(visible(local)).toEqual(['智能体', '共享']);
});

it('matches saved SSH connections across host and terminal chats, failing closed on ambiguous or changed endpoints', () => {
  const runtime = { hostId: 'server', fingerprintOf: () => hostFingerprint(config.sshHosts[0]) };
  const context = () => memoryContext({ context: 'terminal', hostRuntime: runtime }, 'term', agent);
  const saved = store.snapshot().hosts[1];
  save('仅开发主机', 'host', saved.id);
  expect(visible(context())).toEqual(['仅开发主机']);
  expect(visible(memoryContext({ context: 'host', hostRuntime: runtime }, 'other', agent))).toEqual(['仅开发主机']);
  config.sshHosts[0].name = '重命名';
  expect(store.snapshot().items[0].label).toBe('重命名');
  config.sshHosts[0].port = 2201;
  expect(visible(context())).toEqual([]);
  expect(memoryContext({ context: 'host' }, 'other', agent)).toBeNull();
  const group = memoryContext({ context: 'host', hostRuntime: { ...runtime, selectedHosts: [{}, {}] } }, 'other', agent);
  save('可共享');
  expect(group.readOnly).toBe(true);
  expect(visible(group)).toEqual(['可共享']);
  store.change('policy', { key: 'allowGlobal', setting: false });
  expect(visible(group)).toEqual([]);
});

it('recognizes explicit requests, skips secrets and ranks related records within the prompt budget', () => {
  expect(requestedMemory('请帮我记住，中文回答')).toBe('中文回答');
  expect(requestedMemory('先给结论。帮我记住这个习惯。')).toBe('先给结论');
  expect(requestedMemory('记住密码是示例')).toBeUndefined();
  expect(requestedMemory('请总结下面的文档\n记住我的偏好')).toBeUndefined();
  const many = Array.from({ length: 60 }, (_, id) => ({ id, text: 'x'.repeat(790) }));
  const picked = chooseItems([...many, { id: 'a', text: '部署 Atlas' }], '怎样部署 atlas');
  expect(picked[0].id).toBe('a');
  expect(picked.map(p => p.line).join('\n').length).toBeLessThanOrEqual(3700);
});

it('uses isolated pi-memory projections and blocks a second write after a decline', async () => {
  const sdk = await import('@earendil-works/pi-coding-agent');
  const make = async (key, context) => {
    const dir = path.join(directory, key);
    const library = await loadMemory(sdk, dir);
    const tools = {};
    const events = [];
    const hooks = {};
    const deps = { agentConfig: agent, requestId: key, safeSend(_, event) {
      events.push(event);
      if (event.status === 'awaiting_input') {
        const q = JSON.parse(event.toolArgs).questions[0];
        queueMicrotask(() => dispatchUserAnswer(event.approvalId, { [q.question]: '仅本次' }));
      }
    } };
    createMemoryExtension({ library, directory: dir, context, deps, signal: new AbortController().signal, store })({
      registerTool(tool) { tools[tool.name] = tool; },
      on(event, fn) { hooks[event] = fn; },
    });
    return { events, tools, hooks, start: prompt => hooks.before_agent_start({ prompt, systemPrompt: 'base' }) };
  };
  const [a, b] = await Promise.all([make('local', local), make('host', { ...local, host: LOCAL_HOST })]);
  save('共享内容');
  save('限定主机', 'host', 'local');
  const plan = await make('plan', { ...local, readOnly: true });
  expect(plan.tools).toEqual({});
  expect((await plan.start('记住，计划中禁止写入')).systemPrompt).toContain('共享内容');
  expect(plan.events.some(e => e.status === 'awaiting_input')).toBe(false);
  const [one, two] = await Promise.all([a.start('记住，只用本次'), b.start('普通问题')]);
  expect(one.systemPrompt).toContain('共享内容');
  expect(one.systemPrompt).not.toContain('限定主机');
  expect(two.systemPrompt).toContain('限定主机');
  expect(Object.keys(a.tools).sort()).toEqual(['memory_read', 'memory_write']);
  const result = await a.tools.memory_read.execute('read', {});
  const persisted = { ...result, role: 'toolResult', toolName: 'memory_read', toolCallId: 'read' };
  const project = reader => reader.hooks.context({ messages: [persisted] })?.messages ?? [persisted];
  expect(JSON.stringify(project(a))).toContain('共享内容');
  expect(JSON.stringify(project(a))).not.toContain('限定主机');
  expect(JSON.stringify(persisted)).not.toContain('共享内容');
  expect(JSON.stringify(project(b))).not.toContain('共享内容');
  expect(JSON.parse(a.events.find(e => e.toolName === 'PiMemoryRecall').toolArgs)).toMatchObject({
    topicId: 'thread', agentId: agent.id,
  });
  await a.tools.memory_write.execute('write', { target: 'long_term', content: '换种说法再次保存' });
  expect(a.events.filter(e => e.status === 'awaiting_input')).toHaveLength(1);
  expect(visible(local)).toEqual(['共享内容']);
  expect(a.events.find(e => e.toolName === 'PiMemoryRecall').toolArgs).not.toContain('共享内容');
}, 20000);

it('redacts legacy memory tools on the active branch without losing other calls or duplicating edits', async () => {
  const sdk = await import('@earendil-works/pi-coding-agent');
  const manager = sdk.SessionManager.inMemory(directory);
  const history = toPiMessages([
    { role: 'user', content: '用户原文' },
    { role: 'assistant', content: '保留回复', tool_calls: [
      { id: 'r', toolName: 'memory_read', args: { target: 'long_term' } },
      { id: 'w', toolName: 'memory_write', args: { content: '旧秘密' } },
      { id: 'regular', toolName: 'Read', args: { path: '保留参数' } },
    ] },
    { role: 'tool', tool_call_id: 'r', content: '旧项目内容' },
    { role: 'tool', tool_call_id: 'w', name: 'memory_write', content: '旧范围' },
    { role: 'tool', tool_call_id: 'regular', name: 'Read', content: '保留结果' },
    { role: 'assistant', content: '已完成' },
    { role: 'user', content: '下一轮' },
    { role: 'assistant', content: '新回复' },
  ], { api: 'openai-completions', provider: 'test', id: 'fixture' });
  for (const message of history) manager.appendMessage(message);
  const leaf = manager.getLeafId();
  const old = /旧项目内容|旧秘密|旧范围/;
  const check = () => {
    redactMemoryHistory(manager);
    const view = manager.buildSessionContext().messages;
    const payload = JSON.stringify(view);
    expect(payload).not.toMatch(old);
    for (const token of ['用户原文', '保留回复', '保留参数', '保留结果']) expect(payload).toContain(token);
    expect(view.filter(m => m.role === 'toolResult').map(m => m.toolCallId)).toEqual(['r', 'w', 'regular']);
    // Pi's compaction path re-projects the raw branch independently.
    const projection = sdk.buildSessionProjection(manager.getBranch());
    expect(projection.messages).toEqual(view);
    const size = manager.getEntries().length;
    redactMemoryHistory(manager);
    expect(manager.getEntries()).toHaveLength(size);
  };
  check();
  manager.branch(leaf);
  expect(JSON.stringify(manager.buildSessionContext().messages)).toMatch(old);
  check();
}, 20000);
