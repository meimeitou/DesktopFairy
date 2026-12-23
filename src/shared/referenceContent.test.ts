import { describe, expect, it } from "vitest";
import {
  beginSend,
  beginContinue,
  emptyAgentSessionState,
  applyChunks,
  applyDone,
  applyError,
  applyInputMessages,
} from "./agentSession";
import { buildAgentHistoryMessages } from "./chatMessages";
import { normalizeChatSession } from "./chatSession";
import { referenceSnapshot, withReference, type ReferenceContent } from "./referenceContent";

const reference = {
  title: "桌面分析",
  text: "第一行\r\n第二行",
  source: {
    kind: "message",
    surface: "desktop",
    topicId: "private-topic",
    agentId: "private-agent",
    messageId: "private-msg",
  },
  context: { host: "web", cwd: "/opt", exitCode: 0, executedAt: 1700000000000, verification: "已验证" },
  warnings: ["已截断"],
} satisfies ReferenceContent;
const start = (ref: ReferenceContent = reference) =>
  beginSend(emptyAgentSessionState(), { requestId: "r", userText: "继续", reference: ref });
const answer = () => applyChunks(start(), [{ text: "处理结果" }], "");
describe("任务连续性", () => {
  it("保存问题与引用快照，重建模型历史时不泄露定位信息", () => {
    const draft = { ...reference, sessionId: "hidden", prompt: "hidden", topicId: "hidden" };
    expect(referenceSnapshot(draft)).toEqual(reference);
    const { messages } = normalizeChatSession(applyDone(answer(), { requestId: "r" }).state);
    expect(messages[0].content).toBe("继续");
    expect(messages[0].referenceTurn?.resultMessageId).toBe(messages.at(-1)?.id);
    const history = buildAgentHistoryMessages(messages);
    const input = withReference("继续", draft);
    expect(history[0].content).toEqual(input);
    expect(input).toContain("web · /opt · 退出码 0 · 2023-11-14T22:13:20.000Z · 已验证");
    expect(input).toContain("│ 第一行\n│ 第二行");
    expect(input).not.toMatch(/private|hidden/);
    expect(withReference("旧消息")).toBe("旧消息");
  });
  it.each([
    { requestId: "other" },
    { requestId: "r", aborted: true },
    { requestId: "r", isCompact: true },
    { requestId: "r", maxTurnsReached: true },
  ])("忽略未成功结束的请求 %j", (event) => {
    expect(applyDone(answer(), event).state.messages[0].referenceTurn?.resultMessageId).toBeUndefined();
  });
  it("失败、空回复、插入的用户问题和后续请求都不能触发回传", () => {
    const failed = applyError(answer(), { requestId: "r", message: "failed" }).state;
    const interrupted = applyInputMessages(answer(), [
      { id: "queued", role: "user", content: "别的问题", timestamp: 1 },
    ]);
    const later = beginSend(failed, { requestId: "next", userText: "新任务" });
    for (const state of [start(), interrupted, failed, applyChunks(later, [{ text: "新结果" }], "")]) {
      expect(
        applyDone(state, { requestId: state.requestId ?? "r" }).state.messages[0].referenceTurn
          ?.resultMessageId,
      ).toBeUndefined();
    }
  });
  it("工具调用前的文字不能作为最终结果", () => {
    const state = answer();
    const tool = {
      id: "t",
      role: "assistant",
      type: "tool",
      content: "",
      toolStatus: "done",
      toolName: "Terminal",
      toolRequestId: "r",
      toolCallId: "c",
    } as const;
    const withTool = { ...state, messages: [...state.messages, tool] };
    const ended = applyDone(withTool, { requestId: "r" }).state;
    expect(ended.messages[0].referenceTurn?.resultMessageId).toBeUndefined();
    const final = applyDone(applyChunks(withTool, [{ text: "最终结论", partId: "end" }], ""), {
      requestId: "r",
    }).state;
    expect(final.messages[0].referenceTurn?.resultMessageId).toBe(final.messages.at(-1)?.id);
    expect(final.messages.at(-1)?.content).toBe("最终结论");
  });
  it("达到轮次上限后只将实际续写的结果关联到原消息", () => {
    const limited = applyDone(answer(), { requestId: "r", maxTurnsReached: true }).state;
    const next = beginContinue(limited, "next");
    expect(
      applyDone(next, { requestId: "next" }).state.messages[0].referenceTurn?.resultMessageId,
    ).toBeUndefined();
    const final = applyDone(applyChunks(next, [{ text: "最终结果" }], ""), { requestId: "next" }).state;
    expect(final.messages[0].referenceTurn).toEqual({
      requestId: "next",
      resultMessageId: final.messages.at(-1)?.id,
    });
    expect(final.messages.at(-1)?.content).toBe("最终结果");
  });
  it("来自终端的回传不创建反向的回传任务", () => {
    expect(
      start({ ...reference, source: { ...reference.source, surface: "terminal" } }).messages[0].referenceTurn,
    ).toBeUndefined();
  });
});
