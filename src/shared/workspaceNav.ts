import type { TerminalBinding } from "./chatSession";
import type { SidebarGroup, SidebarItem } from "../components/terminal/terminalSidebarGroups";

export type WorkspaceContentSurface = "home" | "chat" | "terminal" | "knowledge" | "pi" | "host" | "project";
export type WorkspaceSurface = WorkspaceContentSurface | "browser";

export interface ChatRailTopic {
  id: string;
  name: string;
  agentId: string;
  updatedAt: number;
  orderKey: number;
  terminalTabId?: string;
  terminalBinding?: TerminalBinding;
  hasHistory?: boolean;
}

export interface ChatRailSnapshot {
  topics: ChatRailTopic[];
  activeTopicId: string | null;
  loadingTopicIds: string[];
  awaitingTopicIds: string[];
  ready?: boolean;
}

export interface TerminalRailSnapshot {
  sessions?: { id: string; title: string; hostId: string; cwd?: string; offline?: boolean; phase?: string }[];
  groups: SidebarGroup[];
  activeTabId: string;
  topicStatus: Record<string, { streaming: boolean; awaiting: boolean }>;
  ready?: boolean;
  /** Drafts whose session or input queue could not yet be read. */
  unresolvedTabIds?: readonly string[];
}

export interface WorkspaceNavState {
  surface: WorkspaceSurface;
  lastContentSurface: WorkspaceContentSurface;
  split: boolean;
  settingsOpen: boolean;
  railCollapsed: boolean;
  chat: ChatRailSnapshot;
  terminal: TerminalRailSnapshot;
  knowledgeId: string | null;
  resourceId?: string;
  showPiMemory?: boolean;
}

const listeners = new Set<() => void>();

let state: WorkspaceNavState = {
  surface: "chat",
  lastContentSurface: "chat",
  split: false,
  settingsOpen: false,
  railCollapsed: false,
  chat: { topics: [], activeTopicId: null, loadingTopicIds: [], awaitingTopicIds: [], ready: false },
  terminal: { groups: [], activeTabId: "", topicStatus: {}, ready: false },
  knowledgeId: null,
};

function emit() {
  for (const listener of listeners) listener();
}

export function getWorkspaceNav(): WorkspaceNavState {
  return state;
}

export function subscribeWorkspaceNav(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function patchWorkspaceNav(patch: Partial<WorkspaceNavState>) {
  const next = { ...state, ...patch };
  if (patch.surface && patch.surface !== "browser") next.lastContentSurface = patch.surface;
  state = next;
  emit();
}

export function publishChatRail(chat: ChatRailSnapshot) {
  state = { ...state, chat };
  emit();
}

export function publishTerminalRail(terminal: TerminalRailSnapshot) {
  state = { ...state, terminal };
  emit();
}

export interface SettingsOpenRequest {
  tab?: string;
  agentId?: string;
  hostId?: string;
  addHost?: boolean;
}

let lastSettingsOpen: SettingsOpenRequest | null = null;

export function openWorkspaceSettings(detail?: SettingsOpenRequest) {
  lastSettingsOpen = detail ?? {};
  patchWorkspaceNav({ settingsOpen: true });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("settings:open", { detail: lastSettingsOpen }));
  }
}

export function readSettingsOpen(): SettingsOpenRequest | null {
  return lastSettingsOpen;
}

/** 添加/编辑主机是一次性跳转，消费后避免设置页重挂载时再次弹出。 */
export function consumeSettingsOpenFlags() {
  if (!lastSettingsOpen) return;
  if (!lastSettingsOpen.addHost && !lastSettingsOpen.hostId) return;
  lastSettingsOpen = { ...lastSettingsOpen, addHost: undefined, hostId: undefined };
}

export function requestCreateAgent() {
  patchWorkspaceNav({ settingsOpen: false });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("chat:create-agent"));
  }
}

export function requestEditAgent(agentId: string) {
  patchWorkspaceNav({ settingsOpen: false });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("chat:edit-agent", { detail: agentId }));
  }
}

export function showWorkspaceSurface(surface: WorkspaceSurface) {
  patchWorkspaceNav({ surface, settingsOpen: false, ...(surface === "browser" ? { split: false } : {}) });
}

export function showBrowserSurface() {
  showWorkspaceSurface("browser");
}

export function leaveBrowserSurface() {
  showWorkspaceSurface(state.lastContentSurface);
}

export function createAgentTopic(agentId: string) {
  window.dispatchEvent(new CustomEvent("chat:create-topic", { detail: agentId }));
}

export function openCreatedChatTopic(topic: ChatRailTopic) {
  // ChatPage 的 effect 稍后才会发布列表。切页前先同步新选中项，避免恢复后台的旧对话。
  const { chat } = state;
  patchWorkspaceNav({
    surface: "chat",
    settingsOpen: false,
    chat: {
      ...chat,
      topics: chat.topics.some(item => item.id === topic.id) ? chat.topics : [...chat.topics, topic],
      activeTopicId: topic.id,
    },
  });
  window.dispatchEvent(new CustomEvent("workspace:open-tab", { detail: { kind: "chat", refId: topic.id } }));
}

export function selectChatTopic(topicId: string) {
  patchWorkspaceNav({ surface: "chat", settingsOpen: false });
  window.dispatchEvent(new CustomEvent("workspace:open-tab", { detail: { kind: "chat", refId: topicId } }));
  window.dispatchEvent(new CustomEvent("chat:select-topic", { detail: topicId }));
}

export function selectChatAgent(agentId: string) {
  patchWorkspaceNav({ surface: "chat", settingsOpen: false });
  window.dispatchEvent(new CustomEvent("chat:select-agent", { detail: agentId }));
  const latest = [...state.chat.topics]
    .filter((topic) => topic.agentId === agentId && !topic.terminalTabId)
    .sort((a, b) => b.orderKey - a.orderKey)[0];
  if (latest) {
    window.dispatchEvent(new CustomEvent("workspace:open-tab", { detail: { kind: "chat", refId: latest.id } }));
    window.dispatchEvent(new CustomEvent("chat:select-topic", { detail: latest.id }));
    return;
  }
  window.dispatchEvent(new CustomEvent("workspace:show-chat-draft"));
}

export function selectTerminalItem(item: SidebarItem) {
  patchWorkspaceNav({ surface: "terminal", settingsOpen: false });
  if (item.tabId) {
    window.dispatchEvent(new CustomEvent("host:open-bound", { detail: item.tabId }));
    return;
  }
  window.dispatchEvent(new CustomEvent("terminal:select-item", { detail: item }));
}
