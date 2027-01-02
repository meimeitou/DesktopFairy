import { canOpenTerminal } from "./terminalSupport";
import { browserTabLabel, type BrowserState } from "./browser";
import type { ChatAttachment } from "./chatAttachments";
import type { AppSettings } from "./settings";
import type { ChatRailTopic, WorkspaceNavState } from "./workspaceNav";
import type { WorkspaceSplit, WorkspaceTab } from "./workspaceTabs";
import { matchTerminalTopic } from "./terminalPairing";

export interface WorkbenchMessage {
  topicId: string;
  text: string;
  attachments: ChatAttachment[];
  tabId?: string;
}

export const defaultWorkbench = { recent: true, shortcuts: true };

export type RecentKind = "chat" | "term" | "ssh" | "web" | "pi";
export interface Recent {
  key: string;
  kind: RecentKind;
  title: string;
  detail: string;
  topicId?: string;
  agentId?: string;
  tabId?: string;
  hostId?: string;
  url?: string;
  at: number;
  pinned?: boolean;
}

export function workbenchUrl(text: string): string | undefined {
  const raw = text.trim();
  if (/\s/.test(raw)) return;
  const candidate = /^https?:\/\//i.test(raw) ? raw
    : /^(?:(?:[\w-]+\.)+[a-z]{2,}|localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#]|$)/i.test(raw)
      ? "https://" + raw : "";
  if (!candidate) return;
  try {
    const url = new URL(candidate);
    if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) return;
    return url.href;
  } catch { return; }
}

export function workbenchGreeting(hour: number) {
  return hour < 5 ? "夜深了" : hour < 12 ? "早上好" : hour < 14 ? "中午好" : hour < 18 ? "下午好" : "晚上好";
}

export function recentTime(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return minutes + " 分钟前";
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (at >= today.getTime()) return Math.floor(minutes / 60) + " 小时前";
  today.setDate(today.getDate() - 1);
  if (at >= today.getTime()) return "昨天";
  return new Date(at).toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
}

type Catalog = Pick<AppSettings, "agents" | "sshHosts">;

export function topicRecent(topic: ChatRailTopic, settings: Catalog): Recent {
  const { name, agentId, updatedAt: at, terminalTabId: tabId, terminalBinding: binding } = topic;
  const base = { key: "chat:" + topic.id, topicId: topic.id, at };
  if (!tabId || (binding?.kind === "local" && !canOpenTerminal())) {
    const agent = settings.agents.find(item => item.id === agentId);
    return { ...base, kind: "chat", agentId, title: name || "新对话", detail: agent?.name || "智能体" };
  }
  const host = binding?.kind === "ssh" && settings.sshHosts.find(h => h.id === binding.hostId);
  const local = binding?.kind === "local";
  return {
    ...base, tabId, kind: local ? "term" : "ssh",
    title: name || (host && host.name) || (local ? "本机" : "主机对话"),
    detail: local ? "本机 · 终端" : host ? host.user + "@" + host.host
      : binding?.kind === "quick" ? binding.user + "@" + binding.host : "主机对话",
  };
}

export function tabRecent(tab: WorkspaceTab, nav: WorkspaceNavState, browser: BrowserState, settings: Catalog, splits: WorkspaceSplit[] = []): Recent | undefined {
  const { id: key, refId } = tab;
  const at = Date.now();
  if (tab.kind === "pi") return { key, kind: "pi", title: "Pi 插件", detail: "", at };
  if (tab.kind === "browser") {
    const web = browser.tabs.find(b => b.id === refId);
    if (!web) return;
    const url = workbenchUrl(web.url);
    return { key: url ? "web:" + url : key, kind: "web", title: tab.title || browserTabLabel(web), url, detail: "浏览器", at };
  }
  if (tab.kind !== "chat" && tab.kind !== "terminal") return;
  const topic = tab.kind === "chat" ? nav.chat.topics.find(t => t.id === refId)
    : matchTerminalTopic(refId, nav.chat.topics, { intent: "history", activeTopicId: nav.chat.activeTopicId, splits }).topic;
  if (topic) {
    const item = topicRecent(topic, settings);
    return { ...item, at, title: tab.title || item.title };
  }
  if (tab.kind !== "terminal") return;
  const group = nav.terminal.groups.find(g => g.items.some(i => i.tabId === refId));
  if (!group || group.kind === "quick") return;
  const local = group.kind === "local";
  const title = nav.terminal.sessions?.find(t => t.id === refId)?.title ?? group.items.find(i => i.tabId === refId)?.title;
  return {
    key: local ? "terminal:local" : "host:" + group.hostId, tabId: refId, hostId: group.hostId, at,
    kind: local ? "term" : "ssh", title: tab.title || title || group.label, detail: group.meta || "本机 · 终端",
  };
}

