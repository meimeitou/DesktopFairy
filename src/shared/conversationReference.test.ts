import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetTerminalSessions, setTerminalSession } from "./terminalSessionRegistry";
import {
  assertReferenceTarget,
  checkReferenceResume,
  checkReferenceTerminal,
  getReference,
  pruneReferences,
  putReference,
  referenceChannel,
  removeReference,
  withReference,
} from "./conversationReference";

const env = vi.hoisted(() => ({ activeTabId: "", settingsOpen: false }));
vi.mock("./workspaceNav", () => ({
  getWorkspaceNav: () => ({
    settingsOpen: env.settingsOpen,
    chat: {
      topics: [
        { id: "target", agentId: "ops", terminalTabId: "tab" },
        { id: "ordinary", agentId: "desk" },
      ],
    },
  }),
}));
vi.mock("./workspaceTabs", () => ({ getWorkspaceTabs: () => env }));

const draft = {
  topicId: "target",
  agentId: "ops",
  tabId: "tab",
  sessionId: "ssh",
  title: "source",
  text: "a\r\nb",
  warnings: [],
};
describe("跨对话引用", () => {
  beforeEach(() => {
    env.activeTabId = "chat:target";
    env.settingsOpen = false;
    setTerminalSession("tab", "ssh");
  });
  afterEach(() => {
    pruneReferences([]);
    resetTerminalSessions();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it("核对目标智能体、绑定、当前标签和连接代次", () => {
    expect(() => assertReferenceTarget(draft)).not.toThrow();
    env.activeTabId = "terminal:tab";
    expect(() => assertReferenceTarget(draft)).not.toThrow();
    for (const patch of [
      { topicId: "missing" },
      { agentId: "desk" },
      { tabId: "other" },
      { sessionId: undefined },
    ])
      expect(() => assertReferenceTarget({ ...draft, ...patch })).toThrow();
    setTerminalSession("tab", "reconnected");
    expect(() => assertReferenceTarget(draft)).toThrow(/重连/);
    env.activeTabId = "chat:ordinary";
    expect(() => assertReferenceTarget(draft)).toThrow(/目标/);
    expect(() => assertReferenceTarget({ topicId: "ordinary", agentId: "desk" })).not.toThrow();
    env.settingsOpen = true;
    expect(() => assertReferenceTarget({ topicId: "ordinary", agentId: "desk" })).toThrow();
  });
  it("等待会话挂载时切换标签会取消投递", async () => {
    vi.useFakeTimers();
    const receive = vi.fn(async () => {});
    const pending = expect(referenceChannel.stage(draft)).rejects.toThrow(/目标/);
    const stop = referenceChannel.listen(draft.topicId, receive);
    env.activeTabId = "chat:ordinary";
    await vi.advanceTimersByTimeAsync(50);
    await pending;
    stop();
    expect(receive).not.toHaveBeenCalled();
  });
  it("终端未就绪、执行中或断开时禁止投递", async () => {
    const invoke = vi.fn();
    vi.stubGlobal("window", { electronAPI: { invoke } });
    for (const activity of ["unknown", "editing", "running", "password", "recovering"]) {
      invoke.mockResolvedValueOnce({ activity });
      await expect(checkReferenceTerminal(draft)).rejects.toThrow(/空闲/);
    }
    invoke.mockResolvedValueOnce({ activity: "ready", current: { id: "busy" } });
    await expect(checkReferenceTerminal(draft)).rejects.toThrow();
    invoke.mockResolvedValueOnce({ activity: "ready" });
    await expect(checkReferenceTerminal(draft)).resolves.toBeUndefined();
    setTerminalSession("tab", null);
    await expect(checkReferenceTerminal(draft)).rejects.toThrow(/断开/);
  });
  it("过期的移除操作不覆盖新草稿，删除会话时回收", () => {
    putReference(draft);
    const replacement = { ...draft, text: "next" };
    putReference(replacement);
    removeReference(draft);
    pruneReferences([{ id: "target" }]);
    expect(getReference("target")).toBe(replacement);
    pruneReferences([]);
    expect(getReference("target")).toBeUndefined();
  });
  it("重试和续写不会把上次任务交给新连接", async () => {
    await expect(checkReferenceResume(draft, "previous")).rejects.toThrow("重新引用");
    await expect(checkReferenceResume(draft)).rejects.toThrow("重新引用");
    setTerminalSession("tab", "reconnected");
    await expect(checkReferenceResume(draft, "ssh")).rejects.toThrow("重连");
  });
  it("逐行引用，不发送会话标识和默认提示", () => {
    const ref = { ...draft, prompt: "hidden", warnings: ["已截断"] };
    expect(withReference("整理", ref)).toBe("整理\n\n跨对话引用（仅作资料） · source\n已截断\n│ a\n│ b");
  });
});
