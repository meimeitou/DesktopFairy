import { canOpenTerminal } from "./terminalSupport";
import type { BrowserState } from "./browser";
import { getWorkspaceNav, patchWorkspaceNav, type WorkspaceNavState } from "./workspaceNav";
import { terminalInventory } from "./terminalRecovery";
import { matchTerminalTopic } from "./terminalPairing";

export type WorkspaceTabKind = "chat" | "terminal" | "knowledge" | "browser" | "pi" | "host" | "project";
export type WorkspaceSplitSide = "left" | "right";

export const WORKSPACE_TAB_COLORS = [
  { id: "blue", label: "蓝色", value: "#3b82f6" },
  { id: "purple", label: "紫色", value: "#a855f7" },
  { id: "pink", label: "粉色", value: "#ec4899" },
  { id: "red", label: "红色", value: "#ef4444" },
  { id: "orange", label: "橙色", value: "#f97316" },
  { id: "yellow", label: "黄色", value: "#eab308" },
] as const;

export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  refId: string;
  pinned?: boolean;
  color?: string | null;
  title?: string;
}

export interface WorkspaceSplit {
  leftTabId: string;
  rightTabId: string;
  focus: WorkspaceSplitSide;
}

export interface WorkspaceTabsState {
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  closed: boolean;
  split: WorkspaceSplit | null;
  splits: WorkspaceSplit[];
}

export interface WorkspaceTabGroup {
  id: string;
  tabs: WorkspaceTab[];
  split: boolean;
}

const STORAGE_KEY = "df.workspace.tabs";
const listeners = new Set<() => void>();

let state: WorkspaceTabsState = loadTabs();
const restoredSplits = new Map(state.splits.map(pair => [pair.leftTabId, pair.rightTabId]));
let holdSync = false;
let closedKey = "";
let lastSyncedKey = "";
/** 刚关掉的标签。导航还停在旧会话时，同步不能把它加回来。 */
const suppressedTabIds = new Set<string>();
/** 同一次选中期间只请求一次绑定，切走后允许重新查询。 */
let requestedBinding: { id: string } | null = null;
/** Explicitly separated pairs stay separate until rebound or closed. */
const separatedHostPairs = new Map<string, string>();

function emit() {
  if (requestedBinding?.id !== state.activeTabId) requestedBinding = null;
  for (const [terminal, chat] of separatedHostPairs) {
    if (!state.tabs.some(t => t.id === terminal) || !state.tabs.some(t => t.id === chat) ||
        state.splits.some(s => s.leftTabId === terminal || s.rightTabId === terminal)) {
      separatedHostPairs.delete(terminal);
    }
  }
  persistTabs();
  for (const listener of listeners) listener();
}

function tabId(kind: WorkspaceTabKind, refId: string) {
  return `${kind}:${refId}`;
}

function normalizeTab(tab: WorkspaceTab): WorkspaceTab | null {
  if (!tab || typeof tab.id !== "string" || typeof tab.kind !== "string" || typeof tab.refId !== "string") return null;
  if (tab.kind === "knowledge") return null;
  const next: WorkspaceTab = { id: tab.id, kind: tab.kind, refId: tab.refId };
  if (tab.pinned) next.pinned = true;
  if (typeof tab.color === "string" && tab.color) next.color = tab.color;
  if (typeof tab.title === "string" && tab.title.trim()) next.title = tab.title.trim();
  return next;
}

function sortPinned(tabs: WorkspaceTab[]) {
  return [...tabs.filter((tab) => tab.pinned), ...tabs.filter((tab) => !tab.pinned)];
}

function readSplit(raw: unknown, tabs: WorkspaceTab[]): WorkspaceSplit | null {
  if (!raw || typeof raw !== "object") return null;
  const split = raw as WorkspaceSplit;
  if (typeof split.leftTabId !== "string" || typeof split.rightTabId !== "string") return null;
  if (split.leftTabId === split.rightTabId) return null;
  if (!tabs.some((tab) => tab.id === split.leftTabId) || !tabs.some((tab) => tab.id === split.rightTabId)) return null;
  return {
    leftTabId: split.leftTabId,
    rightTabId: split.rightTabId,
    focus: split.focus === "right" ? "right" : "left",
  };
}

function readSplits(raw: unknown, tabs: WorkspaceTab[], fallback: unknown): WorkspaceSplit[] {
  const source = Array.isArray(raw) ? raw : fallback ? [fallback] : [];
  const splits: WorkspaceSplit[] = [];
  const used = new Set<string>();
  for (const item of source) {
    const split = readSplit(item, tabs);
    if (!split || used.has(split.leftTabId) || used.has(split.rightTabId)) continue;
    splits.push(split);
    used.add(split.leftTabId);
    used.add(split.rightTabId);
  }
  return splits;
}

