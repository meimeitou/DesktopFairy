import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureBoundTopic, insertTerminalSelection, listenForHostSplits, openBoundHostSession, openTerminalPair, workspaceTerminalTopic } from "./hostWorkspace";
import { setTerminalSession } from "./terminalSessionRegistry";
import { getWorkspaceNav, patchWorkspaceNav, publishChatRail } from "./workspaceNav";
import {
  activateWorkspaceTab, clearWorkspaceSplit, closeWorkspaceTab, getWorkspaceTabs, openWorkspaceTab, resetWorkspaceTabs,
} from "./workspaceTabs";

const first = { id: "a", name: "A", terminalTabId: "term", agentId: "one", updatedAt: 1, orderKey: 1 };
const branch = { ...first, id: "b", name: "B", agentId: "two" };
const other = { ...first, id: "other", terminalTabId: "elsewhere" };
const topics = [first, branch, other];
const original = getWorkspaceNav();
const invoke = vi.fn<() => Promise<{ topics: typeof topics }>>();
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const terminalTaskTopic = (id: string) => workspaceTerminalTopic(id, topics, "task");
let unsubscribe: () => void;

function select(activeTopicId: string | null) {
  publishChatRail({ ...getWorkspaceNav().chat, topics, activeTopicId, ready: true });
}

