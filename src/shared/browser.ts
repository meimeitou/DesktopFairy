export interface BrowserTab {
  id: string;
  generation?: number;
  resetReason?: string;
  url: string;
  title: string;
  ready: boolean;
  pending: boolean;
  control: { topicId: string; requestId: string; topicName: string; action: string } | null;
}
export interface BrowserPausedTask {
  topicId: string;
  requestId: string;
  tabId: string;
}
export interface BrowserState {
  instanceId?: string;
  revision?: number;
  lastReset?: { reason: string; at: number; tabId?: string } | null;
  tabs: BrowserTab[];
  activeTabId: string | null;
  paused: BrowserPausedTask[];
}

export function browserTabLabel(tab: Pick<BrowserTab, "title" | "url">): string {
  const title = tab.title?.trim() || "";
  if (title && title !== "新标签页" && title !== "about:blank" && title !== tab.url) return title;
  if (!tab.url || tab.url === "about:blank") return "新标签页";
  try {
    return new URL(tab.url).hostname || "新标签页";
  } catch {
    return "新标签页";
  }
}
