import { MemoryHistory, MemoryOrigin } from "./agentTools/MemoryQuestion";
import { Button } from "@cherrystudio/ui";
import { boundTerminalLabel } from "../../shared/hostWorkspace";
import { getWorkspaceNav } from "../../shared/workspaceNav";
import ConversationReference from "./ConversationReference";
import type { MessageSource } from "../../shared/referenceContent";
import { chooseReferenceTarget } from "../../shared/conversationReference";
import { TerminalTopicContext } from "../../shared/terminalBlockNavigation";
import { ArrowRightFromLine, Check, CornerUpLeft, Copy, File, Flame, GitFork, Pencil, RefreshCw, Settings, Trash2, X } from "lucide-react";
import { memo, useContext, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ChatMsg } from "../../shared/chatMessages";
import { formatMsgTime } from "../../shared/time";
import InlineReferences from "./InlineReferences";
import ChatMarkdown from "./ChatMarkdown";
import ThinkingBlock from "./ThinkingBlock";
import { KnowledgeCitations } from "../knowledge/KnowledgeCitations";
import { WebCitations } from "./WebCitations";
import type { KnowledgeCitation } from "../../shared/knowledge";
import AgentAvatar from "../AgentAvatar";

export interface MessageBubbleProps {
  msg: ChatMsg;
  recall?: ChatMsg;
  noToolCall?: boolean;
  returnTo?: MessageSource;
  isStreamingTarget: boolean;
  /** Topic-level stream; reasoning lives on the first assistant, not always the last. */
  streaming?: boolean;
  /** False while tools run or a later assistant is answering. */
  thinkingClockLive?: boolean;
  invalidAttachmentPaths: Set<string>;
  isEditing?: boolean;
  onRetry?: (msgId: string) => void;
  onStartEdit?: (msgId: string) => void;
  onFork?: (msgId: string) => void;
  onConfirmEdit?: (msgId: string, newText: string) => void;
  onCancelEdit?: () => void;
  onDelete?: (msgId: string) => void;
  onOpenCitation?: (citation: KnowledgeCitation) => void;
  /** Opens agent/model settings — shown as an action button on model_config errors. */
  onEditAgent?: () => void;
  agentName?: string;
  agentAvatar?: string;
  agentSeed?: string;
  showAvatar?: boolean;
}

