import { canOpenTerminal } from "./terminalSupport";
import { resourceData } from "./resources";
import { requireTopicCatalog, type ChatTopic } from "./chatSession";
import { getDefaultAssistant, type AppSettings } from "./settings";
import { findAgentById } from "./agent";
import { getSettingsSnapshot, setSettings } from "./settingsStore";
import type { SshHost } from "./terminalSettings";
import { getTerminalSessionId, waitForTerminalSession } from "./terminalSessionRegistry";
import { getWorkspaceNav, selectChatTopic, subscribeWorkspaceNav, type ChatRailTopic, type ChatRailSnapshot } from "./workspaceNav";
import { matchTerminalTopic, type TerminalTopicIntent } from "./terminalPairing";
import {
  activateWorkspaceTab,
  bindWorkspaceSplit,
  openWorkspaceTab,
  getWorkspaceTabs,
  type HostSplitRequest,
  type WorkspaceSplitSide,
} from "./workspaceTabs";

export type HostConnectTarget =
  | { kind: "local" }
  | { kind: "host"; hostId: string }
  | { kind: "quick"; host: SshHost };

export function publicTerminalTarget(target?: HostConnectTarget) {
  if (target?.kind !== "quick") return target;
  const { host, user, port, proxyJump } = target.host;
  // A direct connection must never silently replace a jump host.
  if (proxyJump) throw new Error("请先保存带跳板的 SSH 主机");
  return { kind: "quick", host: { host, user, port } };
}

export interface OpenedTerminalSession {
  tabId: string;
  title: string;
}

function waitFor(check: () => boolean, timeoutMs = 4000) {
  if (check()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      stop();
      reject(new Error("等待工作区就绪超时"));
    }, timeoutMs);
    const stop = subscribeWorkspaceNav(() => {
      if (!check()) return;
      window.clearTimeout(timer);
      stop();
      resolve();
    });
    if (check()) {
      window.clearTimeout(timer);
      stop();
      resolve();
    }
  });
}

export function requestOpenTerminalSession(target: HostConnectTarget, options?: { title?: string; cwd?: string }): Promise<OpenedTerminalSession> {
  if (target.kind === "local" && !canOpenTerminal()) return Promise.reject(new Error("请连接 SSH 主机"));
  return new Promise((resolve, reject) => {
    const requestId =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `open-${Date.now()}`;
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("打开终端超时"));
    }, 8000);
    const onOpened = (event: Event) => {
      const detail = (event as CustomEvent<{ requestId?: string; tabId?: string; title?: string; error?: string }>).detail;
      if (detail?.requestId !== requestId) return;
      cleanup();
      if (detail.error || !detail.tabId) reject(new Error(detail.error || "打开终端失败"));
      else resolve({ tabId: detail.tabId, title: detail.title || "终端" });
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener("terminal:session-opened", onOpened);
    };
    window.addEventListener("terminal:session-opened", onOpened);
    window.dispatchEvent(new CustomEvent("terminal:open-session", { detail: { requestId, target, ...options } }));
  });
}

export async function waitForTerminalTab(tabId: string) {
  await waitFor(() => {
    const listed = getWorkspaceNav().terminal.groups.some((group) => group.items.some((item) => item.tabId === tabId));
    const live = ((window as Window & { __dfTerminals?: Array<{ id: string }> }).__dfTerminals || []).some((item) => item.id === tabId);
    return listed || live;
  });
}

export async function waitForChatTopic(topicId: string) {
  await waitFor(() => getWorkspaceNav().chat.topics.some((topic) => topic.id === topicId));
}

function connectionAgent(agentId?: string) {
  const settings = getSettingsSnapshot();
  const agent = agentId === undefined ? getDefaultAssistant(settings) : findAgentById(settings.agents, agentId);
  if (!agent) throw new Error("智能体已删除，请重新选择");
  return agent;
}

export function terminalAgentBusy(chat: ChatRailSnapshot, tabId: string) {
  return chat.topics.some(topic => topic.terminalTabId === tabId &&
    (chat.loadingTopicIds.includes(topic.id) || chat.awaitingTopicIds.includes(topic.id)));
}

