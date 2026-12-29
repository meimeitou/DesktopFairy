import { describe, it, expect } from 'vitest';
import { createPersonalAssistantDefaults, getEnabledAgentBuiltinTools, type AgentEnvironment } from './agent';
import { finalizeSettings, DEFAULT_SETTINGS } from './settings';
import { estimateAgentSystemPromptTokens } from "./contextUsage";
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { getEnabledOpenAiToolDefinitions, shouldPromptForTool, resolveToolApprovalMode } = require('../../electron/agentBuiltinCatalog.cjs');
const { migrateTerminalSettings } = require('../../electron/terminalAssistantMigration.cjs');
const { resolveAgentEnvironment } = require('../../electron/agentEnvironment.cjs');
const { executeAgentTool } = require('../../electron/agentTools.cjs');
const { createChunkBridge } = require('../../electron/ai/chunkBridge.cjs');

describe('environment capabilities', () => {
  it('ignores old profile text and restricts profile edits to system instructions', () => {
    const { buildAgentSystemPrompt } = require('../../electron/agentService.cjs');
    const agent = { ...createPersonalAssistantDefaults(), soul: 'system rule', user: 'discard this text' };
    const prompt = buildAgentSystemPrompt(agent, 'local', null, ['UpdateProfile']);
    expect(prompt).toContain('system rule');
    expect(prompt).not.toContain(agent.user);
    expect(estimateAgentSystemPromptTokens(agent)).toEqual(estimateAgentSystemPromptTokens({ soul: agent.soul }));
    const tools = getEnabledOpenAiToolDefinitions(agent, 'local');
    const profile = tools.find((tool: { function: { name: string } }) => tool.function.name === 'UpdateProfile');
    expect(profile.function.parameters.properties.field.enum).toEqual(['soul']);
  });

  it('normal mode auto-approves web and file lookups consistently in UI and runtime', () => {
    const agent = createPersonalAssistantDefaults({ chatMode: 'normal' });
    const ui = getEnabledAgentBuiltinTools(agent, 'local');
    const main = getEnabledOpenAiToolDefinitions(agent, 'local');
    const approvalMode = resolveToolApprovalMode(agent);
    for (const id of ['WebSearch', 'WebFetch', 'read', 'find', 'ls', 'grep']) {
      expect(ui.find((tool) => tool.id === id)?.approval).toBe('auto');
      expect(main.find((tool: { function: { name: string } }) => tool.function.name === id)?._approval).toBe('auto');
      expect(shouldPromptForTool(id, approvalMode, {})).toBe(false);
    }
    for (const id of ['write', 'edit', 'bash', 'Terminal', 'ssh_write', 'ssh_edit']) {
      expect(shouldPromptForTool(id, approvalMode, {})).toBe(true);
    }
  });

  it('drops legacy terminal/host assistants and obsolete profile data in renderer and main', () => {
    const input = {
      ...DEFAULT_SETTINGS,
      agents: [
        { ...createPersonalAssistantDefaults({ soul: '我的自定义 SOUL' }), user: 'legacy preference' },
        { id: 'terminal-assistant', builtinRole: 'terminal-assistant', soul: '终端人格' },
        { id: 'host-assistant', builtinRole: 'host-assistant' },
      ],
    };
    const ui = finalizeSettings(input as never);
    const main = migrateTerminalSettings(input);
    expect(ui.agents.some((a) => a.id === 'terminal-assistant' || a.id === 'host-assistant')).toBe(false);
    expect(main.agents.some((a: { id: string }) => a.id === 'terminal-assistant' || a.id === 'host-assistant')).toBe(false);
    expect(ui.agents[0].soul).toBe('我的自定义 SOUL');
    expect(ui.agents[0]).not.toHaveProperty('user');
    expect(main.agents[0]).not.toHaveProperty('user');
    expect(finalizeSettings(ui)).toEqual(ui);
  });

  const contexts: AgentEnvironment[] = ['local', 'terminal', 'terminal-remote', 'terminal-local', 'host'];
  for (const context of contexts) {
    for (const chatMode of ['normal', 'smart', 'plan', 'full-auto'] as const) {
      it(`${context}/${chatMode}: UI and main expose the same tools including preference overrides`, () => {
        const agent = createPersonalAssistantDefaults({ chatMode, toolOverrides: { bash: true, Terminal: true, ssh_read: true, WebSearch: false, AskUserQuestion: false } });
        const ui = getEnabledAgentBuiltinTools(agent, context).map((t) => t.id).sort();
        const main = getEnabledOpenAiToolDefinitions(agent, context).map((t: { function: { name: string } }) => t.function.name).sort();
        expect(main).toEqual(ui);
        expect(main).not.toContain('WebSearch');
        if (context === 'terminal' || context === 'terminal-remote' || context === 'host' || chatMode === 'plan') expect(main).not.toContain('bash');
        if (context !== 'terminal' && context !== 'terminal-remote') expect(main).not.toContain('Terminal');
        if (chatMode === 'plan') expect(main).not.toContain('Terminal');
      });
    }
  }

  it('exposes file and terminal tools according to each execution environment', () => {
    const agent = createPersonalAssistantDefaults();
    const ids = (context: AgentEnvironment) => getEnabledAgentBuiltinTools(agent, context).map((t) => t.id);
    expect(ids('local')).toContain('read'); expect(ids('local')).toContain('write'); expect(ids('local')).toContain('ssh_read'); expect(ids('local')).toContain('bash');
    expect(ids('terminal')).toContain('Terminal'); expect(ids('terminal')).toContain('read'); expect(ids('terminal')).toContain('ssh_read'); expect(ids('terminal')).toContain('ssh_write'); expect(ids('terminal')).not.toContain('bash');
    expect(ids('terminal-remote')).toContain('Terminal'); expect(ids('terminal-remote')).toContain('read'); expect(ids('terminal-remote')).toContain('ssh_read'); expect(ids('terminal-remote')).not.toContain('bash');
    expect(ids('terminal-local')).toContain('ssh_read'); expect(ids('terminal-local')).toContain('read'); expect(ids('terminal-local')).toContain('bash'); expect(ids('terminal-local')).not.toContain('Terminal');
    expect(ids('host')).toContain('ssh_read'); expect(ids('host')).toContain('McpManager'); expect(ids('host')).not.toContain('Terminal');
  });
});

