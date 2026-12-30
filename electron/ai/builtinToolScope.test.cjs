const { buildAgentToolDeps } = require('./agentStreamShared.cjs');
const { buildAgentSystemPrompt } = require('../agentService.cjs');
const { executeAgentTool } = require('../agentTools.cjs');
const { executeBuiltinTool } = require('../agentBuiltinExecutors.cjs');
const { PI_LOCAL_TOOL_NAMES } = require('./piLocalTools.cjs');

function request(options = {}) {
  const { toolDefinitions, promptToolNames, ...deps } = buildAgentToolDeps({
    context: 'local', agentConfig: { chatMode: 'normal' }, ...options,
  });
  const names = toolDefinitions.map(t => t.function.name);
  expect([...deps.allowedToolNames]).toEqual(names);
  expect(promptToolNames).toEqual(names.map(name => name === 'TodoWrite' ? 'todo' : name));
  expect(toolDefinitions.every(t => !('_approval' in t))).toBe(true);
  return { names, promptToolNames, deps };
}

const call = (name, args = {}) => ({ id: 'test', function: { name, arguments: JSON.stringify(args) } });
const local = { kind: 'host', id: 'local', hostId: 'local' };
const remote = { kind: 'host', id: 'server', hostId: 'server' };
const terminal = { kind: 'terminal', id: 'tab', sessionId: 'pty_1', hostId: 'local' };

it.each([
  ['local', undefined, ['bash', 'ssh_exec', 'ssh_hosts'], ['Terminal']],
  ['terminal-local', undefined, ['bash', 'ssh_hosts'], ['Terminal']],
  ['host', undefined, ['ssh_read', 'ssh_exec', 'ssh_hosts'], [...PI_LOCAL_TOOL_NAMES, 'Terminal']],
  ['terminal', undefined, ['Terminal', 'read', 'ssh_read', 'ssh_hosts'], ['bash']],
  ['local', local, ['bash', 'read'], ['Terminal', 'ssh_exec', 'ssh_read', 'ssh_hosts']],
  ['local', { ...local, kind: 'project' }, ['bash', 'edit'], ['Terminal', 'ssh_exec', 'ssh_hosts']],
  ['host', remote, ['ssh_exec', 'ssh_cwd'], [...PI_LOCAL_TOOL_NAMES, 'ssh_hosts', 'Terminal']],
  ['host', { ...remote, kind: 'project' }, ['ssh_read', 'ssh_write'], [...PI_LOCAL_TOOL_NAMES, 'ssh_hosts', 'Terminal']],
  ['terminal', terminal, ['Terminal'], [...PI_LOCAL_TOOL_NAMES, 'ssh_exec', 'ssh_read', 'ssh_hosts']],
  ['terminal', { ...terminal, hostId: 'server', sessionId: 'ssh_1' }, ['Terminal'], [...PI_LOCAL_TOOL_NAMES, 'ssh_exec', 'ssh_hosts']],
])('applies the same scope for %s and %j at both execution entry points', async (context, resourceTarget, visible, blocked) => {
  const { names, deps } = request({ context, resourceTarget });
  expect(names).toEqual(expect.arrayContaining(visible));
  const execute = vi.fn();
  for (const name of blocked) {
    expect(names).not.toContain(name);
    const result = await executeAgentTool(call(name), { ...deps, nativeTool: { execute } });
    expect(result.denied).toBe(true);
    expect(JSON.parse(result.resultText).error).toContain('未开放工具');
    expect(JSON.parse(await executeBuiltinTool(name, {}, deps)).error).toContain('未开放工具');
  }
  expect(execute).not.toHaveBeenCalled();
});

it('checks the complete scope for a directly invoked tool with a selected host', async () => {
  const deps = { context: 'host', resourceTarget: remote, agentConfig: { toolOverrides: { ssh_read: false } } };
  for (const name of ['bash', 'ssh_hosts', 'ssh_read']) {
    const result = await executeAgentTool(call(name), deps);
    expect(JSON.parse(result.resultText).error).toContain('未开放工具');
  }
});

it('keeps the task scope request-local and respects legacy overrides and the MCP fetch replacement', () => {
  const agentConfig = { chatMode: 'full-auto', toolOverrides: { glob: false, Terminal: true }, mcpServerIds: ['fetch'] };
  const config = { agentConfig, mcpServers: [{ id: 'fetch', args: ['mcp-server-fetch'] }] };
  const scoped = request({ ...config, resourceTarget: local });
  const normal = request({ ...config, mcpServers: [] });
  expect(normal.names).toEqual(expect.arrayContaining(['WebFetch', 'ssh_exec', 'TodoWrite']));
  expect(buildAgentSystemPrompt(agentConfig, 'local', null, normal.promptToolNames)).toContain('用 WebFetch 获取页面原文');
  expect(buildAgentSystemPrompt(agentConfig, 'local', null, scoped.promptToolNames)).not.toContain('WebFetch');
  for (const name of ['WebFetch', 'ssh_exec', 'AskUserQuestion', 'find', 'Terminal']) {
    expect(scoped.deps.allowedToolNames.has(name)).toBe(false);
  }
});

it('retains argument-level read-only checks even for visible tools', async () => {
  const { names, deps } = request({ agentConfig: { chatMode: 'plan' }, knowledgeBaseIds: ['notes'] });
  expect(names).toEqual(expect.arrayContaining(['kb_search', 'browser_tabs', 'ssh_hosts', 'browser_snapshot']));
  expect(names).not.toContain('kb_edit');
  for (const [name, args] of [['browser_tabs', { action: 'close' }], ['ssh_hosts', { action: 'add' }], ['browser_snapshot', { screenshot: true }]]) {
    const result = await executeAgentTool(call(name, args), deps);
    expect(result.denied).toBe(true);
    expect(JSON.parse(result.resultText).error).toContain('只读模式');
  }
});

it('exposes no builtins for evidence, and only an enabled Terminal for follow-up', async () => {
  const options = { context: 'terminal', diagnosisGuard: vi.fn(), knowledgeBaseIds: ['notes'] };
  const analysis = request({ ...options, diagnostic: true });
  expect(analysis.names).toEqual([]);
  expect((await executeAgentTool(call('Terminal'), analysis.deps)).denied).toBe(true);
  const followup = request(options);
  expect(followup.names).toEqual(['Terminal']);
  const prompt = buildAgentSystemPrompt({}, 'terminal', { kind: 'remote' }, followup.promptToolNames);
  expect(prompt).not.toMatch(/McpManager|ssh_exec|ssh_read|SSH 文件工具/);
  expect(prompt).toContain('不要自动重放');
  expect((await executeAgentTool(call('read'), followup.deps)).denied).toBe(true);
  for (const agentConfig of [{ toolOverrides: { Terminal: false } }, { chatMode: 'plan' }]) {
    const blocked = request({ ...options, agentConfig });
    expect(blocked.names).toEqual([]);
    const restricted = buildAgentSystemPrompt(agentConfig, 'terminal', null, blocked.promptToolNames);
    expect(restricted).not.toMatch(/你可以使用 read|通过 Terminal 执行|ssh_exec|ssh_read/);
    expect(restricted).toContain('本轮未开放 Terminal');
    expect((await executeAgentTool(call('Terminal'), blocked.deps)).denied).toBe(true);
  }
});
