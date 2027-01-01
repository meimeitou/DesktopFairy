import { canOpenTerminal } from "./terminalSupport";
import { offlineTab, type Tab } from "../components/terminal/terminalSidebarGroups";
import { requireTopicCatalog, type ChatTopicsStore } from "./chatSession";
import { recoverTerminalDrafts } from "./terminalAgentRecovery";
import { matchTerminalTopic } from "./terminalPairing";
import type { TerminalRailSnapshot } from "./workspaceNav";
import type { WorkspaceTabsState } from "./workspaceTabs";

/** An incomplete snapshot can confirm presence, never absence. */
export function terminalInventory(rail: TerminalRailSnapshot) {
  const ids = new Set(rail.groups.flatMap(g => g.items.map(item => item.tabId).filter(Boolean)));
  const unresolved = new Set(rail.unresolvedTabIds);
  return {
    has: (id: string) => ids.has(id),
    // A just-selected shell can precede its group. It only protects its own tab.
    missing: (id: string) => rail.ready === true && rail.activeTabId !== id && !ids.has(id) && !unresolved.has(id),
  };
}

async function readHistory(): Promise<ChatTopicsStore | null> {
  try {
    return requireTopicCatalog(await window.electronAPI.invoke("chat:topics:list"));
  } catch {
    return null;
  }
}

type Snapshot = { workspace: WorkspaceTabsState; tabs: readonly Tab[]; activeTopicId: string | null };

/** One per mounted terminal page. Share the draft scan across overlapping history requests. */
export function createTerminalRecovery() {
  let request = 0;
  let restoredHistory = false;
  let scan: ReturnType<typeof recoverTerminalDrafts> | undefined;
  let retry: string[] | undefined;

  return async (snapshot: () => Snapshot) => {
    const current = ++request;
    const [store, drafts] = await Promise.all([
      readHistory(),
      scan ??= recoverTerminalDrafts(retry),
    ]);
    if (current !== request) return null;
    scan = undefined;
    // Do not expose a draft's direct reconnect action until we can rule out
    // a bound history for the same tab. Rescan deferred rows on the next read.
    retry = store ? drafts?.unresolved : undefined;

    // Take the snapshot after IPC: never replace an opened shell or recreate a dismissed pane.
    const { workspace, tabs, activeTopicId } = snapshot();
    const existing = new Set(tabs.map(tab => tab.id));
    const additions = new Map<string, Tab>();
    const pairing = { activeTopicId, splits: workspace.splits, intent: "browse" } as const;
    if (store && !restoredHistory) {
      restoredHistory = true;
      const history = store.topics.filter(topic => topic.terminalTabId && topic.hasHistory);
      for (const tab of workspace.tabs) {
        if (tab.kind !== "terminal" || existing.has(tab.refId)) continue;
        const { topic } = matchTerminalTopic(tab.refId, history, pairing);
        if (topic && (topic.terminalBinding?.kind !== "local" || canOpenTerminal())) additions.set(tab.refId, offlineTab(topic));
      }
    }

    // A draft can outlive its top tab. In that case the original terminal
    // binding still takes precedence over reconnecting directly from the draft.
    const awaiting: string[] = [];
    for (const tab of drafts?.tabs ?? []) {
      if (!store || existing.has(tab.id) || additions.has(tab.id)) continue;
      const { topic } = matchTerminalTopic(tab.id, store.topics, pairing);
      if (topic?.terminalBinding?.kind === "local" && !canOpenTerminal()) continue;
      additions.set(tab.id, topic ? offlineTab(topic) : tab);
      if (!topic) awaiting.push(tab.id);
    }
    const restored = [...additions.values()];
    const { activeTabId, split } = workspace;
    const selected = restored.find(tab => activeTabId === "terminal:" + tab.id)
      ?? restored.find(tab => [split?.leftTabId, split?.rightTabId].includes("terminal:" + tab.id))
      ?? restored[0];
    return {
      topics: store?.topics ?? null,
      restored, awaiting, selected: selected?.id,
      progress: { ready: !!store && !!drafts, unresolvedTabIds: drafts?.unresolved },
    };
  };
}
