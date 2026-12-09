import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyAgentSessionState } from './agentSession';
import { forgetTerminalAgent, hydrateTerminalAgent, readTerminalAgentRecovery, rememberTerminalAgent, restoreTerminalAgent } from './terminalAgentRecovery';

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
});
afterEach(() => vi.unstubAllGlobals());
it('restores terminal context as idle without replaying launch commands or retaining credentials', () => {
  rememberTerminalAgent({ id: 'tab', title: 'SSH', kind: 'ssh', launchCommand: 'dangerous-command', sshHost: {
    id: 'h', name: 'H', host: 'example.com', user: 'me', port: 22, authMethod: 'password', password: 'secret',
  } }, { ...emptyAgentSessionState(), messages: [{ id: 'm', role: 'user', content: 'task' }], streaming: true, requestId: 'old' });
  const saved = readTerminalAgentRecovery()[0];
  expect(saved.tab.launchCommand).toBeUndefined();
  expect(JSON.stringify(saved)).not.toContain('secret');
  const restored = restoreTerminalAgent('tab');
  expect(restored.streaming).toBe(false);
  expect(restored.requestId).toBeNull();
  expect(restored.messages[0].content).toBe('task');
  forgetTerminalAgent('tab');
  expect(readTerminalAgentRecovery()).toEqual([]);
});

it('retains local fallback until disk save succeeds and recovers the durable session on restart', async () => {
  const tab = { id: 'recover-tab', title: 'Shell', kind: 'terminal' } as const;
  const original = { id: 'm', role: 'user', content: 'task' } as const;
  const followup = { id: 'injected', role: 'user', content: 'supplement' } as const;
  const invoke = vi.fn().mockResolvedValueOnce({ ok: false });
  vi.stubGlobal('window', { electronAPI: { invoke } });
  const state = { ...emptyAgentSessionState(), messages: [original], input: 'draft' };
  rememberTerminalAgent(tab, state);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  const local = readTerminalAgentRecovery()[0];
  expect(local.session?.messages).toMatchObject([original]);

  invoke.mockResolvedValueOnce({
    messages: [followup], stored: false, recoveredInputIds: [followup.id],
  });
  const recovered = await hydrateTerminalAgent(local);
  expect(recovered.messages.map(({ id }) => id)).toEqual(['m', 'injected']);
  expect(recovered.draftInput).toBe('draft');

  invoke.mockResolvedValueOnce({ ok: true });
  rememberTerminalAgent(tab, { ...state, messages: recovered.messages });
  await vi.waitFor(() => expect(readTerminalAgentRecovery()[0].session).toBeUndefined());
  const save = invoke.mock.lastCall?.[1].session;
  invoke.mockResolvedValueOnce({ ...save, stored: true });
  await hydrateTerminalAgent(readTerminalAgentRecovery()[0]);
  expect(restoreTerminalAgent(tab.id).messages.map(({ id }) => id)).toEqual(['m', 'injected']);
  forgetTerminalAgent(tab.id);
});