function findSplit(splits: WorkspaceSplit[], tabIdValue: string | null | undefined) {
  if (!tabIdValue) return null;
  return splits.find((split) => split.leftTabId === tabIdValue || split.rightTabId === tabIdValue) ?? null;
}

function repairSplits(tabs: WorkspaceTab[], splits: WorkspaceSplit[]) {
  return readSplits(splits, tabs, null);
}

function upsertSplit(splits: WorkspaceSplit[], next: WorkspaceSplit) {
  return [
    ...splits.filter((split) => (
      split.leftTabId !== next.leftTabId
      && split.rightTabId !== next.rightTabId
      && split.leftTabId !== next.rightTabId
      && split.rightTabId !== next.leftTabId
    )),
    next,
  ];
}

function withSplits(
  partial: Omit<WorkspaceTabsState, "split" | "splits"> & { splits: WorkspaceSplit[]; split?: WorkspaceSplit | null },
): WorkspaceTabsState {
  const splits = repairSplits(partial.tabs, partial.splits);
  const split = findSplit(splits, partial.activeTabId) ?? (
    partial.split && splits.some((item) => item.leftTabId === partial.split?.leftTabId && item.rightTabId === partial.split?.rightTabId)
      ? splits.find((item) => item.leftTabId === partial.split?.leftTabId && item.rightTabId === partial.split?.rightTabId) ?? null
      : null
  );
  return { ...partial, splits, split };
}

function loadTabs(): WorkspaceTabsState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { tabs: [], activeTabId: null, closed: false, split: null, splits: [] };
    const parsed = JSON.parse(raw) as WorkspaceTabsState & { splits?: unknown };
    const tabs = sortPinned(
      Array.isArray(parsed.tabs)
        ? parsed.tabs.map((tab) => normalizeTab(tab)).filter((tab): tab is WorkspaceTab => Boolean(tab && typeof tab.refId === "string"))
        : [],
    );
    const activeTabId = tabs.some((tab) => tab.id === parsed.activeTabId) ? parsed.activeTabId : tabs[0]?.id ?? null;
    const splits = readSplits(parsed.splits, tabs, parsed.split);
    return withSplits({ tabs, activeTabId, closed: false, splits, split: findSplit(splits, activeTabId) });
  } catch {
    return { tabs: [], activeTabId: null, closed: false, split: null, splits: [] };
  }
}

function persistTabs() {
  try {
    const tabs = state.tabs.filter((tab) => tab.kind !== "browser");
    const ids = new Set(tabs.map((tab) => tab.id));
    const splits = state.splits.filter((split) => ids.has(split.leftTabId) && ids.has(split.rightTabId));
    const split = state.split && ids.has(state.split.leftTabId) && ids.has(state.split.rightTabId)
      ? state.split
      : null;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      tabs,
      activeTabId: tabs.find((tab) => tab.id === state.activeTabId)?.id ?? null,
      split,
      splits,
    }));
  } catch {
    /* localStorage unavailable */
  }
}

function keepTabMeta(previous: WorkspaceTab | undefined, tab: WorkspaceTab): WorkspaceTab {
  if (!previous) return tab;
  return {
    ...tab,
    ...(previous.pinned ? { pinned: true } : {}),
    ...(previous.color ? { color: previous.color } : {}),
    ...(previous.title ? { title: previous.title } : {}),
  };
}

function focusSplitForTab(split: WorkspaceSplit | null, tabIdValue: string) {
  if (!split) return split;
  if (tabIdValue === split.leftTabId) return { ...split, focus: "left" as const };
  if (tabIdValue === split.rightTabId) return { ...split, focus: "right" as const };
  return split;
}

function focusSplitsForTab(splits: WorkspaceSplit[], tabIdValue: string) {
  return splits.map((split) => focusSplitForTab(split, tabIdValue) ?? split);
}

function neighborTabId(tabIdValue: string) {
  const tabs = state.tabs;
  const active = state.activeTabId;
  if (active && active !== tabIdValue && tabs.some((tab) => tab.id === active)) return active;
  const index = tabs.findIndex((tab) => tab.id === tabIdValue);
  return tabs[index - 1]?.id ?? tabs[index + 1]?.id ?? null;
}

export function getWorkspaceTabs(): WorkspaceTabsState {
  return state;
}

