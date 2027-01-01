import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSidebarGroups, type Tab } from "../components/terminal/terminalSidebarGroups";
import type { ChatTopic } from "./chatSession";
import { readTerminalAgentRecovery } from "./terminalAgentRecovery";
import { createTerminalRecovery } from "./terminalRecovery";
import { getWorkspaceNav, patchWorkspaceNav, type TerminalRailSnapshot } from "./workspaceNav";
import {
  bindWorkspaceSplit, closeWorkspaceTab, getWorkspaceTabs, openWorkspaceTab,
  resetWorkspaceTabs, setWorkspaceTabTitle, syncWorkspaceTabs,
} from "./workspaceTabs";

const original = getWorkspaceNav();
const browser = { tabs: [], activeTabId: null, paused: [] };
const topic: ChatTopic = {
  id: "chat", name: "工作记录", createdAt: 1, updatedAt: 1, orderKey: 1, agentId: "a", chatMode: "normal",
  terminalTabId: "shell", terminalBinding: { kind: "local" }, hasHistory: true,
};
const shell: Tab = { id: "shell", kind: "terminal", title: "本机" };
const draft: Tab = { id: "draft", kind: "terminal", title: "待处理", launchCommand: "do-not-run" };
const pair = { leftTabId: "chat:chat", rightTabId: "terminal:shell", focus: "left" };
const invoke = vi.fn<(channel: string, payload?: unknown) => Promise<unknown>>();
const storage = new Map<string, string>();
const snapshot = () => ({ workspace: getWorkspaceTabs(), tabs: [] as Tab[], activeTopicId: "chat" });
function seed(...tabs: Tab[]) {
  storage.set("df_pi_terminal_agent_recovery", JSON.stringify(tabs.map(tab => ({ tab }))));
}
function sync(progress: Pick<TerminalRailSnapshot, "ready" | "unresolvedTabIds">, tabs: Tab[], topics = [topic], chatReady = true) {
  syncWorkspaceTabs({
    ...original,
    surface: "chat",
    chat: { ...original.chat, ready: chatReady, topics, activeTopicId: topics[0]?.id ?? null },
    terminal: {
      ...progress, groups: buildSidebarGroups(tabs, topics, [], {}), activeTabId: tabs[0]?.id ?? "", topicStatus: {},
    },
  }, browser);
}