export function terminalAssistant(settings: AppSettings, tabId: string, hostId?: string, topicAgentId?: string) {
  const data = settings.workspaceResources;
  const project = data?.projects.find(p => p.id === data.associations[tabId] && p.hostId === hostId);
  const candidates = [
    data?.terminalAgents?.[tabId], topicAgentId,
    ...(project ? data.bindings[`project:${project.id}`] ?? [] : []),
    ...(hostId ? data?.bindings[`host:${hostId}`] ?? [] : []),
  ];
  for (const id of candidates) {
    const agent = id && settings.agents.find(a => a.id === id);
    if (agent) return agent;
  }
  return getDefaultAssistant(settings);
}

export function rememberTerminalAssistant(tabId: string, agentId: string) {
  if (getSettingsSnapshot().workspaceResources?.terminalAgents?.[tabId] === agentId) return;
  setSettings(prev => {
    const data = resourceData(prev);
    return { ...prev, workspaceResources: { ...data, terminalAgents: { ...data.terminalAgents, [tabId]: agentId } } };
  });
}

export async function connectHostWorkspace(target: HostConnectTarget, options: { agentId?: string } = {}) {
  const hostId = target.kind === "local" ? "local" : target.kind === "host" ? target.hostId : undefined;
  const agentId = options.agentId ?? terminalAssistant(getSettingsSnapshot(), "", hostId)?.id;
  connectionAgent(agentId);
  // Validate the route before opening a live terminal.
  publicTerminalTarget(target);
  const opened = await requestOpenTerminalSession(target);
  return createBoundTopic(opened, { agentId, target });
}

/** Layout only. A resource-pinned chat may share this layout without acquiring a terminal binding. */
export function openTerminalPair(tabId: string, topicId: string, focus: WorkspaceSplitSide = "left") {
  openWorkspaceTab("terminal", tabId, false);
  openWorkspaceTab("chat", topicId, false);
  if (focus === "left") window.dispatchEvent(new CustomEvent("terminal:select", { detail: tabId }));
  bindWorkspaceSplit(`chat:${topicId}`, `terminal:${tabId}`, focus);
  return { tabId, topicId };
}

export function workspaceTerminalTopic<T extends ChatRailTopic>(
  tabId: string, topics: readonly T[], intent: TerminalTopicIntent, topicId?: string,
) {
  const settings = getSettingsSnapshot();
  const chosen = settings.workspaceResources?.terminalAgents?.[tabId];
  const hostId = getWorkspaceNav().terminal.sessions?.find(t => t.id === tabId)?.hostId;
  const selected = !topicId && intent !== "history" && chosen
    ? terminalAssistant(settings,tabId,hostId)?.id : undefined;
  return matchTerminalTopic(tabId, selected ? topics.filter(t => t.agentId === selected) : topics, {
    intent, topicId, activeTopicId: getWorkspaceNav().chat.activeTopicId, splits: getWorkspaceTabs().splits,
  });
}

async function createBoundTopic(opened: OpenedTerminalSession, options: { agentId?: string; target?: HostConnectTarget; fromTerminal?: boolean; terminalOnly?: boolean }) {
  const agent = connectionAgent(options.agentId);
  const initialChoice = getSettingsSnapshot().workspaceResources?.terminalAgents?.[opened.tabId];
  const result = (await window.electronAPI.invoke("chat:topics:create", {
    name: opened.title,
    agentId: agent.id,
    chatMode: agent.chatMode,
    knowledgeBaseIds: agent.knowledgeBaseIds,
    origin: "terminal",
    terminalTabId: opened.tabId,
    terminalTarget: publicTerminalTarget(options.target),
    terminalOnly: options.terminalOnly,
  })) as { ok?: boolean; topic?: ChatTopic; error?: string };
  if (!result?.ok || !result.topic) {
    throw new Error(result?.error || "创建对话失败");
  }
  window.dispatchEvent(new CustomEvent("chat:topics-changed"));
  await waitForTerminalTab(opened.tabId);
  await waitForChatTopic(result.topic.id);
  if (options.fromTerminal && getWorkspaceTabs().activeTabId !== `terminal:${opened.tabId}`) throw new Error("终端已切换");
  if (initialChoice !== getSettingsSnapshot().workspaceResources?.terminalAgents?.[opened.tabId]) throw new Error("终端智能体已切换");
  rememberTerminalAssistant(opened.tabId, agent.id);
  return openTerminalPair(opened.tabId, result.topic.id);
}

const opening = new Map<string, Promise<{tabId: string; topicId: string}>>();