// The chat catalog remains authoritative. Store no message bodies, attachments,
// SSH connection parameters or browser credentials in the shortcut index.
export interface HistoryIndex {
  visits: Record<string, number>;
  pinned: string[];
  hidden: string[];
  shortcuts: Recent[];
}

const HISTORY_KEY = "df.workbench.recent.v1";
export function readHistory(): HistoryIndex {
  try {
    const data = JSON.parse(localStorage.getItem(HISTORY_KEY) || "null");
    if (data?.visits && Array.isArray(data.pinned) && Array.isArray(data.hidden) && Array.isArray(data.shortcuts)) {
      const shortcuts = data.shortcuts.filter((item: Recent) => item && typeof item.key === "string" &&
        typeof item.title === "string" && Number.isFinite(item.at) && !item.topicId &&
        (item.kind === "web" ? typeof item.url === "string" && workbenchUrl(item.url) === item.url :
          item.kind === "term" || (item.kind === "ssh" && typeof item.hostId === "string")));
      return { ...data, shortcuts };
    }
  } catch { /* unavailable local storage */ }
  return { visits: {}, pinned: [], hidden: [], shortcuts: [] };
}

export function writeHistory(index: HistoryIndex) {
  try {
    // A full URL with query parameters or a fragment is kept in memory only.
    const shortcuts = index.shortcuts.filter(i => i.kind !== "web" || !/[?#]/.test(i.url || ""));
    const persist = (key: string) => !key.startsWith("web:") || !/[?#]/.test(key);
    const visits = Object.fromEntries(Object.entries(index.visits).filter(([key]) => persist(key)));
    localStorage.setItem(HISTORY_KEY, JSON.stringify({ shortcuts, visits, pinned: index.pinned.filter(persist), hidden: index.hidden.filter(persist) }));
  } catch { /* recents still work in this window */ }
}

export function rememberVisit(index: HistoryIndex, item: Recent | { kind: "host"; key: string; at: number }): HistoryIndex {
  if (item.kind === "pi" || (item.kind === "web" && !item.url)) return index;
  const key = item.key;
  const visits = Object.fromEntries([[key, item.at], ...Object.entries(index.visits).filter(([id]) => id !== key).slice(0, 199)]);
  // Visiting a host page must not create or unhide an SSH shortcut.
  if (item.kind === "host") return { ...index, visits };
  let shortcuts = index.shortcuts.filter(i => i.key !== key && (!item.tabId || i.tabId !== item.tabId));
  if (!item.topicId) {
    const entry = item.kind === "ssh" ? { ...item, title: "SSH", detail: "SSH" } : item;
    shortcuts = [entry, ...shortcuts].slice(0, 60);
  }
  return { ...index, visits, shortcuts, hidden: index.hidden.filter(id => id !== key) };
}

export function listRecent(index: HistoryIndex, topics: ChatRailTopic[], settings: Catalog) {
  const chats = topics.filter(t => t.hasHistory || t.name || index.visits["chat:" + t.id]).map(t => topicRecent(t, settings));
  const shortcuts = index.shortcuts.flatMap(item => {
    if (item.kind === "term" && !canOpenTerminal()) return [];
    if (item.kind !== "ssh") return [item];
    const host = settings.sshHosts.find(h => h.id === item.hostId);
    return host ? [{ ...item, title: host.name || host.host, detail: host.user + "@" + host.host }] : [];
  });
  return [...chats, ...shortcuts].filter(item => !index.hidden.includes(item.key))
    .map(item => ({ ...item, pinned: index.pinned.includes(item.key), at: Math.max(item.at, index.visits[item.key] || 0) }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at);
}
