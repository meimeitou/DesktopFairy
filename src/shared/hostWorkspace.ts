import type { ChatTopic } from "./chatSession";
import { getDefaultAssistant } from "./settings";
import { findAgentById } from "./agent";
import { getSettingsSnapshot } from "./settingsStore";
import type { SshHost } from "./terminalSettings";
import { getTerminalSessionId, waitForTerminalSession } from "./terminalSessionRegistry";
import { getWorkspaceNav, subscribeWorkspaceNav } from "./workspaceNav";
import {
  activateWorkspaceTab,
  bindWorkspaceSplit,
  openWorkspaceTab,
  getWorkspaceTabs,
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

export async function connectHostWorkspace(target: HostConnectTarget, options: { agentId?: string } = {}) {
  const agentId = connectionAgent(options.agentId).id;
  // Validate the route before opening a live terminal.
  publicTerminalTarget(target);
  const opened = await requestOpenTerminalSession(target);
  return createBoundTopic(opened, { agentId, target });
}

// A bound session always opens with the conversation on the left.
function bindHostPair(topicId: string, terminalId: string, focusChat: boolean) {
  bindWorkspaceSplit(`chat:${topicId}`, `terminal:${terminalId}`, focusChat ? "left" : "right");
}

async function createBoundTopic(opened: OpenedTerminalSession, options: { agentId?: string; target?: HostConnectTarget; forDiagnosis?: boolean }) {
  const agent = connectionAgent(options.agentId);
  const result = (await window.electronAPI.invoke("chat:topics:create", {
    name: opened.title,
    agentId: agent.id,
    chatMode: agent.chatMode,
    knowledgeBaseIds: agent.knowledgeBaseIds,
    origin: "terminal",
    terminalTabId: opened.tabId,
    terminalTarget: publicTerminalTarget(options.target),
  })) as { ok?: boolean; topic?: ChatTopic; error?: string };
  if (!result?.ok || !result.topic) {
    throw new Error(result?.error || "创建对话失败");
  }
  window.dispatchEvent(new CustomEvent("chat:topics-changed"));
  await waitForTerminalTab(opened.tabId);
  await waitForChatTopic(result.topic.id);
  if (options.forDiagnosis && getWorkspaceTabs().activeTabId !== `terminal:${opened.tabId}`) throw new Error("终端已切换");
  openWorkspaceTab("terminal", opened.tabId, false);
  openWorkspaceTab("chat", result.topic.id, false);
  bindHostPair(result.topic.id, opened.tabId, true);
  return { tabId: opened.tabId, topicId: result.topic.id };
}

export async function ensureBoundTopic(tabId: string) {
  const store = await window.electronAPI.invoke("chat:topics:list") as { topics: ChatTopic[] };
  const matches = store.topics.filter((item) => item.terminalTabId === tabId);
  const active = getWorkspaceNav().chat.activeTopicId;
  const topic = matches.find((item) => item.id === active) ?? (matches.length === 1 ? matches[0] : undefined);
  const current = getWorkspaceTabs().activeTabId;
  if (current && current !== `terminal:${tabId}` && current !== `chat:${topic?.id}`) throw new Error("终端已切换");
  if (!topic) {
    if (matches.length) throw new Error("请先打开要使用的绑定对话");
    const group = getWorkspaceNav().terminal.groups.find(g => g.items.some(item => item.tabId === tabId));
    const target: HostConnectTarget | undefined = group?.hostId ? { kind: "host", hostId: group.hostId }
      : group?.quickHost ? { kind: "quick", host: group.quickHost }
      : group?.kind === "local" ? { kind: "local" } : undefined;
    const ids = getSettingsSnapshot().workspaceResources?.bindings[`terminal:${tabId}`];
    return createBoundTopic({ tabId, title: "终端排障" }, { forDiagnosis: true, target, agentId: ids?.length === 1 ? ids[0] : undefined });
  }
  openWorkspaceTab("terminal", tabId, false);
  openWorkspaceTab("chat", topic.id, false);
  bindHostPair(topic.id, tabId, true);
  return { tabId, topicId: topic.id };
}

export async function openBoundHostSession(tabId: string, focus: "left" | "right" = "right", expectedTopicId?: string, reconnect = false) {
  if (typeof tabId !== "string" || !tabId) return;
  // 查询和恢复期间用户可能已切到新对话，旧请求不能再抢回焦点。
  const initialTab = getWorkspaceTabs().activeTabId;
  const switchedAway = () => getWorkspaceTabs().activeTabId !== initialTab;
  const store = (await window.electronAPI.invoke("chat:topics:list")) as { topics?: ChatTopic[] };
  if (switchedAway()) return;
  const topic = (store.topics || []).find((item) => item.terminalTabId === tabId && (!expectedTopicId || item.id === expectedTopicId));
  if (expectedTopicId && !topic) throw new Error("绑定对话已变化，请重新选择");
  if (topic && !getWorkspaceNav().terminal.groups.some(g => g.items.some(i => i.tabId === tabId))) {
    window.dispatchEvent(new CustomEvent("terminal:restore-topic", { detail: topic }));
    await waitForTerminalTab(tabId);
    if (switchedAway() && getWorkspaceTabs().activeTabId !== `terminal:${tabId}`) return;
  }
  if (!topic) {
    if (initialTab !== `terminal:${tabId}`) {
      openWorkspaceTab("terminal", tabId, false);
      activateWorkspaceTab(`terminal:${tabId}`, { restoreHostSplit: false });
    }
    return;
  }
  const beforeRefresh = getWorkspaceTabs().activeTabId;
  window.dispatchEvent(new CustomEvent("chat:topics-changed"));
  await waitForChatTopic(topic.id).catch(() => undefined);
  if (getWorkspaceTabs().activeTabId !== beforeRefresh) return;
  openWorkspaceTab("terminal", tabId, false);
  window.dispatchEvent(new CustomEvent("terminal:select", { detail: tabId }));
  openWorkspaceTab("chat", topic.id, false);
  bindHostPair(topic.id, tabId, focus === "left");
  if (reconnect && !getTerminalSessionId(tabId)) {
    window.dispatchEvent(new CustomEvent("terminal:resume-bound", { detail: topic }));
  }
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