describe("terminal conversations and split restoration", () => {
  beforeEach(() => {
    resetWorkspaceTabs();
    invoke.mockReset().mockResolvedValue({ topics });
    vi.stubGlobal("window", Object.assign(new EventTarget(), { electronAPI: { invoke }, setTimeout, clearTimeout }));
    patchWorkspaceNav({
      surface: "terminal",
      terminal: {
        activeTabId: "term", topicStatus: {}, ready: true,
        groups: [{
          key: "local", kind: "local", label: "本机", meta: "", lastAt: 1,
          items: [{ key: "tab:term", kind: "terminal", title: "本机", tabId: "term" }],
        }],
      },
    });
    select("b");
    unsubscribe = listenForHostSplits();
  });

  afterEach(() => {
    unsubscribe();
    setTerminalSession("term", null);
    resetWorkspaceTabs();
    patchWorkspaceNav(original);
    vi.unstubAllGlobals();
  });

  it("restores the active branch from the terminal, then keeps its pairing despite a stale rail selection", async () => {
    openWorkspaceTab("terminal", "term");
    await settle();
    expect(getWorkspaceTabs().split).toEqual({ leftTabId: "chat:b", rightTabId: "terminal:term", focus: "right" });
    select("a");
    expect(terminalTaskTopic("term").topic?.id).toBe("b");
    expect(await ensureBoundTopic("term")).toEqual({ tabId: "term", topicId: "b" });
    expect(getWorkspaceTabs().activeTabId).toBe("chat:b");
    await openBoundHostSession("term", "left", "a");
    expect(getWorkspaceTabs().split?.leftTabId).toBe("chat:a");
    expect(getWorkspaceTabs().splits).toHaveLength(1);
  });

  it("never redirects a specific destination to a sibling when it was rebound", async () => {
    await expect(openBoundHostSession("term", "left", "other")).rejects.toThrow("绑定对话已变化");
    expect(getWorkspaceTabs().tabs).toEqual([]);
  });

  it("does not guess a branch for a task or automatic split, but allows explicit terminal browsing", async () => {
    select("other");
    openWorkspaceTab("terminal", "term");
    await settle();
    expect(getWorkspaceTabs().split).toBeNull();
    expect(terminalTaskTopic("term").topic).toBeUndefined();
    await expect(ensureBoundTopic("term")).rejects.toThrow("请先打开");
    expect(terminalTaskTopic("elsewhere").topic).toBe(other);
    await openBoundHostSession("term");
    expect(getWorkspaceTabs().split?.leftTabId).toBe("chat:a");
  });

  it("opens the clicked chat on the left and respects a manual separation from either tab", async () => {
    openWorkspaceTab("chat", "a");
    await settle();
    expect(getWorkspaceTabs().split).toEqual({ leftTabId: "chat:a", rightTabId: "terminal:term", focus: "left" });
    select("a");
    clearWorkspaceSplit();
    activateWorkspaceTab("terminal:term");
    activateWorkspaceTab("chat:a");
    await settle();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(getWorkspaceTabs().split).toBeNull();
    await openBoundHostSession("term", "left", "a");
    expect(getWorkspaceTabs().activeTabId).toBe("chat:a");
    expect(getWorkspaceTabs().split?.rightTabId).toBe("terminal:term");
  });

  it("preserves an independent pinned chat without mistaking it for a bound topic", async () => {
    openTerminalPair("term", "pinned");
    activateWorkspaceTab("terminal:term");
    await settle();
    expect(getWorkspaceTabs().split?.leftTabId).toBe("chat:pinned");
    expect(terminalTaskTopic("term").topic?.id).toBe("b");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not reopen a manually closed terminal from its chat", async () => {
    openTerminalPair("term", "b");
    clearWorkspaceSplit();
    closeWorkspaceTab("terminal:term");
    await settle();
    expect(getWorkspaceTabs().tabs.map(tab => tab.id)).toEqual(["chat:b"]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("cancels an outstanding auto-restore when the user closes the other pane or switches away and back", async () => {
    openWorkspaceTab("chat", "b", false);
    openWorkspaceTab("terminal", "term");
    closeWorkspaceTab("chat:b");
    openWorkspaceTab("host", "local");
    activateWorkspaceTab("terminal:term");
    await settle();
    expect(getWorkspaceTabs().split).toBeNull();
    expect(getWorkspaceTabs().tabs.map(tab => tab.id)).not.toContain("chat:b");
  });

  it("honors the newest of two explicit opens even when both started from the same tab", async () => {
    const previous = openBoundHostSession("term", "left", "a");
    const next = openBoundHostSession("term", "left", "b");
    expect(await previous).toBeUndefined();
    expect(await next).toEqual({ tabId: "term", topicId: "b" });
    expect(getWorkspaceTabs().activeTabId).toBe("chat:b");
  });

  it("routes selected text to the paired branch and never inserts into a newly selected chat", async () => {
    setTerminalSession("term", "s1");
    const selection = { tabId: "term", sessionId: "s1", text: "selected output" };
    const insert = vi.fn();
    window.addEventListener("chat:insert-input", e => insert((e as CustomEvent).detail));
    openTerminalPair("term", "a", "right");
    await insertTerminalSelection(selection);
    expect(insert).toHaveBeenCalledWith({ topicId: "a", text: selection.text });
    const pending = insertTerminalSelection(selection);
    openWorkspaceTab("chat", "new");
    await pending;
    expect(insert).toHaveBeenCalledTimes(1);
    expect(getWorkspaceTabs().activeTabId).toBe("chat:new");
  });

  it("rejects ambiguous or disconnected selections even if the rail still shows a single branch", async () => {
    setTerminalSession("term", "s1");
    const selection = { tabId: "term", sessionId: "s1", text: "selected output" };
    publishChatRail({ ...getWorkspaceNav().chat, topics: [first], activeTopicId: null });
    await expect(insertTerminalSelection(selection)).rejects.toThrow("请先打开");
    setTerminalSession("term", "s2");
    await expect(insertTerminalSelection(selection)).rejects.toThrow("原终端已断开");
    expect(getWorkspaceTabs().tabs).toEqual([]);
  });

  it("sends unbound selections only to a visible chat, never the last hidden branch", async () => {
    const pinned = { ...first, id: "pinned", terminalTabId: undefined };
    invoke.mockResolvedValue({ topics: [other, pinned] });
    publishChatRail({ ...getWorkspaceNav().chat, topics: [other, pinned], activeTopicId: "other" });
    setTerminalSession("term", "s1");
    const insert = vi.fn();
    window.addEventListener("chat:insert-input", e => insert((e as CustomEvent).detail));
    openTerminalPair("term", "pinned", "right");
    await insertTerminalSelection({ tabId: "term", sessionId: "s1", text: "sample" });
    expect(insert).toHaveBeenCalledWith({ topicId: "pinned", text: "sample" });
    expect(getWorkspaceTabs().activeTabId).toBe("chat:pinned");
    openWorkspaceTab("chat", "other");
    await insertTerminalSelection({ tabId: "term", sessionId: "s1", text: "stale" });
    expect(insert).toHaveBeenCalledTimes(1);
  });
});
