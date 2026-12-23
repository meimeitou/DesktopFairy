import type { ChatTopic } from "./chatSession";
import { getDefaultAssistant } from "./settings";
import { getSettingsSnapshot } from "./settingsStore";
import type { SshHost } from "./terminalSettings";
import { getTerminalSessionId, waitForTerminalSession } from "./terminalSessionRegistry";
import { getWorkspaceNav, subscribeWorkspaceNav } from "./workspaceNav";
import {
  bindWorkspaceSplit,
  openWorkspaceTab,
  getWorkspaceTabs,
} from "./workspaceTabs";

export type HostConnectTarget =
  | { kind: "local" }
  | { kind: "host"; hostId: string }
  | { kind: "quick"; host: SshHost };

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

export function requestOpenTerminalSession(target: HostConnectTarget): Promise<OpenedTerminalSession> {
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
    window.dispatchEvent(new CustomEvent("terminal:open-session", { detail: { requestId, target } }));
  });
}

async function waitForTerminalTab(tabId: string) {
  await waitFor(() => {
    const listed = getWorkspaceNav().terminal.groups.some((group) => group.items.some((item) => item.tabId === tabId));
    const live = ((window as Window & { __dfTerminals?: Array<{ id: string }> }).__dfTerminals || []).some((item) => item.id === tabId);
    return listed || live;
  });
}

async function waitForChatTopic(topicId: string) {
  await waitFor(() => getWorkspaceNav().chat.topics.some((topic) => topic.id === topicId));
}

export async function connectHostWorkspace(target: HostConnectTarget) {
  const opened = await requestOpenTerminalSession(target);
  return createBoundTopic(opened);
}

async function createBoundTopic(opened: OpenedTerminalSession, forDiagnosis = false) {
  const settings = getSettingsSnapshot();
  const agent = getDefaultAssistant(settings);
  const result = (await window.electronAPI.invoke("chat:topics:create", {
    name: opened.title,
    agentId: agent?.id,
    chatMode: agent?.chatMode ?? "normal",
    knowledgeBaseIds: agent?.knowledgeBaseIds || [],
    origin: "terminal",
    terminalTabId: opened.tabId,
  })) as { ok?: boolean; topic?: ChatTopic; error?: string };
  if (!result?.ok || !result.topic) {
    throw new Error(result?.error || "创建对话失败");
  }
  window.dispatchEvent(new CustomEvent("chat:topics-changed"));
  await waitForTerminalTab(opened.tabId);
  await waitForChatTopic(result.topic.id);
  if (forDiagnosis && getWorkspaceTabs().activeTabId !== `terminal:${opened.tabId}`) throw new Error("终端已切换");
  openWorkspaceTab("terminal", opened.tabId, false);
  openWorkspaceTab("chat", result.topic.id, false);
  bindWorkspaceSplit(`chat:${result.topic.id}`, `terminal:${opened.tabId}`, "left");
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
    return createBoundTopic({ tabId, title: "终端排障" }, true);
  }
  openWorkspaceTab("terminal", tabId, false);
  openWorkspaceTab("chat", topic.id, false);
  bindWorkspaceSplit(`chat:${topic.id}`, `terminal:${tabId}`, "left");
  return { tabId, topicId: topic.id };
}

export async function openBoundHostSession(tabId: string, focus: "left" | "right" = "right") {
  if (typeof tabId !== "string" || !tabId) return;
  const store = (await window.electronAPI.invoke("chat:topics:list")) as { topics?: ChatTopic[] };
  const topic = (store.topics || []).find((item) => item.terminalTabId === tabId);
  openWorkspaceTab("terminal", tabId, false);
  window.dispatchEvent(new CustomEvent("terminal:select", { detail: tabId }));
  if (!topic) {
    openWorkspaceTab("terminal", tabId, true);
    return;
  }
  window.dispatchEvent(new CustomEvent("chat:topics-changed"));
  await waitForChatTopic(topic.id).catch(() => undefined);
  openWorkspaceTab("chat", topic.id, false);
  bindWorkspaceSplit(`chat:${topic.id}`, `terminal:${tabId}`, focus);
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