describe("terminal startup recovery", () => {
  beforeEach(() => {
    storage.clear();
    invoke.mockReset();
    vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
    vi.stubGlobal("window", Object.assign(new EventTarget(), { electronAPI: { invoke } }));
    resetWorkspaceTabs();
    openWorkspaceTab("chat", topic.id, false);
    openWorkspaceTab("terminal", shell.id, false);
    bindWorkspaceSplit(pair.leftTabId, pair.rightTabId, "left");
    setWorkspaceTabTitle(pair.rightTabId, "我的分屏");
  });

  afterEach(() => {
    resetWorkspaceTabs();
    patchWorkspaceNav(original);
    vi.unstubAllGlobals();
  });

  it("skips local panes and drafts on Windows without discarding conversations or SSH recovery", async () => {
    vi.stubGlobal("window", Object.assign(new EventTarget(), { electronAPI: { invoke, isWindows: true } }));
    const sshTopic: ChatTopic = { ...topic, id: "remote", terminalTabId: "remote-tab",
      terminalBinding: { kind: "ssh", hostId: "dev", hostName: "Dev", hostFingerprint: "u@host:22" } };
    seed(draft);
    openWorkspaceTab("terminal", "remote-tab", false);
    invoke.mockResolvedValueOnce({ topics: [topic, sshTopic] });
    const result = await createTerminalRecovery()(snapshot);
    expect(result.restored).toMatchObject([{ id: "remote-tab", kind: "ssh", offline: true }]);
    expect(result.topics.map(t => t.id)).toContain(topic.id);
    expect(readTerminalAgentRecovery().map(r => r.tab.id)).toContain(draft.id);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(buildSidebarGroups([], [topic], [], {})).toEqual([]);
    sync(result.progress, result.restored, result.topics);
    expect(getWorkspaceTabs().tabs.map(t => t.id)).not.toContain(pair.rightTabId);
    expect(getWorkspaceTabs().tabs.map(t => t.id)).toContain(pair.leftTabId);
  });

  it("retains both sides and tab metadata through partial rails, failed reads and a successful retry", async () => {
    const recover = createTerminalRecovery();
    const live = { ...shell, id: "new" };
    sync({ ready: false }, [live], [], false);
    expect(getWorkspaceTabs().split).toEqual(pair);
    invoke.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce({ topics: null })
      .mockResolvedValueOnce({ topics: [topic] });
    for (let i = 0; i < 2; i++) {
      const result = await recover(snapshot);
      expect(result.topics).toBeNull();
      sync(result.progress, [live]);
      expect(JSON.parse(storage.get("df.workspace.tabs")!).split).toEqual(pair);
      expect(getWorkspaceTabs().tabs.find(t => t.id === pair.rightTabId)?.title).toBe("我的分屏");
    }
    const result = await recover(snapshot);
    expect(result.restored).toMatchObject([{ id: "shell", offline: true }]);
    sync(result.progress, [...result.restored, live]);
    expect(getWorkspaceTabs().split).toEqual(pair);
  });

  it("cleans stale terminals and bound chats after a confirmed empty history, not on an active id alone", async () => {
    sync({ ready: false }, [draft]);
    expect(getWorkspaceTabs().split).toEqual(pair);
    invoke.mockResolvedValue({ topics: [] });
    const result = await createTerminalRecovery()(snapshot);
    expect(result.progress.ready).toBe(true);
    sync(result.progress, []);
    expect(getWorkspaceTabs().tabs).toEqual([]);
    expect(getWorkspaceTabs().split).toBeNull();
  });

  it.each(["history", "queue"])("merges the same offline panes with a slow %s and keeps the paired branch", async slow => {
    seed(shell, draft);
    const history = { topics: [{ ...topic, id: "sibling", name: "其他分支" }, topic] };
    const queue = { items: [{ status: "pending" }] };
    let release: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    invoke.mockImplementation(async channel => {
      if (channel === "chat:session:load") return { messages: [] };
      if (channel === "chat:topics:list") {
        if (slow === "history") await gate;
        return history;
      }
      if (slow === "queue") await gate;
      return queue;
    });
    const recover = createTerminalRecovery();
    const pending = recover(() => ({ ...snapshot(), activeTopicId: "sibling" }));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("ai:stream_inputs", { topicId: "terminal:shell" }));
    release();
    const result = await pending;
    expect(result.restored).toEqual([
      { id: "shell", title: topic.name, kind: "terminal", offline: true },
      { id: "draft", title: draft.title, kind: "terminal" },
    ]);
    expect(result.awaiting).toEqual(["draft"]);
    expect(result.selected).toBe("shell");
    expect((await recover(snapshot)).restored).toEqual([]);
    expect(invoke.mock.calls.filter(([name]) => name === "chat:session:load")).toHaveLength(2);
  });

  it("waits for the binding before offering to reconnect a recovered draft", async () => {
    seed(shell, draft);
    let unavailable = true;
    invoke.mockImplementation(async channel => {
      if (channel === "chat:session:load") return { messages: [], draftInput: "pending" };
      if (channel === "ai:stream_inputs") return { items: [] };
      if (unavailable) throw Error("history unavailable");
      return { topics: [topic] };
    });
    const recover = createTerminalRecovery();
    const failed = await recover(snapshot);
    expect(failed.progress.ready).toBe(false);
    expect(failed.restored).toEqual([]);
    expect(failed.awaiting).toEqual([]);
    unavailable = false;
    const retried = await recover(snapshot);
    expect(retried.restored).toMatchObject([{ id: "shell", offline: true }, { id: "draft" }]);
    expect(retried.awaiting).toEqual(["draft"]);
  });

  it("preserves a skill-only draft and its host checks even without a persisted workspace tab", async () => {
    resetWorkspaceTabs();
    seed(shell);
    invoke.mockResolvedValueOnce({ topics: [topic] })
      .mockResolvedValueOnce({ messages: [], draftSelectedSkillIds: ["inspect"] })
      .mockResolvedValueOnce({ items: [] });
    const result = await createTerminalRecovery()(snapshot);
    expect(result.restored).toMatchObject([{ id: "shell", offline: true }]);
    expect(result.awaiting).toEqual([]);
    expect(readTerminalAgentRecovery()).toHaveLength(1);
  });

  it("protects only unreadable drafts, then forgets an empty draft on successful retry", async () => {
    seed(draft);
    openWorkspaceTab("terminal", draft.id, false);
    const recover = createTerminalRecovery();
    invoke.mockImplementation(async channel => {
      if (channel === "chat:topics:list") return { topics: [] };
      if (channel === "chat:session:load") return { messages: [] };
      throw Error("queue unavailable");
    });
    const failed = await recover(snapshot);
    sync(failed.progress, []);
    expect(getWorkspaceTabs().tabs.map(t => t.id)).toEqual(["terminal:draft"]);
    expect(readTerminalAgentRecovery()).toHaveLength(1);
    invoke.mockResolvedValueOnce({ topics: [] }).mockResolvedValueOnce({ messages: [] }).mockResolvedValueOnce({ items: [] });
    const retried = await recover(snapshot);
    sync(retried.progress, []);
    expect(getWorkspaceTabs().tabs).toEqual([]);
    expect(readTerminalAgentRecovery()).toEqual([]);
  });

  it("does not treat an unreadable recovery index as an empty one", async () => {
    storage.set("df_pi_terminal_agent_recovery", "{");
    invoke.mockResolvedValue({ topics: [] });
    const recover = createTerminalRecovery();
    sync((await recover(snapshot)).progress, []);
    expect(getWorkspaceTabs().split).toEqual(pair);
    seed();
    sync((await recover(snapshot)).progress, []);
    expect(getWorkspaceTabs().tabs).toEqual([]);
  });

  it("ignores a late list and never restores over a live shell or a dismissed split", async () => {
    let release: (value: unknown) => void;
    invoke.mockReturnValueOnce(new Promise(resolve => { release = resolve; })).mockResolvedValue({ topics: [topic] });
    const recover = createTerminalRecovery();
    const stale = recover(snapshot);
    const current = await recover(() => ({ ...snapshot(), tabs: [shell] }));
    expect(current.restored).toEqual([]);
    release({ topics: [] });
    expect(await stale).toBeNull();
    const reopen = createTerminalRecovery()(snapshot);
    closeWorkspaceTab(pair.leftTabId);
    expect((await reopen).restored).toEqual([]);
  });
});