function MessageBubble({
  msg,
  recall,
  noToolCall,
  returnTo,
  isStreamingTarget,
  streaming = false,
  thinkingClockLive,
  invalidAttachmentPaths,
  isEditing = false,
  onRetry,
  onStartEdit,
  onConfirmEdit,
  onCancelEdit,
  onDelete,
  onFork,
  onOpenCitation,
  onEditAgent,
  agentName,
  agentAvatar,
  agentSeed,
  showAvatar = true,
}: MessageBubbleProps) {
  const topic = useContext(TerminalTopicContext);
  const handoff = topic?.terminalTabId ? "引用到智能体…" : "在终端继续…";
  function shareReply(original?: MessageSource) {
    if (!topic || !agentSeed) return;
    const host = boundTerminalLabel(topic.terminalTabId, getWorkspaceNav().terminal.groups) ?? undefined;
    chooseReferenceTarget({
      destination: topic.terminalTabId ? "desktop" : "terminal",
      source: {kind: "message", topicId: topic.id, messageId: msg.id, agentId: agentSeed,
        surface: topic.terminalTabId ? "terminal" : "desktop"},
      returnTo: original,
      agentId: agentSeed, host,
      title: [agentName, topic.name !== host && topic.name].filter(Boolean).join(" · "),
      text: msg.content,
    });
  }
  const [copied, setCopied] = useState(false);
  const [editDraft, setEditDraft] = useState(msg.content);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);

  const isStreamingAssistant =
    isStreamingTarget &&
    msg.role === "assistant" &&
    msg.type !== "tool" &&
    !msg.error;
  const isUser = msg.role === "user";
  const isError = msg.error;
  const hasAttachments = (msg.attachments?.length ?? 0) > 0;
  const canConfirmEdit =
    editDraft.trim().length > 0 || hasAttachments;

  const beginEdit = () => {
    setEditDraft(msg.content);
    onStartEdit?.(msg.id);
  };

  useEffect(() => {
    if (!isEditing) return;
    const el = editTextareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [isEditing]);

  const handleCopy = async () => {
    if (!msg.content) return;
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  const handleEditKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onCancelEdit?.();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canConfirmEdit) onConfirmEdit?.(msg.id, editDraft);
    }
  };

  const showTyping =
    isStreamingAssistant && !msg.content && !msg.reasoning && !msg.error;
  const showThinking =
    !isUser && !isError && !!msg.reasoning && msg.reasoning.trim().length > 0;
  const showUserActions =
    isUser && !isError && !showTyping && (msg.content || hasAttachments);
  const showAssistantActions =
    !isUser && !isError && !showTyping && !!msg.content;

  return (
    <div className={`msg msg-${msg.role}${isError ? " msg-error" : ""}${isEditing ? " msg-editing" : ""}`}>
      {!isUser && agentName ? (
        showAvatar ? (
          <div className="msg-agent">
            <AgentAvatar
              avatar={agentAvatar || ""}
              seed={agentSeed}
              tile
              className="msg-agent-avatar"
            />
          </div>
        ) : (
          <div className="msg-agent msg-agent-follow" aria-hidden="true" />
        )
      ) : null}
      <div className="msg-bubble">
        <div className="msg-header">
          {!isUser && showAvatar && agentName && <strong>{agentName}</strong>}
          <span className="msg-header-time">{formatMsgTime(msg.timestamp)}</span>
          {noToolCall && <span className="msg-header-time" title="没有工具调用记录，无法确认模型操作了指定对象">本轮未调用工具</span>}
        </div>
        {recall && <MemoryHistory msg={recall}/>}
        {isUser && msg.reference && <ConversationReference content={msg.reference} />}
        {msg.attachments && msg.attachments.length > 0 && (
          <div className="msg-attachments">
            {msg.attachments.map((a) => (
              <span
                key={a.id}
                className={`msg-attachment-tag${invalidAttachmentPaths.has(a.path) ? " msg-attachment-missing" : ""}`}
              >
                {invalidAttachmentPaths.has(a.path) ? (
                  <Flame size={12} />
                ) : (
                  <File size={12} />
                )}{" "}
                {a.name}
              </span>
            ))}
          </div>
        )}
        {showThinking && (
          <ThinkingBlock
            msg={msg}
            isStreaming={streaming}
            clockLive={thinkingClockLive}
          />
        )}
        {isError ? (
          <>
            <span className="msg-plain">{msg.content}</span>
            {msg.errorKind === "model_config" && onEditAgent && (
              <Button
                variant="default"
                size="sm"
                className="msg-edit-agent-btn"
                onClick={onEditAgent}
              >
                <Settings size={13} />
                修改模型设置
              </Button>
            )}
          </>
        ) : showTyping ? (
          <span className="msg-typing">
            <span />
            <span />
            <span />
          </span>
        ) : isEditing ? (
          <textarea
            ref={editTextareaRef}
            className="msg-edit-textarea"
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            onKeyDown={handleEditKeyDown}
            rows={3}
          />
        ) : isUser ? (
          <span className="msg-plain">{msg.resourceTarget && <b className="resource-mention" title={msg.resourceTarget.path}>@{msg.resourceTarget.name} </b>}<InlineReferences text={msg.content} skillIds={msg.selectedSkillIds} hosts={msg.selectedHosts} /></span>
        ) : (
          <ChatMarkdown
            content={msg.content}
            streaming={isStreamingAssistant}
            citations={msg.webCitations}
          />
        )}
        {recall && msg.content && <MemoryOrigin msg={recall}/>}
        {!isUser && !isEditing && (
          <>
            {msg.knowledgeWarning && (
              <div
                className="msg-knowledge-warning"
                style={{
                  fontSize: 11,
                  marginTop: 4,
                  padding: "2px 6px",
                  borderRadius: 4,
                  background: "var(--amber-soft)",
                  color: "var(--amber)",
                }}
                title={msg.knowledgeWarning}
              >
                <Flame size={13} /> {msg.knowledgeWarning}
              </div>
            )}
            <KnowledgeCitations
              citations={msg.knowledgeCitations}
              onOpen={onOpenCitation}
            />
            <WebCitations citations={msg.webCitations} />
          </>
        )}
        {isEditing ? (
          <div className="msg-actions msg-actions-visible">
            <Button variant="ghost" size="sm" className="msg-action-btn msg-action-confirm" onClick={() => onConfirmEdit?.(msg.id, editDraft)} disabled={!canConfirmEdit} title="确认"><Check size={13} /></Button>
            <Button variant="ghost" size="sm" className="msg-action-btn" onClick={() => onCancelEdit?.()} title="取消"><X size={13} /></Button>
          </div>
        ) : (showUserActions || showAssistantActions) ? (
          <div className={topic?.terminalTabId && returnTo ? "msg-actions msg-actions-visible msg-return" : "msg-actions"}>
            <Button variant="ghost" size="sm" className="msg-action-btn" onClick={handleCopy} title="复制">{copied ? <Check size={16} /> : <Copy size={16} />}</Button>
            {topic && agentSeed && !streaming && !msg.error && msg.role === "assistant" && !msg.type && msg.content.trim() && (
              <>
                {topic.terminalTabId && returnTo && (
                  <Button variant="ghost" size="sm" className="msg-action-btn msg-return-action" title="返回原对话" aria-label="返回原对话"
                    onClick={() => shareReply(returnTo)}>
                    <CornerUpLeft size={14} />返回原对话
                  </Button>
                )}
                <Button variant="ghost" size="sm" className="msg-action-btn" title={handoff} aria-label={handoff}
                  onClick={() => shareReply()}>
                  <ArrowRightFromLine size={16} />
                </Button>
              </>
            )}
            {onFork && (
              <Button variant="ghost" size="sm" className="msg-action-btn" onClick={() => onFork(msg.id)} title="从此处分叉新对话"><GitFork size={16} /></Button>
            )}
            {isUser && onRetry && (
            <Button variant="ghost" size="sm" className="msg-action-btn" onClick={() => onRetry(msg.id)} title="重试"><RefreshCw size={13} /></Button>
            )}
            {isUser && onStartEdit && (
              <Button variant="ghost" size="sm" className="msg-action-btn" onClick={beginEdit} title="重新编辑"><Pencil size={13} /></Button>
            )}
            {onDelete && (
              <Button variant="outline" size="sm" className="msg-action-btn msg-action-delete" onClick={() => onDelete(msg.id)} title="删除"><Trash2 size={13} /></Button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default memo(MessageBubble);
