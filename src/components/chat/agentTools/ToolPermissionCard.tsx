import { Button } from "@cherrystudio/ui";
import { Check } from "lucide-react";

import type { ChatMsg } from "../../../shared/chatMessages";
import { formatToolSummary, getToolDisplayName } from "../../../shared/toolCallDisplay";
import { getToolCommandLine, getToolInput } from "./toolUtils";
import TerminalOutput from "./TerminalOutput";

interface Props {
  msg: ChatMsg;
  onApprove?: (approvalId: string) => void;
  onDeny?: (approvalId: string) => void;
  onAllowForTask?: (approvalId: string) => void;
  submitting?: boolean;
}

export default function ToolPermissionCard({
  msg,
  onApprove,
  onDeny,
  onAllowForTask,
  submitting = false,
}: Props) {
  const toolName = msg.toolName || "工具";
  // awaiting_approval is emitted by the executor after input is complete.
  // A parameterless call ({}) has no summary, but is still ready for approval.
  const ready = msg.toolStatus === "awaiting_approval";
  const rawArgs = msg.toolArgs?.trim() || "";
  const noArgs = ready && (!rawArgs || /^\{\s*\}$/.test(rawArgs));
  const command = noArgs ? "" : getToolCommandLine(toolName, msg.toolArgs);
  const note = toolName.startsWith("kb_") ? getToolInput(toolName, msg.toolArgs) : null;
  const summary = formatToolSummary(toolName, msg.toolArgs);
  const display = noArgs ? "此操作无需参数" : command || summary || (ready ? rawArgs : "");
  const canApprove = !!msg.toolApprovalId && ready;

  return (
    <div className="agent-tool-permission" data-tool-approval-id={msg.toolApprovalId ?? undefined}>
      <div className="agent-tool-permission-head-static">
        <span className="agent-tool-permission-title">
          {getToolDisplayName(toolName)}
        </span>
        <span className="agent-tool-permission-badge">等待确认</span>
      </div>
      <div className="agent-tool-permission-body">
        {msg.toolMessage && <p className="field-hint" role="status">{msg.toolMessage}</p>}
        <div className="agent-tool-section-label">
          {note ? "本机知识库" : command ? "将执行的命令" : "将执行的操作"}
        </div>
        {display ? (
          <TerminalOutput
            content={display}
            commandMode={!!command && !note}
            tone={command && !note ? "terminal" : "code"}
          />
        ) : (
          <p className="agent-tool-permission-empty">正在等待模型返回参数…</p>
        )}
        {toolName === "kb_edit" && (
          <>
            <div className="agent-tool-section-label">替换前</div>
            <TerminalOutput content={String(note?.oldText || "（空文件）")} tone="code" />
            <div className="agent-tool-section-label">替换后</div>
            <TerminalOutput content={String(note?.newText || "（删除这段文字）")} tone="code" />
          </>
        )}
        {toolName === "kb_create" && (
          <TerminalOutput content={String(note?.content || "（空文件）")} tone="code" />
        )}
      </div>
      <div className="agent-tool-permission-actions">
        {!msg.toolForce && onAllowForTask && (
          <Button variant="outline" size="sm" disabled={submitting || !canApprove} onClick={() => msg.toolApprovalId && onAllowForTask(msg.toolApprovalId)} title="允许本次任务中所有可批量审批的操作，包括 sudo 命令。任务结束后恢复审批"><Check size={12} />
            本次始终允许
          </Button>
        )}
        <Button variant="destructive" size="sm" disabled={submitting || !msg.toolApprovalId} onClick={() => msg.toolApprovalId && onDeny?.(msg.toolApprovalId)}>
          拒绝
        </Button>
        <Button variant="default" size="sm" disabled={submitting || !canApprove} onClick={() => msg.toolApprovalId && onApprove?.(msg.toolApprovalId)}>
          允许
        </Button>
      </div>
    </div>
  );
}