export function ensureBoundTopic(tabId: string, { terminalOnly = false } = {}) {
  const pending = opening.get(tabId);
  if (pending) return pending;
  const request = resolveTerminalChat(tabId, terminalOnly).finally(() => opening.delete(tabId));
  opening.set(tabId, request);
  return request;
}

async function resolveTerminalChat(tabId: string, terminalOnly: boolean) {
  const origin = getWorkspaceTabs().activeTabId;
  const choice = getSettingsSnapshot().workspaceResources?.terminalAgents?.[tabId];
  const store = requireTopicCatalog(await window.electronAPI.invoke("chat:topics:list"));
  const { topic, ambiguous } = workspaceTerminalTopic(tabId, store.topics, "task");
  const current = getWorkspaceTabs().activeTabId;
  if (choice !== getSettingsSnapshot().workspaceResources?.terminalAgents?.[tabId]) throw new Error("终端智能体已切换");
  if (origin && !current) throw new Error("终端已切换");
  if (current && current !== `terminal:${tabId}` && current !== `chat:${topic?.id}`) {
    const split = getWorkspaceTabs().split;
    if (split?.leftTabId !== current || split.rightTabId !== `terminal:${tabId}`) throw new Error("终端已切换");
    activateWorkspaceTab(`terminal:${tabId}`, { restoreHostSplit: false });
  }
  if (!topic) {
    if (ambiguous) throw new Error("请先打开要使用的绑定对话");
    const group = getWorkspaceNav().terminal.groups.find(g => g.items.some(item => item.tabId === tabId));
    const target: HostConnectTarget | undefined = group?.hostId ? { kind: "host", hostId: group.hostId }
      : group?.quickHost ? { kind: "quick", host: group.quickHost }
      : group?.kind === "local" ? { kind: "local" } : undefined;
    const hostId = group?.kind === "local" ? "local" : group?.hostId;
    const agent = terminalAssistant(getSettingsSnapshot(), tabId, hostId);
    const title = group?.items.find(i => i.tabId === tabId)?.title || "终端对话";
    return createBoundTopic({ tabId, title }, { fromTerminal: true, terminalOnly, target, agentId: agent?.id });
  }
  return openTerminalPair(tabId, topic.id);
}

export function openBoundHostSession(tabId: string, focus: WorkspaceSplitSide = "right", topicId?: string, reconnect = false) {
  return restoreHostPair({ tabId, focus, topicId }, "browse", reconnect);
}

export async function insertTerminalSelection({ tabId, sessionId, text }: { tabId: string; sessionId?: string; text: string }) {
  if (!sessionId || getTerminalSessionId(tabId) !== sessionId) throw new Error("原终端已断开");
  const pair = await restoreHostPair({ tabId, focus: "left" }, "task");
  if (!pair) return;
  if (getTerminalSessionId(tabId) !== sessionId) throw new Error("原终端已断开");
  // A standalone terminal uses the same conversation creation flow as diagnosis.
  // Never fall back to the last hidden chat when there is no destination.
  const topicId = pair.topicId ?? (await ensureBoundTopic(tabId)).topicId;
  if (getTerminalSessionId(tabId) !== sessionId) throw new Error("原终端已断开");
  window.dispatchEvent(new CustomEvent("chat:insert-input", { detail: { topicId, text } }));
}

export function listenForHostSplits() {
  const onBound = (event: Event) => {
    const detail = (event as CustomEvent<string | HostSplitRequest>).detail;
    const pending = typeof detail === "string" ? openBoundHostSession(detail) : restoreHostPair(detail, "restore");
    void pending.catch(error => console.warn("恢复终端分屏失败", error));
  };
  window.addEventListener("host:open-bound", onBound);
  return () => window.removeEventListener("host:open-bound", onBound);
}

