import { canOpenTerminal } from "./terminalSupport";
import type { Tab } from '../components/terminal/terminalSidebarGroups';
import type { AgentSessionState } from './agentSession';
import type { AgentInputSnapshot } from './agentInputs';
import { emptyAgentSessionState } from './agentSession';
import { buildChatSession, normalizeChatSession, trimSessionForStorage, type ChatSession } from './chatSession';

const KEY = 'df_pi_terminal_agent_recovery';
const liveSessions = new Map<string, ChatSession>();
export interface TerminalAgentRecovery { tab: Tab; session?: ChatSession }
function readRecoveryIndex(): TerminalAgentRecovery[] | null {
  try {
    const rows = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(rows)) return null;
    return rows.filter((r) => r?.tab && typeof r.tab.id === 'string' &&
      (r.tab.kind === 'terminal' || r.tab.kind === 'ssh')).map((r) => ({ tab: safeTab(r.tab), ...(r.session ? { session: normalizeChatSession(r.session) } : {}) }));
  } catch { return null; }
}
export function readTerminalAgentRecovery(): TerminalAgentRecovery[] {
  return readRecoveryIndex() ?? [];
}

/** Only forget a row once both its session and its pending input queue have been read. */
export async function recoverTerminalDrafts(retry?: readonly string[]) {
  if (retry?.length === 0) return { tabs: [] as Tab[], unresolved: [] as string[] };
  const rows = readRecoveryIndex();
  if (!rows) return null;
  const tabs: Tab[] = [];
  const unresolved: string[] = [];
  for (const row of rows) {
    if (row.tab.kind === 'terminal' && !canOpenTerminal()) continue;
    const id = row.tab.id;
    if (retry && !retry.includes(id)) continue;
    try {
      const session = await hydrateTerminalAgent(row);
      const snapshot = await window.electronAPI.invoke('ai:stream_inputs', { topicId: `terminal:${id}` }) as AgentInputSnapshot;
      if (!Array.isArray(snapshot?.items)) throw new Error('无效的终端待发送清单');
      if (session.messages.length || session.draftInput || session.draftAttachments?.length ||
          session.draftSelectedSkillIds?.length || session.draftSelectedHosts?.length ||
          snapshot.items.some(item => item.status === 'pending')) {
        tabs.push(row.tab);
      } else {
        forgetTerminalAgent(id);
      }
    } catch {
      unresolved.push(id);
    }
  }
  return { tabs, unresolved };
}
function safeTab(tab: Tab): Tab {
  const h = tab.sshHost;
  // Never replay launch commands or retain credentials when rebuilding a terminal.
  return { id: tab.id, title: tab.title, kind: tab.kind, cwd: tab.cwd, sshHostId: tab.sshHostId,
    ...(h ? { sshHost: { id: h.id, name: h.name, host: h.host, user: h.user, port: h.port, authMethod: h.authMethod || "password", credentialId: h.credentialId, privateKeyPath: h.privateKeyPath,
      proxyJumpAuthMethod: h.proxyJumpAuthMethod, proxyJumpCredentialId: h.proxyJumpCredentialId, proxyJumpPrivateKeyPath: h.proxyJumpPrivateKeyPath, group: h.group, proxyJump: h.proxyJump } } : {}),
  };
}
export function rememberTerminalAgent(tab: Tab, state: AgentSessionState) {
  const rows = readTerminalAgentRecovery().filter((r) => r.tab.id !== tab.id);
  const session = trimSessionForStorage(buildChatSession(state.messages, state.input, [], undefined, state.selectedSkillIds, state.selectedHosts));
  liveSessions.set(tab.id, session);
  rows.push({ tab: safeTab(tab), session });
  localStorage.setItem(KEY, JSON.stringify(rows));
  void globalThis.window?.electronAPI?.invoke('chat:session:save', { topicId: `terminal:${tab.id}`, session })
    .then((result: unknown) => {
      if (!(result as { ok?: boolean } | undefined)?.ok || liveSessions.get(tab.id) !== session) return;
      // Once the main process has saved the view, localStorage only needs tab metadata.
      const entries = readTerminalAgentRecovery();
      localStorage.setItem(KEY, JSON.stringify(entries.map((entry) =>
        entry.tab.id === tab.id ? { tab: entry.tab } : entry)));
    }).catch(() => { /* Keep the local recovery snapshot if main cannot save. */ });
}
export async function hydrateTerminalAgent({ tab, session }: TerminalAgentRecovery): Promise<ChatSession> {
  const stored = await window.electronAPI.invoke('chat:session:load', `terminal:${tab.id}`) as ChatSession & { stored?: boolean; recoveredInputIds?: string[] };
  if (!Array.isArray(stored?.messages)) throw new Error('无效的终端会话');
  const disk = normalizeChatSession(stored);
  const recovered = !session || (stored.stored && disk.updatedAt >= session.updatedAt) ? disk : session;
  const known = new Set(recovered.messages.map((message) => message.id));
  const recoveredIds = new Set(stored.recoveredInputIds);
  const inputs = recovered === disk ? [] : disk.messages.filter((message) => recoveredIds.has(message.id) && !known.has(message.id));
  const merged = { ...recovered, messages: [...recovered.messages, ...inputs] };
  liveSessions.set(tab.id, merged);
  return merged;
}
export function forgetTerminalAgent(tabId: string) {
  liveSessions.delete(tabId);
  localStorage.setItem(KEY, JSON.stringify(readTerminalAgentRecovery().filter((r) => r.tab.id !== tabId)));
}
export function restoreTerminalAgent(tabId: string): AgentSessionState {
  const session = liveSessions.get(tabId) ?? readTerminalAgentRecovery().find((r) => r.tab.id === tabId)?.session;
  return { ...emptyAgentSessionState(), sessionReady: true, ...(session ? {
    messages: session.messages, input: session.draftInput || '', selectedSkillIds: session.draftSelectedSkillIds,
    selectedHosts: session.draftSelectedHosts,
  } : {}) };
}
