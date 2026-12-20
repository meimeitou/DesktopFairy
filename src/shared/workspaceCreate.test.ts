import { describe, expect, it } from "vitest";
import { activeChatAgentId, activeHostGroup, workspaceTabTitle } from "./workspaceCreate";
import type { WorkspaceNavState } from "./workspaceNav";

const nav = (patch: Partial<WorkspaceNavState> = {}): WorkspaceNavState => ({
  surface: "chat",
  lastContentSurface: "chat",
  split: false,
  settingsOpen: false,
  railCollapsed: false,
  chat: {
    topics: [{ id: "t1", name: "远程桌面", agentId: "a1", updatedAt: 1, orderKey: 1 }],
    activeTopicId: "t1",
    loadingTopicIds: [],
    awaitingTopicIds: [],
  },
  terminal: { groups: [], activeTabId: "", topicStatus: {} },
  knowledgeId: null,
  ...patch,
});

describe("workspaceCreate", () => {
  it("prefers the active topic agent", () => {
    expect(activeChatAgentId(nav(), "fallback")).toBe("a1");
    expect(activeChatAgentId(nav({ chat: { ...nav().chat, activeTopicId: null } }), "fallback")).toBe("fallback");
  });

  it("finds the host that owns the active terminal tab", () => {
    const groups = [{
      key: "local",
      kind: "local" as const,
      label: "本机",
      meta: "",
      lastAt: 1,
      items: [{ key: "tab:1", kind: "terminal" as const, title: "zsh", tabId: "1" }],
    }];
    expect(activeHostGroup(groups, "1")?.key).toBe("local");
    expect(activeHostGroup(groups, "missing")).toBeUndefined();
  });

  it("titles the top tab from the current surface", () => {
    expect(workspaceTabTitle({ surface: "chat", topicName: "远程桌面", agentName: "小雅" })).toBe("远程桌面");
    expect(workspaceTabTitle({ surface: "chat", topicName: "  ", agentName: "小雅" })).toBe("新对话");
    expect(workspaceTabTitle({ surface: "chat", agentName: "小雅" })).toBe("小雅");
    expect(workspaceTabTitle({ surface: "terminal", hostItemTitle: "zsh", hostLabel: "本机" })).toBe("zsh");
    expect(workspaceTabTitle({ surface: "knowledge" })).toBe("知识库");
    expect(workspaceTabTitle({ surface: "browser" })).toBe("浏览器");
  });
});