let latestOpen = 0;
async function restoreHostPair(
  { tabId, focus, topicId, canRestore }: HostSplitRequest, intent: TerminalTopicIntent, reconnect = false,
) {
  if (typeof tabId !== "string" || !tabId) return;
  // Two lookups may start on the same tab and finish in reverse order.
  const request = ++latestOpen;
  const initialTab = getWorkspaceTabs().activeTabId;
  const store = requireTopicCatalog(await window.electronAPI.invoke("chat:topics:list"));
  if (request !== latestOpen || getWorkspaceTabs().activeTabId !== initialTab) return;
  const { topic, ambiguous } = workspaceTerminalTopic(tabId, store.topics, intent, topicId);
  if (!topic) {
    if (intent === "restore") return;
    if (ambiguous) throw new Error("请先打开要使用的绑定对话");
    if (topicId) throw new Error("绑定对话已变化，请重新选择");
    if (intent === "task") {
      const split = getWorkspaceTabs().split;
      const terminal = `terminal:${tabId}`;
      const peer = split?.leftTabId === terminal ? split.rightTabId : split?.rightTabId === terminal ? split.leftTabId : undefined;
      if (initialTab !== terminal && initialTab !== peer) return;
      const visible = store.topics.find(t => !t.terminalTabId && peer === `chat:${t.id}`);
      if (visible) {
        activateWorkspaceTab(peer, { restoreHostSplit: false });
        return { tabId, topicId: visible.id };
      }
      return { tabId, topicId: undefined };
    }
    if (initialTab !== `terminal:${tabId}`) {
      openWorkspaceTab("terminal", tabId, false);
      activateWorkspaceTab(`terminal:${tabId}`, { restoreHostSplit: false });
    }
    return { tabId, topicId: undefined };
  }
  const stale = () => request !== latestOpen || (canRestore && !canRestore(topic.id));
  if (stale()) return;
  if (topic.terminalBinding?.kind === "local" && !canOpenTerminal()) {
    if (intent === "browse") selectChatTopic(topic.id);
    return;
  }
  if (!getWorkspaceNav().terminal.groups.some(g => g.items.some(i => i.tabId === tabId))) {
    window.dispatchEvent(new CustomEvent("terminal:restore-topic", { detail: topic }));
    await waitForTerminalTab(tabId);
    const current = getWorkspaceTabs().activeTabId;
    if (stale() || (current !== initialTab && current !== `terminal:${tabId}`)) return;
  }
  const beforeRefresh = getWorkspaceTabs().activeTabId;
  window.dispatchEvent(new CustomEvent("chat:topics-changed"));
  await waitForChatTopic(topic.id).catch(() => undefined);
  if (stale() || getWorkspaceTabs().activeTabId !== beforeRefresh) return;
  const chat = getWorkspaceNav().chat;
  if (chat.ready && !chat.topics.some(t => t.id === topic.id && t.terminalTabId === tabId)) {
    if (intent === "restore") return;
    throw new Error("绑定对话已变化，请重新选择");
  }
  const pair = openTerminalPair(tabId, topic.id, focus);
  if (reconnect && !getTerminalSessionId(tabId)) {
    window.dispatchEvent(new CustomEvent("terminal:resume-bound", { detail: topic }));
  }
  return pair;
}

export function boundTerminalSessionId(topic?: Pick<ChatTopic, "terminalTabId"> | null) {
  return getTerminalSessionId(topic?.terminalTabId);
}

export interface BoundTerminalHostInfo {
  label: string;
  detail: string;
}

export function boundTerminalHostInfo(
  terminalTabId: string | undefined,
  groups: Array<{ kind: string; label: string; meta?: string; items: Array<{ tabId?: string }> }>,
): BoundTerminalHostInfo | null {
  if (!terminalTabId) return null;
  for (const group of groups) {
    if (group.items.some((item) => item.tabId === terminalTabId)) {
      return {
        label: group.kind === "local" ? "本机" : group.label,
        detail: group.kind === "local" ? "" : (group.meta || "").trim(),
      };
    }
  }
  return null;
}

export function formatBoundTerminalHost(info: BoundTerminalHostInfo | null) {
  if (!info) return null;
  return info.detail ? `${info.label} · ${info.detail}` : info.label;
}

export function boundTerminalLabel(
  terminalTabId: string | undefined,
  groups: Array<{ kind: string; label: string; meta?: string; items: Array<{ tabId?: string }> }>,
) {
  return boundTerminalHostInfo(terminalTabId, groups)?.label ?? null;
}

export async function resolveBoundTerminalSessionId(topic?: Pick<ChatTopic, "terminalTabId"> | null) {
  if (!topic?.terminalTabId) return undefined;
  return boundTerminalSessionId(topic) ?? waitForTerminalSession(topic.terminalTabId);
}

export function requestHostConnectPicker() {
  window.dispatchEvent(new CustomEvent("host:connect-picker"));
}