describe('runtime bindings and execution boundary', () => {
  it('uses topic host binding independently of role; missing topic/session never falls back to local', () => {
    const runtime = { assertValid: () => {} };
    const service = { getTopic: (id: string) => id === 'host-topic' ? { agentId: 'personal-assistant', host: { hostId: 'h' } } : null, resolveHostRuntime: () => runtime };
    expect(resolveAgentEnvironment({ topicId: 'host-topic', hostConversationService: service }).context).toBe('host');
    expect(() => resolveAgentEnvironment({ topicId: 'deleted', hostConversationService: service })).toThrow(/不存在/);
    expect(() => resolveAgentEnvironment({ topicId: 'terminal:a', hostConversationService: service })).toThrow(/断开/);
    const bound = { getTopic: (id: string) => id === 'bound' ? { terminalTabId: 'tab-1', origin: 'terminal' } : null };
    expect(() => resolveAgentEnvironment({ topicId: 'bound', hostConversationService: bound })).toThrow(/断开/);
    expect(() => resolveAgentEnvironment({ topicId: 'chat-1', terminalSessionId: 'ssh_test', hostConversationService: bound })).toThrow(/终端对话标识/);
  });

  it('rejects a replacement connection to another endpoint even when the logical tab matches', () => {
    const binding = { kind: 'ssh', hostId: 'saved', hostFingerprint: 'ops@box:22' };
    const session = { tabId: 'tab', savedHostId: 'saved', savedHostFingerprint: binding.hostFingerprint };
    const env = resolveAgentEnvironment({
      topicId: 'bound', terminalSessionId: 'ssh_live',
      getSessionService: () => ({ getOwnedSession: () => session }),
      hostConversationService: {
        getTopic: () => ({terminalTabId:'tab', terminalBinding:binding}),
        resolveTerminalRuntime: () => ({ assertValid: () => {} }),
      },
    });
    session.savedHostFingerprint = 'ops@new:22';
    expect(() => env.assertValid()).toThrow(/不匹配/);
  });

  it('validates terminal ownership and rechecks liveness before each tool', async () => {
    const sender = {}; let alive = true;
    const session = { savedHostId: 'h1' };
    const getSessionService = () => ({ getOwnedSession: (_id: string, owner: unknown) => { if (!alive || owner !== sender) throw new Error('会话不可用'); return session; } });
    const hostConversationService = { resolveTerminalRuntime: () => ({ assertValid: () => {} }) };
    const env = resolveAgentEnvironment({ topicId: 'terminal:a', terminalSessionId: 'ssh_test', sender, hostConversationService, getSessionService });
    expect(env.context).toBe('terminal');
    await expect(env.getTerminalState()).resolves.toMatchObject({ kind: 'remote' });
    const localEnv = resolveAgentEnvironment({
      topicId: 'bound',
      terminalSessionId: 'pty_1',
      sender,
      hostConversationService: {
        getTopic: (id: string) => id === 'bound' ? { terminalTabId: 'tab-1', origin: 'terminal' } : null,
        resolveTerminalRuntime: () => ({ assertValid: () => {} }),
      },
      getSessionService: () => ({ getOwnedSession: () => ({}), getTerminalForeground: async () => ({ kind: 'local' }) }),
    });
    expect(localEnv.context).toBe('terminal');
    expect(() => resolveAgentEnvironment({ topicId: 'terminal:a', terminalSessionId: 'ssh_test', sender: {}, hostConversationService, getSessionService })).toThrow();
    alive = false;
    const result = await executeAgentTool({ id: 'blocked', function: { name: 'Terminal', arguments: '{"command":"touch /tmp/should-never-run"}' } }, { assertEnvironment: env.assertValid, allowedToolNames: new Set(['Terminal']) });
    expect(JSON.parse(result.resultText)).toMatchObject({ ok: false, error: '会话不可用' });
  });

  it.each([
    ['write', {}], ['UpdateProfile', {}], ['McpManager', { action: 'tools' }],
    ['Skills', { action: 'init' }], ['ssh_hosts', { action: 'edit' }],
    ['browser_tabs', { action: 'open' }], ['browser_snapshot', { screenshot: true }],
  ])('rejects %s mutation in read-only mode before approval or execution', async (name, args) => {
    const result = await executeAgentTool({ id: 'tool', function: { name, arguments: JSON.stringify(args) } }, {
      agentConfig: { chatMode: 'plan' },
      allowedToolNames: new Set([name]),
      getBypassApproval: () => true,
    });
    expect(result.denied).toBe(true);
    expect(JSON.parse(result.resultText).error).toContain('只读模式');
  });

  it('rejects a disabled tool at execution even in full-auto', async () => {
    const result = await executeAgentTool({ id: 'denied', function: { name: 'bash', arguments: '{"command":"touch /tmp/should-never-run"}' } }, { agentConfig: { chatMode: 'full-auto' }, allowedToolNames: new Set(['ssh_read']) });
    expect(result.denied).toBe(true); expect(JSON.parse(result.resultText).error).toContain('未开放');
  });

  it('retains resolved host/account labels in completion snapshots and replay events', () => {
    const events: unknown[] = [];
    const bridge = createChunkBridge({ requestId: 'r', safeSend: (_ch: string, e: unknown) => events.push(e) });
    const toolArgs = JSON.stringify({ hostId: 'h', path: '/srv', targetLabel: 'prod (root@host:22)' });
    bridge.setToolArgs('call', 'ssh_read', toolArgs);
    bridge.handleChunk({ type: 'tool-input-available', toolCallId: 'call', toolName: 'ssh_read', input: { path: '/srv' } });
    bridge.handleChunk({ type: 'tool-output-available', toolCallId: 'call', output: { ok: true } });
    expect(bridge.getToolSnapshot()[0].toolArgs).toBe(toolArgs);
    expect(events.at(-1)).toMatchObject({ toolArgs, status: 'done' });
  });

  it('marks builtin {ok:false} tool output as an error, not done', () => {
    const events: unknown[] = [];
    const bridge = createChunkBridge({ requestId: 'r', safeSend: (_ch: string, e: unknown) => events.push(e) });
    bridge.handleChunk({
      type: 'tool-output-available',
      toolCallId: 'call',
      toolName: 'ssh_read',
      output: { ok: false, error: 'MAX_READ_BYTES is not defined' },
    });
    expect(events.at(-1)).toMatchObject({
      status: 'error',
      message: 'MAX_READ_BYTES is not defined',
    });
    expect(bridge.getToolSnapshot()[0]).toMatchObject({ status: 'error' });
  });
});
