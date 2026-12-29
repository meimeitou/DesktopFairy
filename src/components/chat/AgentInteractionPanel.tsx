import { Button } from "@cherrystudio/ui";
import { ChevronDown, ChevronUp, MessageCircleQuestion, ShieldCheck } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ChatMsg } from "../../shared/chatMessages";
import { getToolDisplayName } from "../../shared/toolCallDisplay";
import AskUserQuestionCard from "./agentTools/AskUserQuestionCard";
import ToolPermissionCard from "./agentTools/ToolPermissionCard";
import MemoryQuestion from "./agentTools/MemoryQuestion";
import { getMemoryQuestion, type AskUserAnswers } from "./agentTools/askUserQuestionParse";
import {
  getPendingInteractions, isInteractionCompleted, markInteractionCompleted, pruneQuestionDrafts,
} from "./agentTools/interactionState";
import "./AgentInteractionPanel.css";

type ApprovalAction = (approvalId: string) => boolean | void | Promise<boolean | void>;

interface Props {
  sessionId: string;
  messages: ChatMsg[];
  /** A visible split pane can receive requests while the terminal has focus. */
  visible?: boolean;
  submittingApprovalId?: string | null;
  onApprove: ApprovalAction;
  onDeny: ApprovalAction;
  onAllowForTask?: ApprovalAction;
  onAnswer: (answerId: string, answers: AskUserAnswers) => boolean | void | Promise<boolean | void>;
}

export default function AgentInteractionPanel({
  sessionId, messages, visible = true, submittingApprovalId,
  onApprove, onDeny, onAllowForTask, onAnswer,
}: Props) {
  // Completed items live outside React so they survive composer remounts.
  const [, forceUpdate] = useState(0);
  const [collapsedKey, setCollapsedKey] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; text: string } | null>(null);
  const inFlight = useRef(new Set<string>());
  const contentId = useId();

  const pending = getPendingInteractions(messages);
  const queue = pending.filter((msg) => !isInteractionCompleted(sessionId, msg.id, msg.toolApprovalId));
  const current = queue[0];
  const currentKey = current ? JSON.stringify([sessionId, current.id, current.toolApprovalId]) : "";
  const collapsed = collapsedKey === currentKey;

  useEffect(() => {
    pruneQuestionDrafts(sessionId, new Set(getPendingInteractions(messages).map((msg) => msg.id)));
  }, [sessionId, messages]);

  const respond = async (action: () => boolean | void | Promise<boolean | void>) => {
    if (!current || !current.toolApprovalId || inFlight.current.has(currentKey)) return false;
    const key = currentKey;
    const id = current.id;
    inFlight.current.add(key);
    setPendingId(key);
    setFailure(null);
    try {
      const ok = await action();
      if (ok === false) {
        setFailure({ key, text: "未能提交，请重试；若请求已失效，请停止当前任务。" });
        return false;
      }
      // Module-level tracking — survives remounts.
      markInteractionCompleted(sessionId, id, current.toolApprovalId);
      forceUpdate((n) => n + 1);
      return true;
    } catch {
      setFailure({ key, text: "提交失败，已保留填写内容，请重试。" });
      return false;
    } finally {
      inFlight.current.delete(key);
      setPendingId((prev) => prev === key ? null : prev);
    }
  };

  if (!current || !visible) return null;
  const isQuestion = current.toolName === "AskUserQuestion" || current.toolStatus === "awaiting_input";
  const ready = current.toolStatus === "awaiting_approval" || current.toolStatus === "awaiting_input";
  const title = ready ? (isQuestion ? "等待回答" : "等待审批") : "正在准备问题";
  const submitting = pendingId === currentKey || (!!current.toolApprovalId && submittingApprovalId === current.toolApprovalId);

  const memory = getMemoryQuestion(current);
  const approvalId = current.toolApprovalId;
  if (memory && approvalId) {
    return <>
      <MemoryQuestion key={approvalId} {...memory} approvalId={approvalId} disabled={submitting}
        onChoice={(choice, draft) => void respond(() => onAnswer(approvalId, {
          [memory.question]: choice, ...(draft ? { draft: JSON.stringify(draft) } : {}),
        }))} />
      {failure?.key === currentKey && <p className="agent-interaction-error" role="alert">{failure.text}</p>}
    </>;
  }

  return (
    <section className="agent-interaction-panel" aria-label={title}>
      <div className="agent-interaction-header">
        <span className="agent-interaction-title">
          {isQuestion ? <MessageCircleQuestion size={16} aria-hidden /> : <ShieldCheck size={16} aria-hidden />}
          <strong aria-live="polite">{title}</strong>
          <span className="agent-interaction-tool">{getToolDisplayName(current.toolName || "工具")}</span>
        </span>
        <span className="agent-interaction-count">{queue.length} 项待处理</span>
        <Button variant="ghost" size="sm" aria-expanded={!collapsed} aria-controls={contentId}
          aria-label={collapsed ? "展开待处理请求" : "收起待处理请求"}
          onClick={() => setCollapsedKey(collapsed ? null : currentKey)}>
          {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </Button>
      </div>
      <div id={contentId} hidden={collapsed} className="agent-interaction-content">
        {failure?.key === currentKey && <p className="agent-interaction-error" role="alert">{failure.text}</p>}
        {isQuestion ? (
          <AskUserQuestionCard key={currentKey} sessionId={sessionId} msg={current}
            submitting={submitting}
            onAnswer={(id, answers) => respond(() => onAnswer(id, answers))} />
        ) : (
          <ToolPermissionCard key={currentKey} msg={current} submitting={submitting}
            onApprove={(id) => { void respond(() => onApprove(id)); }}
            onDeny={(id) => { void respond(() => onDeny(id)); }}
            onAllowForTask={onAllowForTask && ((id) => { void respond(() => onAllowForTask(id)); })} />
        )}
      </div>
    </section>
  );
}
