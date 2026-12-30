import { beforeEach, describe, expect, it } from "vitest";
import { resetWorkspaceTabs, openWorkspaceTab, syncWorkspaceTabs, getWorkspaceTabs, activateWorkspaceTab } from "./workspaceTabs";

const emptyBrowser = { tabs: [], activeTabId: null, paused: [] };

function nav(surface: "chat" | "terminal", activeTopicId: string | null, ids: string[], terminalActiveTabId = "") {
  return {
    surface,
    lastContentSurface: surface,
    split: false,
    settingsOpen: false,
    railCollapsed: false,
    chat: {
      topics: ids.map((id, i) => ({ id, name: "", agentId: "a1", updatedAt: i, orderKey: i })),
      activeTopicId,
      loadingTopicIds: [],
      awaitingTopicIds: [],
      ready: true,
    },
    terminal: { groups: [], activeTabId: terminalActiveTabId, topicStatus: {}, ready: true },
    knowledgeId: null,
  };
}

describe("repro2", () => {
  beforeEach(() => resetWorkspaceTabs());

  it("creating a new chat from a terminal-focused session switches to the new chat tab", () => {
    syncWorkspaceTabs(nav("chat", "t1", ["t1"]), emptyBrowser);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t1");

    openWorkspaceTab("terminal", "term-1");
    activateWorkspaceTab("terminal:term-1");
    syncWorkspaceTabs(nav("terminal", "t1", ["t1"], "term-1"), emptyBrowser);
    expect(getWorkspaceTabs().activeTabId).toBe("terminal:term-1");

    openWorkspaceTab("chat", "t2");
    syncWorkspaceTabs(nav("terminal", "t1", ["t1", "t2"], "term-1"), emptyBrowser);
    syncWorkspaceTabs(nav("chat", "t2", ["t1", "t2"], "term-1"), emptyBrowser);

    expect(getWorkspaceTabs().activeTabId).toBe("chat:t2");
  });
});