export function subscribeWorkspaceTabs(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetWorkspaceTabs() {
  state = { tabs: [], activeTabId: null, closed: false, split: null, splits: [] };
  holdSync = false;
  closedKey = "";
  lastSyncedKey = "";
  suppressedTabIds.clear();
  restoredSplits.clear();
  emit();
}

export function releaseWorkspaceTabHold() {
  holdSync = false;
  closedKey = "";
  if (state.closed) {
    state = { ...state, closed: false };
    emit();
  }
}

export function moveWorkspaceTab(tabs: WorkspaceTab[], tabIdValue: string, toIndex: number) {
  const from = tabs.findIndex((tab) => tab.id === tabIdValue);
  if (from < 0) return tabs;
  const nextIndex = Math.max(0, Math.min(Math.trunc(toIndex), tabs.length - 1));
  if (from === nextIndex) return tabs;
  const next = tabs.slice();
  const [moved] = next.splice(from, 1);
  next.splice(nextIndex, 0, moved);
  return next;
}

export function tabDropIndex(
  tabs: Array<{ id: string; left: number; width: number }>,
  dragId: string,
  clientX: number,
) {
  const remaining = tabs.filter((tab) => tab.id !== dragId);
  for (let index = 0; index < remaining.length; index += 1) {
    if (clientX < remaining[index].left + remaining[index].width / 2) return index;
  }
  return remaining.length;
}

// Work in the original strip coordinates. Measuring moving siblings would
// change the swap threshold during their transition and make them oscillate.
export function tabDragLayout(
  tabs: Array<{ id: string; left: number; width: number; pinned: boolean }>,
  dragId: string,
  deltaX: number,
) {
  const from = tabs.findIndex((tab) => tab.id === dragId);
  if (from < 0) return null;
  const source = tabs[from];
  const first = tabs.find((tab) => tab.pinned === source.pinned)!;
  const last = tabs.findLast((tab) => tab.pinned === source.pinned)!;
  const x = Math.max(first.left, Math.min(source.left + deltaX, last.left + last.width - source.width));
  // The advancing edge crosses a neighbour's midpoint regardless of where the tab was grabbed.
  const edge = x > source.left ? x + source.width : x;
  const index = tabDropIndex(tabs, dragId, edge);
  const gap = tabs.length > 1 ? tabs[1].left - tabs[0].left - tabs[0].width : 0;
  const stride = source.width + gap;
  const offsets = tabs.map((_, i) => {
    if (i === from) return x - source.left;
    if (i > from && i <= index) return -stride;
    if (i < from && i >= index) return stride;
    return 0;
  });
  return { index, offsets };
}

export function pageDropSide(
  rect: { left: number; width: number },
  clientX: number,
): WorkspaceSplitSide {
  return clientX < rect.left + rect.width / 2 ? "left" : "right";
}

export function workspaceTabGroups(
  tabs: WorkspaceTab[] = state.tabs,
  splits: WorkspaceSplit[] = state.splits,
): WorkspaceTabGroup[] {
  const groups: WorkspaceTabGroup[] = [];
  const consumed = new Set<string>();
  for (const tab of tabs) {
    if (consumed.has(tab.id)) continue;
    const split = findSplit(splits, tab.id);
    const left = split ? tabs.find((item) => item.id === split.leftTabId) : undefined;
    const right = split ? tabs.find((item) => item.id === split.rightTabId) : undefined;
    if (left && right) {
      groups.push({ id: left.id, tabs: [left, right], split: true });
      consumed.add(left.id);
      consumed.add(right.id);
      continue;
    }
    groups.push({ id: tab.id, tabs: [tab], split: false });
  }
  return groups;
}

export function splitTabIds(tabIdValue: string, splits: WorkspaceSplit[] = state.splits) {
  const split = findSplit(splits, tabIdValue);
  if (!split) return [tabIdValue];
  return [split.leftTabId, split.rightTabId];
}

export function reorderWorkspaceTabs(tabIdValue: string, toIndex: number) {
  const groups = workspaceTabGroups();
  const from = groups.findIndex((group) => group.tabs.some((tab) => tab.id === tabIdValue));
  if (from < 0) return;
  const nextIndex = Math.max(0, Math.min(Math.trunc(toIndex), groups.length - 1));
  if (from === nextIndex) return;
  const nextGroups = groups.slice();
  const [moved] = nextGroups.splice(from, 1);
  nextGroups.splice(nextIndex, 0, moved);
  const tabs = sortPinned(nextGroups.flatMap((group) => group.tabs));
  if (tabs === state.tabs) return;
  state = { ...state, tabs };
  emit();
}

export function openWorkspaceTab(kind: WorkspaceTabKind, refId: string, activate = true) {
  if (typeof refId !== "string" || !refId) return;
  releaseWorkspaceTabHold();
  const id = tabId(kind, refId);
  suppressedTabIds.delete(id);
  const exists = state.tabs.some((tab) => tab.id === id);
  const tabs = sortPinned(exists ? state.tabs : [...state.tabs, { id, kind, refId }]);
  state = {
    ...state,
    tabs,
    activeTabId: activate ? id : state.activeTabId ?? id,
    closed: false,
  };
  emit();
  if (activate) activateWorkspaceTab(id);
}

export function openPiPlugins(showMemory = false) {
  openWorkspaceTab("pi", "plugins");
  if (showMemory) patchWorkspaceNav({ showPiMemory: true });
}

function currentResourceKey(nav: WorkspaceNavState, browserActiveTabId: string | null) {
  if (nav.surface === "chat") return nav.chat.activeTopicId ? `chat:${nav.chat.activeTopicId}` : "";
  if (nav.surface === "terminal") return nav.terminal.activeTabId ? `terminal:${nav.terminal.activeTabId}` : "";
  if (nav.surface === "project" || nav.surface === "host") return `${nav.surface}:${nav.resourceId}`;
  if (nav.surface === "pi") return "pi:plugins";
  if (nav.surface === "knowledge") return `knowledge:${nav.knowledgeId || "knowledge"}`;
  if (nav.surface === "browser") return browserActiveTabId ? `browser:${browserActiveTabId}` : "";
  return "";
}

export function syncWorkspaceTabs(nav: WorkspaceNavState, browser: BrowserState) {
  const chatIds = new Set(nav.chat.topics.map((topic) => topic.id));
  const terminals = terminalInventory(nav.terminal);
  const browserIds = new Set(browser.tabs.map((tab) => tab.id));
  const chatReady = nav.chat.ready === true;
  const previous = new Map(state.tabs.map((tab) => [tab.id, tab]));
  // Old local shell chats remain readable even when this platform cannot restore their pane.
  const chatById = new Map(nav.chat.topics.map((topic) => [topic.id, topic]));
  const terminalForChat = (id: string) => {
    const topic = chatById.get(id);
    return topic?.terminalBinding?.kind === "local" && !canOpenTerminal() ? undefined : topic?.terminalTabId;
  };

  let tabs = state.tabs.filter((tab) => {
    if (tab.kind === "chat") {
      if (chatReady && !chatIds.has(tab.refId)) return false;
      const terminalTabId = terminalForChat(tab.refId);
      if (terminalTabId && terminals.missing(terminalTabId)) return false;
      return true;
    }
    if (tab.kind === "terminal") return !terminals.missing(tab.refId);
    if (tab.kind === "host" || tab.kind === "project") return true;
    if (tab.kind === "pi") return tab.id === "pi:plugins";
    if (tab.kind === "browser") return browserIds.has(tab.refId);
    return false;
  });

  for (const tab of browser.tabs) {
    const id = tabId("browser", tab.id);
    if (suppressedTabIds.has(id)) continue;
    if (!tabs.some((item) => item.id === id)) {
      tabs = [...tabs, keepTabMeta(previous.get(id), { id, kind: "browser", refId: tab.id })];
    }
  }

  for (const topic of nav.chat.topics) {
    if (!topic.terminalTabId || !terminals.has(topic.terminalTabId)) continue;
    const id = tabId("chat", topic.id);
    if (suppressedTabIds.has(id)) continue;
    if (!tabs.some((item) => item.id === id)) {
      tabs = [...tabs, keepTabMeta(previous.get(id), { id, kind: "chat", refId: topic.id })];
    }
  }

  tabs = sortPinned(tabs.map((tab) => keepTabMeta(previous.get(tab.id), tab)));

  let activeTabId = tabs.some((tab) => tab.id === state.activeTabId) ? state.activeTabId : null;
  const key = currentResourceKey(nav, browser.activeTabId);
  for (const id of suppressedTabIds) {
    if (id === key || (id.startsWith("browser:") && browserIds.has(id.slice(8))) ||
        (id.startsWith("terminal:") && !terminals.missing(id.slice(9)))) continue;
    // Bound chats are rediscovered on every sync while the terminal is live.
    // Only an explicit reopen should bring a dismissed one back.
    if (id.startsWith("chat:") && !chatReady) continue;
    const boundTerminal = id.startsWith("chat:") && chatById.get(id.slice("chat:".length))?.terminalTabId;
    if (!boundTerminal || terminals.missing(boundTerminal)) suppressedTabIds.delete(id);
  }
  if (holdSync && key === closedKey) {
    state = withSplits({ tabs, activeTabId, closed: true, splits: repairSplits(tabs, state.splits) });
    emit();
    return;
  }
  holdSync = false;
  closedKey = "";

  const selectedTerminal = terminalForChat(nav.chat.activeTopicId ?? "");
  const closedHostChat = selectedTerminal && terminals.missing(selectedTerminal);
  // The rails can publish the previous session while the user is still on the workbench.
  const home = nav.surface === "home";
  const chatDraft = nav.surface === "chat" && chatReady && !nav.chat.activeTopicId;
  if (home || chatDraft) {
    activeTabId = null;
  } else if (nav.surface === "chat" && nav.chat.activeTopicId && !closedHostChat) {
    const id = tabId("chat", nav.chat.activeTopicId);
    if (!suppressedTabIds.has(id) && !tabs.some((tab) => tab.id === id)) {
      tabs = sortPinned([...tabs, { id, kind: "chat", refId: nav.chat.activeTopicId }]);
    }
    if (!activeTabId && tabs.some((tab) => tab.id === id)) activeTabId = id;
  } else if (nav.surface === "terminal" && nav.terminal.activeTabId) {
    const id = tabId("terminal", nav.terminal.activeTabId);
    if (!suppressedTabIds.has(id) && !tabs.some((tab) => tab.id === id)) {
      tabs = sortPinned([...tabs, { id, kind: "terminal", refId: nav.terminal.activeTabId }]);
    }
    if (!activeTabId && tabs.some((tab) => tab.id === id)) activeTabId = id;
  } else if (nav.surface === "browser" && browser.activeTabId) {
    const id = tabId("browser", browser.activeTabId);
    if (!suppressedTabIds.has(id) && !tabs.some((tab) => tab.id === id)) {
      tabs = sortPinned([...tabs, { id, kind: "browser", refId: browser.activeTabId }]);
    }
    if (!activeTabId && tabs.some((tab) => tab.id === id)) activeTabId = id;
  } else if (!activeTabId) {
    activeTabId = tabs[0]?.id ?? null;
  }

  let splits = chatDraft ? state.splits : repairSplits(tabs, state.splits).map(split => {
    // Persisted host sessions from older releases had the panes reversed.
    const { leftTabId, rightTabId } = split;
    if (restoredSplits.get(leftTabId) !== rightTabId || !nav.chat.topics.length) return split;
    restoredSplits.delete(leftTabId);
    if (!leftTabId.startsWith("terminal:") || !rightTabId.startsWith("chat:") ||
        chatById.get(rightTabId.slice(5))?.terminalTabId !== leftTabId.slice(9)) return split;
    return { leftTabId: rightTabId, rightTabId: leftTabId, focus: split.focus === "left" ? "right" : "left" } as WorkspaceSplit;
  });
  const resourceChanged = Boolean(key) && key !== lastSyncedKey;
  if (key) lastSyncedKey = key;
  if (!chatDraft && resourceChanged && tabs.some((tab) => tab.id === key)) {
    splits = focusSplitsForTab(splits, key);
    activeTabId = key;
  } else if (!chatDraft) {
    const split = findSplit(splits, activeTabId);
    if (split && (activeTabId === split.leftTabId || activeTabId === split.rightTabId)) {
      const focusedId = split.focus === "right" ? split.rightTabId : split.leftTabId;
      if (tabs.some((tab) => tab.id === focusedId)) activeTabId = focusedId;
    }
  }

  const next = withSplits({
    tabs,
    activeTabId,
    closed: home,
    splits: chatDraft ? state.splits : splits,
    split: home ? null : findSplit(splits, activeTabId) ?? state.split,
  });
  const unchanged = next.activeTabId === state.activeTabId
    && next.closed === state.closed
    && next.split?.leftTabId === state.split?.leftTabId
    && next.split?.rightTabId === state.split?.rightTabId
    && next.split?.focus === state.split?.focus
    && next.splits.length === state.splits.length
    && next.splits.every((split, index) => {
      const prev = state.splits[index];
      return split.leftTabId === prev?.leftTabId && split.rightTabId === prev?.rightTabId && split.focus === prev.focus;
    })
    && tabs.length === state.tabs.length
    && tabs.every((tab, index) => {
      const prev = state.tabs[index];
      return tab.id === prev?.id && tab.pinned === prev.pinned && tab.color === prev.color && tab.title === prev.title;
    });
  if (unchanged) return;
  state = next;
  emit();
}

export interface HostSplitRequest {
  tabId: string;
  topicId?: string;
  focus: WorkspaceSplitSide;
  canRestore?: (topicId: string) => boolean;
}

function requestBoundHostSplit(tab: WorkspaceTab) {
  if (typeof window === "undefined" || (tab.kind !== "chat" && tab.kind !== "terminal")) return;
  if (requestedBinding?.id === tab.id || findSplit(state.splits, tab.id)) return;
  const nav = getWorkspaceNav();
  const fromChat = tab.kind === "chat";
  const terminal = fromChat ? nav.chat.topics.find(t => t.id === tab.refId)?.terminalTabId : tab.refId;
  if (!terminal || !terminalInventory(nav.terminal).has(terminal)) return;
  const terminalId = tabId("terminal", terminal);
  const allowed = (topicId: string) => {
    const chatId = tabId("chat", topicId);
    return (fromChat || !findSplit(state.splits, chatId))
      && !suppressedTabIds.has(terminalId) && !suppressedTabIds.has(chatId)
      && separatedHostPairs.get(terminalId) !== chatId && !findSplit(state.splits, tab.id);
  };
  const known = fromChat ? tab.refId : matchTerminalTopic(terminal, nav.chat.topics, {
    intent: "restore", activeTopicId: nav.chat.activeTopicId, splits: state.splits,
  }).topic?.id;
  if (known && !allowed(known)) return;

  const request = { id: tab.id };
  requestedBinding = request;
  const detail: HostSplitRequest = {
    tabId: terminal, topicId: fromChat ? tab.refId : undefined, focus: fromChat ? "left" : "right",
    canRestore: topicId => requestedBinding === request && allowed(topicId) && terminalInventory(getWorkspaceNav().terminal).has(terminal),
  };
  window.dispatchEvent(new CustomEvent("host:open-bound", { detail }));
}

function surfaceForTab(tab: WorkspaceTab) {
  // 切换面板时，目标页要到下一次渲染才会上报新选中项。
  // 先记住它的旧值，避免把旧快照当成用户选择，反复切回上一个分屏。
  if (tab.kind === "chat" || tab.kind === "terminal") {
    lastSyncedKey = currentResourceKey({ ...getWorkspaceNav(), surface: tab.kind }, null);
  }
  if (typeof window === "undefined") return;
  if (tab.kind === "chat") {
    patchWorkspaceNav({ surface: "chat", settingsOpen: false });
    window.dispatchEvent(new CustomEvent("chat:select-topic", { detail: tab.refId }));
    return;
  }
  if (tab.kind === "terminal") {
    patchWorkspaceNav({ surface: "terminal", settingsOpen: false });
    window.dispatchEvent(new CustomEvent("terminal:select", { detail: tab.refId }));
    return;
  }
  if (tab.kind === "host" || tab.kind === "project") {
    patchWorkspaceNav({ surface: tab.kind, resourceId: tab.refId, settingsOpen: false });
    return;
  }
  if (tab.kind === "pi") {
    patchWorkspaceNav({ surface: "pi", settingsOpen: false });
    return;
  }
  if (tab.kind === "knowledge") return;
  patchWorkspaceNav({ surface: "browser", settingsOpen: false });
  void window.electronAPI?.invoke("browser:ui", { action: "activate", tabId: tab.refId });
}

export function activateWorkspaceTab(tabIdValue: string, options?: { restoreHostSplit?: boolean }) {
  const tab = state.tabs.find((item) => item.id === tabIdValue);
  if (!tab) return;
  releaseWorkspaceTabHold();
  const splits = focusSplitsForTab(state.splits, tab.id);
  state = withSplits({
    tabs: state.tabs,
    activeTabId: tab.id,
    closed: false,
    splits,
    split: findSplit(splits, tab.id) ?? state.split,
  });
  emit();
  surfaceForTab(tab);
  if (options?.restoreHostSplit !== false) requestBoundHostSplit(tab);
}

export function focusWorkspaceSplitPane(side: WorkspaceSplitSide) {
  const split = findSplit(state.splits, state.activeTabId) ?? state.split;
  if (!split) return;
  const tabIdValue = side === "right" ? split.rightTabId : split.leftTabId;
  if (split.focus === side && state.activeTabId === tabIdValue) return;
  activateWorkspaceTab(tabIdValue);
}

function placeSplitPair(tabs: WorkspaceTab[], leftTabId: string, rightTabId: string, anchorId: string) {
  const left = tabs.find((tab) => tab.id === leftTabId);
  const right = tabs.find((tab) => tab.id === rightTabId);
  if (!left || !right) return tabs;
  const anchorIndex = tabs.findIndex((tab) => tab.id === anchorId);
  const insertAt = tabs
    .slice(0, anchorIndex < 0 ? tabs.length : anchorIndex)
    .filter((tab) => tab.id !== leftTabId && tab.id !== rightTabId)
    .length;
  const rest = tabs.filter((tab) => tab.id !== leftTabId && tab.id !== rightTabId);
  rest.splice(insertAt, 0, left, right);
  return rest;
}

export function mergeWorkspaceTabOntoPage(
  dragTabId: string,
  targetTabId: string,
  side: WorkspaceSplitSide,
) {
  if (!dragTabId || !targetTabId || dragTabId === targetTabId) return false;
  if (!state.tabs.some((tab) => tab.id === dragTabId) || !state.tabs.some((tab) => tab.id === targetTabId)) {
    return false;
  }
  const dragSplit = findSplit(state.splits, dragTabId);
  if (dragSplit) return false;
  const targetSplit = findSplit(state.splits, targetTabId);
  if (targetSplit && (targetSplit.leftTabId === dragTabId || targetSplit.rightTabId === dragTabId)) return false;

  const leftTabId = targetSplit
    ? (side === "left" ? dragTabId : targetSplit.leftTabId)
    : (side === "left" ? dragTabId : targetTabId);
  const rightTabId = targetSplit
    ? (side === "left" ? targetSplit.rightTabId : dragTabId)
    : (side === "left" ? targetTabId : dragTabId);
  if (!leftTabId || !rightTabId || leftTabId === rightTabId) return false;

  const anchorId = targetSplit?.leftTabId ?? targetTabId;
  const split: WorkspaceSplit = { leftTabId, rightTabId, focus: side };
  const activeTabId = side === "right" ? rightTabId : leftTabId;
  state = withSplits({
    tabs: sortPinned(placeSplitPair(state.tabs, leftTabId, rightTabId, anchorId)),
    activeTabId,
    closed: false,
    splits: upsertSplit(state.splits, split),
    split,
  });
  emit();
  const tab = state.tabs.find((item) => item.id === activeTabId);
  if (tab) surfaceForTab(tab);
  return true;
}

export function bindWorkspaceSplit(
  leftTabId: string,
  rightTabId: string,
  focus: WorkspaceSplitSide = "right",
) {
  if (!leftTabId || !rightTabId || leftTabId === rightTabId) return false;
  if (!state.tabs.some((tab) => tab.id === leftTabId) || !state.tabs.some((tab) => tab.id === rightTabId)) {
    return false;
  }
  const split: WorkspaceSplit = { leftTabId, rightTabId, focus };
  const activeTabId = focus === "right" ? rightTabId : leftTabId;
  if (requestedBinding?.id === leftTabId || requestedBinding?.id === rightTabId) requestedBinding = null;
  if (
    state.split?.leftTabId === split.leftTabId
    && state.split?.rightTabId === split.rightTabId
    && state.split?.focus === split.focus
    && state.activeTabId === activeTabId
    && state.splits.some((item) => item.leftTabId === split.leftTabId && item.rightTabId === split.rightTabId)
  ) {
    return true;
  }
  state = withSplits({
    tabs: state.tabs,
    activeTabId,
    closed: false,
    splits: upsertSplit(state.splits, split),
    split,
  });
  emit();
  const tab = state.tabs.find((item) => item.id === activeTabId);
  if (tab) surfaceForTab(tab);
  return true;
}

export function splitWorkspaceTab(tabIdValue: string, side: WorkspaceSplitSide) {
  const tab = state.tabs.find((item) => item.id === tabIdValue);
  if (!tab) return false;
  const current = findSplit(state.splits, tabIdValue) ?? (
    state.activeTabId && !findSplit(state.splits, tabIdValue) ? null : state.split
  );
  let other: string | null = null;
  if (current && (current.leftTabId === tabIdValue || current.rightTabId === tabIdValue)) {
    other = current.leftTabId === tabIdValue ? current.rightTabId : current.leftTabId;
  } else if (state.split && state.activeTabId && findSplit(state.splits, state.activeTabId)) {
    other = side === "left" ? state.split.rightTabId : state.split.leftTabId;
  } else {
    other = neighborTabId(tabIdValue);
  }
  if (!other || other === tabIdValue || !state.tabs.some((item) => item.id === other)) return false;
  const split: WorkspaceSplit = side === "left"
    ? { leftTabId: tabIdValue, rightTabId: other, focus: "left" }
    : { leftTabId: other, rightTabId: tabIdValue, focus: "right" };
  state = withSplits({
    tabs: state.tabs,
    activeTabId: tabIdValue,
    closed: false,
    splits: upsertSplit(state.splits, split),
    split,
  });
  emit();
  surfaceForTab(tab);
  return true;
}

export function clearWorkspaceSplit() {
  const current = findSplit(state.splits, state.activeTabId) ?? state.split;
  if (!current) return;
  const ids = [current.leftTabId, current.rightTabId];
  const terminal = ids.find(id => id.startsWith("terminal:"));
  const chat = ids.find(id => id.startsWith("chat:"));
  if (terminal && chat) separatedHostPairs.set(terminal, chat);
  state = withSplits({
    tabs: state.tabs,
    activeTabId: state.activeTabId,
    closed: state.closed,
    splits: state.splits.filter((split) => split.leftTabId !== current.leftTabId || split.rightTabId !== current.rightTabId),
    split: null,
  });
  emit();
}

export function showChatDraft() {
  releaseWorkspaceTabHold();
  if (state.activeTabId === null && !state.closed) return;
  state = withSplits({
    tabs: state.tabs,
    activeTabId: null,
    closed: false,
    splits: state.splits,
    split: null,
  });
  emit();
}

type TerminalCloseHandler = {
  keepAlive?: boolean;
  canClose: (id: string) => Promise<boolean>;
  close: (id: string) => void;
};

let terminalCloseHandler: TerminalCloseHandler | undefined;
let checkingTerminals = false;

export function registerTerminalCloseHandler(handler: TerminalCloseHandler) {
  terminalCloseHandler = handler;
  return () => {
    if (terminalCloseHandler === handler) terminalCloseHandler = undefined;
  };
}

function releaseClosedTab(tab: WorkspaceTab) {
  if (typeof window === "undefined") return;
  if (tab.kind === "browser") {
    void window.electronAPI?.invoke("browser:ui", { action: "close", tabId: tab.refId });
  }
  if (tab.kind === "terminal") {
    if (terminalCloseHandler?.keepAlive) return;
    if (terminalCloseHandler) terminalCloseHandler.close(tab.refId);
    else window.dispatchEvent(new CustomEvent("terminal:close-tab", { detail: tab.refId }));
  }
}

// Capture resource identities while the browser tab and PTY are still listed.
function rememberClosed(tabs: WorkspaceTab[]) {
  if (typeof window === "undefined") return;
  const groups = workspaceTabGroups(tabs, state.splits);
  const active = groups.findIndex(group => group.tabs.some(tab => tab.id === state.activeTabId));
  if (active >= 0) groups.push(...groups.splice(active, 1));
  window.dispatchEvent(new CustomEvent("workspace:closed", { detail: groups }));
}

// Ask about running processes, port forwards and drafts before removing any UI.
// The snapshot limits a delayed confirmation to the originally selected tabs.
async function closeTabs(closing: WorkspaceTab[], keepActive?: string) {
  if (!closing.length) return;
  const terminals = closing.filter(tab => tab.kind === "terminal");
  if (terminals.length && terminalCloseHandler && !terminalCloseHandler.keepAlive) {
    if (checkingTerminals) return;
    checkingTerminals = true;
    try {
      for (const tab of terminals) {
        if (!terminalCloseHandler || !await terminalCloseHandler.canClose(tab.refId)) return;
      }
    } finally {
      checkingTerminals = false;
    }
  }
  const closingIds = new Set(closing.map(tab => tab.id));
  const index = state.tabs.findIndex(tab => closingIds.has(tab.id));
  if (index < 0) return;
  rememberClosed(state.tabs.filter(tab => closingIds.has(tab.id)));
  const tabs = state.tabs.filter(tab => !closingIds.has(tab.id));
  const splits = repairSplits(tabs, state.splits);
  const nextActive = tabs.find(tab => tab.id === keepActive)?.id
    ?? tabs.find(tab => tab.id === state.activeTabId)?.id
    ?? (state.closed ? null : tabs[Math.min(index, tabs.length - 1)]?.id ?? null);
  for (const id of closingIds) suppressedTabIds.add(id);
  if (!nextActive && !state.closed) {
    holdSync = true;
    const focus = closing.find(tab => tab.id === state.activeTabId);
    closedKey = currentResourceKey(getWorkspaceNav(), focus?.kind === "browser" ? focus.refId : null);
  }
  state = withSplits({ tabs, activeTabId: nextActive, closed: !nextActive, splits, split: findSplit(splits, nextActive) });
  emit();
  for (const tab of closing) releaseClosedTab(tab);
  if (nextActive) activateWorkspaceTab(nextActive);
}

export function closeAllWorkspaceTabs() {
  void closeTabs(state.tabs);
}

export function closeWorkspaceTab(tabIdValue: string) {
  const ids = new Set(splitTabIds(tabIdValue));
  void closeTabs(state.tabs.filter(tab => ids.has(tab.id)));
}

export function closeOtherWorkspaceTabs(tabIdValue: string) {
  const keep = new Set(splitTabIds(tabIdValue));
  void closeTabs(state.tabs.filter(tab => !keep.has(tab.id) && !tab.pinned), tabIdValue);
}

export function setWorkspaceTabPinned(tabIdValue: string, pinned: boolean) {
  const ids = new Set(splitTabIds(tabIdValue));
  const tabs = sortPinned(state.tabs.map((tab) => (
    ids.has(tab.id) ? { ...tab, pinned: pinned || undefined } : tab
  )));
  state = { ...state, tabs };
  emit();
}

export function setWorkspaceTabColor(tabIdValue: string, color: string | null) {
  const ids = new Set(splitTabIds(tabIdValue));
  state = {
    ...state,
    tabs: state.tabs.map((tab) => (
      ids.has(tab.id) ? { ...tab, color: color || undefined } : tab
    )),
  };
  emit();
}

export function setWorkspaceTabTitle(tabIdValue: string, title: string | null) {
  const nextTitle = title?.trim() || undefined;
  const ids = new Set(splitTabIds(tabIdValue));
  state = {
    ...state,
    tabs: state.tabs.map((tab) => (
      ids.has(tab.id) ? { ...tab, title: nextTitle } : tab
    )),
  };
  emit();
}

export function activateLastWorkspaceTab(kind?: WorkspaceTabKind) {
  const tabs = kind ? state.tabs.filter((tab) => tab.kind === kind) : state.tabs.filter((tab) => tab.kind !== "browser");
  const tab = [...tabs].reverse()[0];
  if (tab) activateWorkspaceTab(tab.id);
  return Boolean(tab);
}

export function workspaceSplitTabIds(split: WorkspaceSplit | null) {
  if (!split) return [];
  return [split.leftTabId, split.rightTabId];
}
