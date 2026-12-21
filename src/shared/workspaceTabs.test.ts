import { beforeEach, describe, expect, it } from "vitest";
import { getWorkspaceNav, patchWorkspaceNav, publishChatRail } from "./workspaceNav";
import {
  activateWorkspaceTab,
  closeOtherWorkspaceTabs,
  closeWorkspaceTab,
  getWorkspaceTabs,
  moveWorkspaceTab,
  openWorkspaceTab,
  reorderWorkspaceTabs,
  resetWorkspaceTabs,
  showChatDraft,
  setWorkspaceTabColor,
  setWorkspaceTabPinned,
  bindWorkspaceSplit,
  clearWorkspaceSplit,
  mergeWorkspaceTabOntoPage,
  pageDropSide,
  splitWorkspaceTab,
  syncWorkspaceTabs,
  tabDropIndex,
  tabDropIndicator,
  workspaceTabGroups,
} from "./workspaceTabs";

const emptyBrowser = { tabs: [], activeTabId: null, paused: [] };

describe("workspaceTabs", () => {
  beforeEach(() => {
    resetWorkspaceTabs();
    patchWorkspaceNav({
      surface: "chat",
      knowledgeId: null,
    });
    publishChatRail({
      topics: [
        { id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 },
        { id: "t2", name: "新对话", agentId: "a1", updatedAt: 2, orderKey: 2 },
      ],
      activeTopicId: "t1",
      loadingTopicIds: [],
      awaitingTopicIds: [],
    });
  });

  it("adds a tab instead of replacing the first one", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("chat", "t2");
    expect(getWorkspaceTabs().tabs.map((tab) => tab.refId)).toEqual(["t1", "t2"]);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t2");
  });

  it("focuses an already open tab", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("chat", "t2");
    openWorkspaceTab("chat", "t1");
    expect(getWorkspaceTabs().tabs).toHaveLength(2);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t1");
  });

  it("opens a new tab when the active chat topic changes", () => {
    syncWorkspaceTabs(
      {
        surface: "chat",
        lastContentSurface: "chat",
        split: false,
        settingsOpen: false,
        railCollapsed: false,
        chat: {
          topics: [
            { id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 },
            { id: "t2", name: "新对话", agentId: "a1", updatedAt: 2, orderKey: 2 },
          ],
          activeTopicId: "t1",
          loadingTopicIds: [],
          awaitingTopicIds: [],
        },
        terminal: { groups: [], activeTabId: "", topicStatus: {} },
        knowledgeId: null,
      },
      emptyBrowser,
    );
    syncWorkspaceTabs(
      {
        surface: "chat",
        lastContentSurface: "chat",
        split: false,
        settingsOpen: false,
        railCollapsed: false,
        chat: {
          topics: [
            { id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 },
            { id: "t2", name: "新对话", agentId: "a1", updatedAt: 2, orderKey: 2 },
          ],
          activeTopicId: "t2",
          loadingTopicIds: [],
          awaitingTopicIds: [],
        },
        terminal: { groups: [], activeTabId: "", topicStatus: {} },
        knowledgeId: null,
      },
      emptyBrowser,
    );
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1", "chat:t2"]);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t2");
  });

  it("closes a tab and keeps the remaining ones", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    closeWorkspaceTab("terminal:term-1");
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1"]);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t1");
  });

  it("does not reopen a closed chat tab while nav still points at it", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("chat", "t2");
    publishChatRail({
      topics: [
        { id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 },
        { id: "t2", name: "新对话", agentId: "a1", updatedAt: 2, orderKey: 2 },
      ],
      activeTopicId: "t2",
      loadingTopicIds: [],
      awaitingTopicIds: [],
      ready: true,
    });
    closeWorkspaceTab("chat:t2");
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1"]);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t1");
    syncWorkspaceTabs(
      {
        surface: "chat",
        lastContentSurface: "chat",
        split: false,
        settingsOpen: false,
        railCollapsed: false,
        chat: {
          topics: [
            { id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 },
            { id: "t2", name: "新对话", agentId: "a1", updatedAt: 2, orderKey: 2 },
          ],
          activeTopicId: "t2",
          loadingTopicIds: [],
          awaitingTopicIds: [],
          ready: true,
        },
        terminal: { groups: [], activeTabId: "", topicStatus: {} },
        knowledgeId: null,
      },
      emptyBrowser,
    );
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1"]);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t1");
    openWorkspaceTab("chat", "t2");
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1", "chat:t2"]);
  });

  it("does not keep knowledge as a workspace tab", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("knowledge", "vault-1");
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1", "knowledge:vault-1"]);
    syncWorkspaceTabs(
      {
        surface: "chat",
        lastContentSurface: "chat",
        split: false,
        settingsOpen: false,
        railCollapsed: false,
        chat: {
          topics: [{ id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 }],
          activeTopicId: "t1",
          loadingTopicIds: [],
          awaitingTopicIds: [],
          ready: true,
        },
        terminal: { groups: [], activeTabId: "", topicStatus: {} },
        knowledgeId: null,
      },
      emptyBrowser,
    );
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1"]);
  });

  it("reorders tabs and keeps that order across sync", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("chat", "t2");
    reorderWorkspaceTabs("chat:t2", 0);
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t2", "chat:t1"]);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t2");
    syncWorkspaceTabs(
      {
        surface: "chat",
        lastContentSurface: "chat",
        split: false,
        settingsOpen: false,
        railCollapsed: false,
        chat: {
          topics: [
            { id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 },
            { id: "t2", name: "新对话", agentId: "a1", updatedAt: 2, orderKey: 2 },
          ],
          activeTopicId: "t2",
          loadingTopicIds: [],
          awaitingTopicIds: [],
          ready: true,
        },
        terminal: { groups: [], activeTabId: "", topicStatus: {} },
        knowledgeId: null,
      },
      emptyBrowser,
    );
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t2", "chat:t1"]);
  });

  it("computes the drop index from tab midpoints", () => {
    const tabs = [
      { id: "a", left: 0, width: 80 },
      { id: "b", left: 84, width: 80 },
      { id: "c", left: 168, width: 80 },
    ];
    expect(tabDropIndex(tabs, "a", 10)).toBe(0);
    expect(tabDropIndex(tabs, "a", 130)).toBe(1);
    expect(tabDropIndex(tabs, "a", 250)).toBe(2);
    expect(moveWorkspaceTab(
      [
        { id: "a", kind: "chat", refId: "a" },
        { id: "b", kind: "chat", refId: "b" },
        { id: "c", kind: "chat", refId: "c" },
      ],
      "a",
      2,
    ).map((tab) => tab.id)).toEqual(["b", "c", "a"]);
    expect(tabDropIndicator(tabs, "a", 0)).toEqual({ id: "b", side: "left" });
    expect(tabDropIndicator(tabs, "a", 1)).toEqual({ id: "c", side: "left" });
    expect(tabDropIndicator(tabs, "a", 2)).toEqual({ id: "c", side: "right" });
    expect(tabDropIndicator(tabs, "b", 0)).toEqual({ id: "a", side: "left" });
    expect(pageDropSide({ left: 100, width: 200 }, 150)).toBe("left");
    expect(pageDropSide({ left: 100, width: 200 }, 199)).toBe("left");
    expect(pageDropSide({ left: 100, width: 200 }, 200)).toBe("right");
  });

  it("merges a dragged tab onto the left or right of another page", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("chat", "t2");
    expect(mergeWorkspaceTabOntoPage("chat:t2", "chat:t1", "right")).toBe(true);
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t1",
      rightTabId: "chat:t2",
      focus: "right",
    });
    expect(workspaceTabGroups().map((group) => group.id)).toEqual(["chat:t1"]);
    clearWorkspaceSplit();
    expect(mergeWorkspaceTabOntoPage("chat:t2", "chat:t1", "left")).toBe(true);
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t2",
      rightTabId: "chat:t1",
      focus: "left",
    });
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t2", "chat:t1"]);
  });

  it("refuses to merge a tab onto its own page or a tab that is already paired", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("chat", "t2");
    openWorkspaceTab("terminal", "term-1");
    expect(mergeWorkspaceTabOntoPage("chat:t1", "chat:t1", "left")).toBe(false);
    splitWorkspaceTab("terminal:term-1", "right");
    expect(mergeWorkspaceTabOntoPage("terminal:term-1", "chat:t1", "left")).toBe(false);
    expect(mergeWorkspaceTabOntoPage("chat:t2", "chat:t1", "right")).toBe(false);
    expect(getWorkspaceTabs().splits).toEqual([
      { leftTabId: "chat:t2", rightTabId: "terminal:term-1", focus: "right" },
    ]);
  });

  it("replaces one side of a split and keeps other pairs", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    openWorkspaceTab("chat", "t2");
    openWorkspaceTab("terminal", "term-2");
    bindWorkspaceSplit("chat:t1", "terminal:term-1", "left");
    bindWorkspaceSplit("chat:t2", "terminal:term-2", "left");
    expect(mergeWorkspaceTabOntoPage("terminal:term-2", "chat:t1", "right")).toBe(false);
    openWorkspaceTab("chat", "t3");
    expect(mergeWorkspaceTabOntoPage("chat:t3", "terminal:term-1", "left")).toBe(true);
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t3",
      rightTabId: "terminal:term-1",
      focus: "left",
    });
    expect(getWorkspaceTabs().splits).toEqual([
      { leftTabId: "chat:t2", rightTabId: "terminal:term-2", focus: "left" },
      { leftTabId: "chat:t3", rightTabId: "terminal:term-1", focus: "left" },
    ]);
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toContain("chat:t1");
  });

  it("drops the last chat tab after the conversation list is loaded empty", () => {
    openWorkspaceTab("chat", "t1");
    syncWorkspaceTabs(
      {
        surface: "chat",
        lastContentSurface: "chat",
        split: false,
        settingsOpen: false,
        railCollapsed: false,
        chat: {
          topics: [],
          activeTopicId: null,
          loadingTopicIds: [],
          awaitingTopicIds: [],
          ready: true,
        },
        terminal: { groups: [], activeTabId: "", topicStatus: {} },
        knowledgeId: null,
      },
      emptyBrowser,
    );
    expect(getWorkspaceTabs().tabs).toEqual([]);
    expect(getWorkspaceTabs().activeTabId).toBeNull();
  });

  it("binds two opened tabs into a left-right split", () => {
    openWorkspaceTab("terminal", "term-1", false);
    openWorkspaceTab("chat", "t1", false);
    expect(bindWorkspaceSplit("terminal:term-1", "chat:t1", "right")).toBe(true);
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "terminal:term-1",
      rightTabId: "chat:t1",
      focus: "right",
    });
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t1");
  });

  it("moves a tab into a left or right split", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("chat", "t2");
    expect(splitWorkspaceTab("chat:t2", "right")).toBe(true);
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t1",
      rightTabId: "chat:t2",
      focus: "right",
    });
    expect(splitWorkspaceTab("chat:t1", "left")).toBe(true);
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t1",
      rightTabId: "chat:t2",
      focus: "left",
    });
  });

  it("keeps both split panes when focusing a tab already in the split", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    splitWorkspaceTab("terminal:term-1", "right");
    activateWorkspaceTab("chat:t1");
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t1",
      rightTabId: "terminal:term-1",
      focus: "left",
    });
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t1");
  });

  it("keeps the bound split when activating an unbound tab", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    splitWorkspaceTab("terminal:term-1", "right");
    activateWorkspaceTab("chat:t1");
    openWorkspaceTab("chat", "t2");
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t1",
      rightTabId: "terminal:term-1",
      focus: "left",
    });
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t2");
    activateWorkspaceTab("terminal:term-1");
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t1",
      rightTabId: "terminal:term-1",
      focus: "right",
    });
  });

  it("groups a split pair into one visible tab", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    splitWorkspaceTab("terminal:term-1", "right");
    openWorkspaceTab("chat", "t2");
    expect(workspaceTabGroups().map((group) => group.id)).toEqual(["chat:t1", "chat:t2"]);
    expect(workspaceTabGroups()[0]).toMatchObject({
      id: "chat:t1",
      split: true,
    });
    expect(workspaceTabGroups()[0]?.tabs.map((tab) => tab.id)).toEqual(["chat:t1", "terminal:term-1"]);
  });

  it("closes both sides of a split tab together", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    splitWorkspaceTab("terminal:term-1", "right");
    openWorkspaceTab("chat", "t2");
    closeWorkspaceTab("chat:t1");
    expect(getWorkspaceTabs().split).toBeNull();
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t2"]);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t2");
  });

  it("pins a tab to the front and keeps its color", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("chat", "t2");
    setWorkspaceTabPinned("chat:t2", true);
    setWorkspaceTabColor("chat:t2", "#3b82f6");
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t2", "chat:t1"]);
    expect(getWorkspaceTabs().tabs[0]?.color).toBe("#3b82f6");
  });

  it("keeps an unbound tab selected while nav still points at the bound chat", () => {
    const boundNav = {
      surface: "chat" as const,
      lastContentSurface: "chat" as const,
      split: true,
      settingsOpen: false,
      railCollapsed: false,
      chat: {
        topics: [
          { id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 },
          { id: "t2", name: "新对话", agentId: "a1", updatedAt: 2, orderKey: 2 },
        ],
        activeTopicId: "t1",
        loadingTopicIds: [],
        awaitingTopicIds: [],
        ready: true,
      },
      terminal: {
        groups: [{
          key: "local",
          kind: "local" as const,
          label: "本机",
          meta: "",
          lastAt: 1,
          items: [{ key: "tab:term-1", kind: "terminal" as const, title: "本机", tabId: "term-1" }],
        }],
        activeTabId: "term-1",
        topicStatus: {},
        ready: true,
      },
      knowledgeId: null,
    };
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    splitWorkspaceTab("terminal:term-1", "right");
    syncWorkspaceTabs(boundNav, emptyBrowser);
    openWorkspaceTab("chat", "t2");
    activateWorkspaceTab("chat:t2");
    syncWorkspaceTabs(boundNav, emptyBrowser);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t2");
    expect(getWorkspaceTabs().splits).toEqual([
      { leftTabId: "chat:t1", rightTabId: "terminal:term-1", focus: "left" },
    ]);
  });

  it("shows a newly selected chat tab on its own and keeps the bound split", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    splitWorkspaceTab("terminal:term-1", "right");
    syncWorkspaceTabs(
      {
        surface: "chat",
        lastContentSurface: "chat",
        split: true,
        settingsOpen: false,
        railCollapsed: false,
        chat: {
          topics: [
            { id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 },
            { id: "t2", name: "新对话", agentId: "a1", updatedAt: 2, orderKey: 2 },
          ],
          activeTopicId: "t2",
          loadingTopicIds: [],
          awaitingTopicIds: [],
          ready: true,
        },
        terminal: { groups: [], activeTabId: "", topicStatus: {} },
        knowledgeId: null,
      },
      emptyBrowser,
    );
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toContain("chat:t2");
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t1",
      rightTabId: "terminal:term-1",
      focus: "right",
    });
    expect(getWorkspaceTabs().activeTabId).toBe("chat:t2");
  });

  it("drops a bound chat tab after its terminal session is gone", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("chat", "bound-1");
    openWorkspaceTab("terminal", "term-live");
    syncWorkspaceTabs(
      {
        surface: "chat",
        lastContentSurface: "chat",
        split: false,
        settingsOpen: false,
        railCollapsed: false,
        chat: {
          topics: [
            { id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 },
            { id: "bound-1", name: "本机", agentId: "a1", updatedAt: 2, orderKey: 2, terminalTabId: "term-gone" },
            { id: "bound-live", name: "本机", agentId: "a1", updatedAt: 3, orderKey: 3, terminalTabId: "term-live" },
          ],
          activeTopicId: "t1",
          loadingTopicIds: [],
          awaitingTopicIds: [],
          ready: true,
        },
        terminal: {
          groups: [{
            key: "local",
            kind: "local",
            label: "本机",
            meta: "",
            lastAt: 1,
            items: [{ key: "tab:term-live", kind: "terminal", title: "本机", tabId: "term-live" }],
          }],
          activeTabId: "term-live",
          topicStatus: {},
          ready: true,
        },
        knowledgeId: null,
      },
      emptyBrowser,
    );
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1", "terminal:term-live", "chat:bound-live"]);
  });

  it("shows a chat draft without keeping the previous tab selected", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    bindWorkspaceSplit("terminal:term-1", "chat:t1", "right");
    showChatDraft();
    expect(getWorkspaceTabs().activeTabId).toBeNull();
    expect(getWorkspaceTabs().split).toBeNull();
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1", "terminal:term-1"]);
    syncWorkspaceTabs(
      {
        surface: "chat",
        lastContentSurface: "chat",
        split: false,
        settingsOpen: false,
        railCollapsed: false,
        chat: {
          topics: [{ id: "t1", name: "旧对话", agentId: "a1", updatedAt: 1, orderKey: 1 }],
          activeTopicId: null,
          loadingTopicIds: [],
          awaitingTopicIds: [],
          ready: true,
        },
        terminal: {
          groups: [{
            key: "local",
            kind: "local",
            label: "本机",
            meta: "",
            lastAt: 1,
            items: [{ key: "tab:term-1", kind: "terminal", title: "本机", tabId: "term-1" }],
          }],
          activeTabId: "term-1",
          topicStatus: {},
          ready: true,
        },
        knowledgeId: null,
      },
      emptyBrowser,
    );
    expect(getWorkspaceTabs().activeTabId).toBeNull();
    expect(getWorkspaceTabs().split).toBeNull();
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1", "terminal:term-1"]);
  });

  it("closes other unpinned tabs", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("chat", "t2");
    openWorkspaceTab("terminal", "term-1");
    setWorkspaceTabPinned("chat:t1", true);
    closeOtherWorkspaceTabs("chat:t2");
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1", "chat:t2"]);
  });

  it("keeps the new host split while chat still reports the previous topic after terminal focus", () => {
    const nav = getWorkspaceNav();
    const terminal = {
      activeTabId: "term-2",
      topicStatus: {},
      groups: [{
        key: "local", kind: "local" as const, label: "本机", meta: "", lastAt: 1,
        items: ["term-1", "term-2"].map((id) => ({
          key: `tab:${id}`, kind: "terminal" as const, title: id, tabId: id,
        })),
      }],
    };
    openWorkspaceTab("chat", "t1", false);
    openWorkspaceTab("terminal", "term-1", false);
    bindWorkspaceSplit("chat:t1", "terminal:term-1", "right");
    syncWorkspaceTabs({ ...nav, surface: "terminal", terminal }, emptyBrowser);

    openWorkspaceTab("terminal", "term-2", false);
    openWorkspaceTab("chat", "t2", false);
    bindWorkspaceSplit("chat:t2", "terminal:term-2", "left");
    for (const activeTopicId of ["t1", "t2"]) {
      syncWorkspaceTabs({ ...nav, terminal, chat: { ...nav.chat, activeTopicId } }, emptyBrowser);
      expect(getWorkspaceTabs().activeTabId).toBe("chat:t2");
    }
  });

  it("keeps earlier host bindings when another pair is bound", () => {
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    bindWorkspaceSplit("chat:t1", "terminal:term-1", "left");
    openWorkspaceTab("chat", "t2");
    openWorkspaceTab("terminal", "term-2");
    bindWorkspaceSplit("chat:t2", "terminal:term-2", "left");
    expect(getWorkspaceTabs().splits).toEqual([
      { leftTabId: "chat:t1", rightTabId: "terminal:term-1", focus: "left" },
      { leftTabId: "chat:t2", rightTabId: "terminal:term-2", focus: "left" },
    ]);
    expect(workspaceTabGroups().map((group) => group.id)).toEqual(["chat:t1", "chat:t2"]);
    activateWorkspaceTab("chat:t1");
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t1",
      rightTabId: "terminal:term-1",
      focus: "left",
    });
    expect(getWorkspaceTabs().splits).toHaveLength(2);
  });

  it("keeps both split tabs when closing other tabs", () => {
    openWorkspaceTab("chat", "t2");
    openWorkspaceTab("chat", "t1");
    openWorkspaceTab("terminal", "term-1");
    splitWorkspaceTab("terminal:term-1", "right");
    closeOtherWorkspaceTabs("chat:t1");
    expect(getWorkspaceTabs().tabs.map((tab) => tab.id)).toEqual(["chat:t1", "terminal:term-1"]);
    expect(getWorkspaceTabs().split).toEqual({
      leftTabId: "chat:t1",
      rightTabId: "terminal:term-1",
      focus: "left",
    });
  });
});
