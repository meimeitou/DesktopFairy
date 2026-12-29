import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatMsg } from "../../shared/chatMessages";

vi.hoisted(() => {
  globalThis.window = { electronAPI: {} } as unknown as typeof window;
});
vi.mock("./ChatMarkdown", () => ({ default: ({ content }: { content: string }) => <div>{content}</div> }));

import ThinkingBlock from "./ThinkingBlock";
import ToolCallBubble from "./ToolCallBubble";
import AgentInteractionPanel from "./AgentInteractionPanel";
import { ToolCancelContext } from "./agentTools/ToolCancelContext";

const tool: ChatMsg = {
  id: "tool-1", role: "assistant", type: "tool", content: "", timestamp: 1,
  toolCallId: "call-1", toolName: "bash", toolArgs: '{"command":"npm test"}',
  toolResultPreview: '{"stdout":"FULL OUTPUT"}',
};

describe("compact agent display", () => {
  it("renders one inline memory card only for an internal Pi memory dialog", () => {
    const msg: ChatMsg = {
      ...tool, toolName: "AskUserQuestion", toolCallId: "df-memory-ask-test", toolApprovalId: "pref",
      toolStatus: "awaiting_input", toolArgs: JSON.stringify({ questions: [{
        extensionDialog: true, question: "记住这条内容？", memory: { scope: "global", label: "全局共享", text: "中文回复" }, options: ["仅本次", "记住"],
      }] }),
    };
    const render = (message: ChatMsg) => renderToStaticMarkup(
      <AgentInteractionPanel sessionId="pref" messages={[message]}
        onApprove={() => {}} onDeny={() => {}} onAnswer={() => {}} />,
    );
    expect(render(msg)).toContain("共享记忆");
    expect(render(msg)).not.toContain("agent-interaction-header");
    expect(render({ ...msg, toolCallId: "regular" })).not.toContain("共享记忆");
  });

  it.each(["{}", "{ }", "", undefined])("allows approving a parameterless MCP tool (args=%s)", (toolArgs) => {
    const msg: ChatMsg = {
      ...tool, toolName: "mcp_mwk1h3zo_0__dns_get_security_summary",
      toolArgs, toolStatus: "awaiting_approval", toolApprovalId: "approval-empty",
    };
    const html = renderToStaticMarkup(<AgentInteractionPanel sessionId="empty-args" messages={[msg]}
      onApprove={() => {}} onDeny={() => {}} onAllowForTask={() => {}} onAnswer={() => {}} />);
    const approveButton = html.match(/<button\b[^>]*>允许<\/button>/)?.[0];
    expect(approveButton).toBeDefined();
    expect(approveButton).not.toMatch(/\sdisabled(?:=|\s|>)/);
    expect(html).not.toContain("正在等待模型返回参数");
    expect(html).toContain("此操作无需参数");
  });

  it("shows the local vault, note and both passages for edit approval", () => {
    const msg: ChatMsg = {
      ...tool, toolName: "kb_edit", toolStatus: "awaiting_approval", toolApprovalId: "edit-note",
      toolArgs: JSON.stringify({ targetLabel: "运维", path: "上线/流程.md", oldText: "旧步骤", newText: "新步骤" }),
    };
    const html = renderToStaticMarkup(<AgentInteractionPanel sessionId="edit" messages={[msg]}
      onApprove={() => {}} onDeny={() => {}} onAnswer={() => {}} />);
    for (const text of ["编辑笔记", "[运维] 上线/流程.md", "旧步骤", "新步骤"]) expect(html).toContain(text);
    expect(html).not.toContain("将执行的命令");
  });

  it("keeps approval disabled until the executor requests it", () => {
    const msg: ChatMsg = { ...tool, toolStatus: "streaming", toolApprovalId: "not-ready" };
    const html = renderToStaticMarkup(<AgentInteractionPanel sessionId="not-ready" messages={[msg]}
      onApprove={() => {}} onDeny={() => {}} onAllowForTask={() => {}} onAnswer={() => {}} />);
    // Ordinary streaming tools are not queued for approval at all.
    expect(html).not.toContain("agent-tool-permission-actions");
  });

  it.each([true, false])("hides reasoning initially (streaming=%s)", (streaming) => {
    const html = renderToStaticMarkup(<ThinkingBlock msg={{ ...tool, type: undefined, reasoning: "FULL REASONING" }} isStreaming={streaming} />);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("FULL REASONING");
    expect(html).not.toContain("thinking-body");
  });

  it.each(["streaming", "running", "done", "error", "denied"] as const)("collapses %s tools without a group wrapper", (toolStatus) => {
    const html = renderToStaticMarkup(<ToolCallBubble msg={{ ...tool, toolStatus }} />);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("npm test");
    expect(html).not.toContain("FULL OUTPUT");
    expect(html).not.toContain("msg-tool-group");
    expect(html).not.toContain("agent-tool-body");
  });

  it("keeps cancellation available while collapsed", () => {
    const html = renderToStaticMarkup(<ToolCancelContext.Provider value={() => {}}><ToolCallBubble msg={{ ...tool, toolStatus: "running" }} /></ToolCancelContext.Provider>);
    expect(html).toContain("取消");
    expect(html).toContain('aria-expanded="false"');
  });

  it("shows failure reason without expanding output", () => {
    const html = renderToStaticMarkup(<ToolCallBubble msg={{ ...tool, toolStatus: "error", toolMessage: "权限不足" }} />);
    expect(html).toContain("权限不足");
    expect(html).toContain("agent-tool-error-summary");
    expect(html).not.toContain("FULL OUTPUT");
  });

  it("keeps history compact and moves approval actions to the composer panel", () => {
    const msg: ChatMsg = { ...tool, toolStatus: "awaiting_approval", toolApprovalId: "approval-1" };
    const html = renderToStaticMarkup(<ToolCallBubble msg={msg} />);
    expect(html).toContain("等待审批");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("agent-tool-permission-actions");
    const panel = renderToStaticMarkup(<AgentInteractionPanel sessionId="test" messages={[msg]} onApprove={() => {}} onDeny={() => {}} onAllowForTask={() => {}} onAnswer={() => {}} />);
    expect(panel).toContain("本次始终允许");
    expect(panel).toContain('aria-expanded="true"');
    expect(panel).toContain("拒绝");
    expect(panel).toContain("npm test");
  });

  it("offers task approval on forced cards only when the active surface allows it", () => {
    const msg: ChatMsg = { ...tool, toolStatus: "awaiting_approval", toolApprovalId: "forced", toolForce: true };
    const props = { sessionId: "forced", messages: [msg], onApprove: () => {}, onDeny: () => {}, onAllowForTask: () => {}, onAnswer: () => {} };
    const html = renderToStaticMarkup(<AgentInteractionPanel {...props} />);
    expect(html).toContain("拒绝");
    expect(html).toContain("本次始终允许");
    expect(renderToStaticMarkup(<AgentInteractionPanel {...props} onAllowForTask={undefined} />)).not.toContain("本次始终允许");
    expect(renderToStaticMarkup(<AgentInteractionPanel {...props} visible={false} />)).toBe("");
  });

  it("shows questions and options immediately while awaiting an answer", () => {
    const msg: ChatMsg = {
      ...tool, toolName: "AskUserQuestion", toolStatus: "awaiting_input", toolApprovalId: "answer-1",
      toolArgs: JSON.stringify({ questions: [{ question: "选择目标环境？", options: [{ label: "本地" }, { label: "远程" }] }] }),
    };
    const html = renderToStaticMarkup(<AgentInteractionPanel sessionId="test" messages={[msg]} onApprove={() => {}} onDeny={() => {}} onAllowForTask={() => {}} onAnswer={() => {}} />);
    expect(html).toContain("选择目标环境？");
    expect(html).toContain("本地");
    expect(html).toContain("远程");
    expect(html).not.toContain("agent-tool-card-collapsed");
  });

  it("offers a password source choice while keeping manual input masked", () => {
    const msg: ChatMsg = {
      ...tool, toolName: "AskUserQuestion", toolStatus: "awaiting_input", toolApprovalId: "sudo-answer",
      toolArgs: JSON.stringify({ questions: [{ question: "sudo 密码", secret: true, secretDefaultLabel: "使用当前连接用户 user 的已保存密码", options: [] }] }),
    };
    const html = renderToStaticMarkup(<AgentInteractionPanel sessionId="test" messages={[msg]} onApprove={() => {}} onDeny={() => {}} onAllowForTask={() => {}} onAnswer={() => {}} />);
    expect(html).toContain("手动输入密码");
    expect(html).toContain("使用当前连接用户 user 的已保存密码");
    expect(html).toContain('type="password"');
    expect(html).not.toContain('autofocus');
  });

});
