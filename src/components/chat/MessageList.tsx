import AgentAvatar from "../AgentAvatar";
import { formatMsgTime } from "../../shared/time";
import type { MessageSource } from "../../shared/referenceContent";
import type { ChatTopic } from "../../shared/chatSession";
import type { ToolRef } from "../../shared/terminalDiagnosis";
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type TouchEvent,
  type WheelEvent,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { ChatMsg } from "../../shared/chatMessages";
import { findLastAssistantReplyIndex } from "../../shared/chatMessages";
import { isThinkingClockLive } from "../../shared/thinkingElapsed";
import DiagnosisProgress from "./DiagnosisProgress";
import MessageBubble from "./MessageBubble";
import ToolCallBubble from "./ToolCallBubble";
import {
  assistantAvatarMessageIds,
  resourceRepliesWithoutTools,
  buildMessageListItems,
  messageListStickKey,
  reuseStableMessageListItems,
  type MessageListItem,
} from "./messageListItems";

const BOTTOM_THRESHOLD = 48;
/** Must be near the true end to resume following after the user scrolled away. */
const REATTACH_THRESHOLD = 8;
/** Composer bottom gap (8px) + air above the floating dock. */
const COMPOSER_SCROLL_GAP = 24;
const EMPTY_SET = new Set<string>();

function ContextClearDivider({ compacted = false }: { compacted?: boolean }) {
  return (
    <div className="msg-context-clear" role="separator">
      <span>{compacted ? '上下文已压缩 · 保留近期对话' : '上下文已清除'}</span>
    </div>
  );
}

export type MessageListHandle = {
  revealDiagnosis: (requestId: string) => void;
  revealMessage: (messageId: string) => "done" | "pending" | "missing";
  revealTool: (tool: ToolRef) => "done" | "pending" | "missing";
  scrollToBottom: () => void;
  getContainer: () => HTMLDivElement | null;
};

export interface MessageListProps {
  messages: ChatMsg[];
  topics?: ChatTopic[];
  pendingContent?: ReactNode;
  inlineTool?: { id: string; content: ReactNode };
  streaming: boolean;
  invalidAttachmentPaths?: Set<string>;
  emptyContent?: ReactNode;
  className?: string;
  onRetry?: (msgId: string) => void;
  onStartEdit?: (msgId: string) => void;
  onConfirmEdit?: (msgId: string, newText: string) => void;
  onCancelEdit?: () => void;
  editingMsgId?: string | null;
  onDelete?: (msgId: string) => void;
  onFork?: (msgId: string) => void;
  onOpenCitation?: (citation: import("../../shared/knowledge").KnowledgeCitation) => void;
  /** Opens agent/model settings — forwarded to MessageBubble for model_config errors. */
  onEditAgent?: () => void;
  agentName?: string;
  agentAvatar?: string;
  agentSeed?: string;
}

const MessageList = forwardRef<MessageListHandle, MessageListProps>(
  function MessageList(
    {
      messages,
      topics,
      pendingContent,
      inlineTool,
      streaming,
      invalidAttachmentPaths = EMPTY_SET,
      emptyContent,
      className = "chat-messages",
      onRetry,
      onStartEdit,
      onConfirmEdit,
      onCancelEdit,
      editingMsgId = null,
      onDelete,
      onOpenCitation,
      onFork,
      onEditAgent,
      agentName,
      agentAvatar,
      agentSeed,
    },
    ref,
  ) {
    const parentRef = useRef<HTMLDivElement>(null);
    /** When true, streaming/layout growth may pin the viewport to the bottom. */
    const stickToBottomRef = useRef(true);
    const pinRafRef = useRef<number | null>(null);
    /** After wheel/touch up, block re-stick until the user scrolls down again. */
    const suppressReattachRef = useRef(false);
    const userScrollIntentRef = useRef(false);
    const userScrollIntentTimerRef = useRef<ReturnType<
      typeof setTimeout
    > | null>(null);
    const lastTouchYRef = useRef<number | null>(null);
    const pinGenRef = useRef(0);
    const prevItemsRef = useRef<MessageListItem[] | null>(null);
    const [overlayPad, setOverlayPad] = useState(120);

    useEffect(() => {
      const root = parentRef.current;
      if (!root) return;
      const host = root.closest<HTMLElement>(
        ".chat-main-area, .host-chat-main",
      );
      if (!host) return;

      // useComposerOverlay owns this value and updates it even when a keyed
      // composer is replaced on topic switch. Observing the dock itself would
      // leave us measuring the detached node after that replacement.
      const apply = () => {
        const height = Number.parseFloat(
          getComputedStyle(host).getPropertyValue("--chat-composer-height"),
        );
        setOverlayPad((Number.isFinite(height) ? height : 96) + COMPOSER_SCROLL_GAP);
      };
      apply();
      const styleObserver = new MutationObserver(apply);
      styleObserver.observe(host, {
        attributes: true,
        attributeFilter: ["style"],
      });
      // Keep-alive panels may first mount hidden and report a zero height.
      const resizeObserver = new ResizeObserver(apply);
      resizeObserver.observe(host);
      return () => {
        styleObserver.disconnect();
        resizeObserver.disconnect();
      };
    }, []);

    const cancelPendingPin = useCallback(() => {
      pinGenRef.current += 1;
      if (pinRafRef.current == null) return;
      cancelAnimationFrame(pinRafRef.current);
      pinRafRef.current = null;
    }, []);

    const detachFromBottom = useCallback(() => {
      stickToBottomRef.current = false;
      suppressReattachRef.current = true;
      cancelPendingPin();
    }, [cancelPendingPin]);

    const markUserScrollIntent = useCallback(() => {
      userScrollIntentRef.current = true;
      if (userScrollIntentTimerRef.current != null) {
        clearTimeout(userScrollIntentTimerRef.current);
      }
      userScrollIntentTimerRef.current = setTimeout(() => {
        userScrollIntentRef.current = false;
        userScrollIntentTimerRef.current = null;
      }, 180);
    }, []);

    const showingPrompt = !!inlineTool;
    const items = useMemo(() => {
      const built = buildMessageListItems(messages);
      const tail = built.at(-1);
      if (showingPrompt && tail?.kind === "message" && tail.msg.role === "assistant" &&
        !tail.msg.content && !tail.msg.reasoning && !tail.msg.error) built.pop();
      const stable = reuseStableMessageListItems(built, prevItemsRef.current);
      prevItemsRef.current = stable;
      return stable;
    }, [messages, showingPrompt]);
    const returnTargets = useMemo(() => {
      const targets = new Map<string, MessageSource>();
      if (!streaming && topics) {
        for (const msg of messages) {
          const id = msg.referenceTurn?.resultMessageId;
          const source = msg.reference?.source;
          if (id && source?.kind === "message" && source.surface === "desktop" &&
              topics.some(t => t.id === source.topicId && t.agentId === source.agentId && !t.terminalTabId)) {
            targets.set(id, source);
          }
        }
      }
      return targets;
    }, [messages, topics, streaming]);
    const unverifiedReplies = useMemo(() => resourceRepliesWithoutTools(messages, streaming), [messages, streaming]);
    const avatarMessageIds = useMemo(() => assistantAvatarMessageIds(messages), [messages]);

    // Include streaming so plain→markdown height change after stream end re-pins bottom.
    const stickKey = `${messageListStickKey(messages)}:${streaming ? 1 : 0}`;

    const streamingAssistantId = useMemo(() => {
      if (!streaming) return null;
      const idx = findLastAssistantReplyIndex(messages);
      return idx >= 0 ? messages[idx].id : null;
    }, [messages, streaming]);

    // Compute once per render which bubble (if any) should tick the thinking clock.
    // isThinkingClockLive does an O(n) messages.findIndex per call; hoisting it here
    // means it runs at most once per frame instead of once per visible virtual row.
    const thinkingClockLiveId = useMemo(() => {
      if (!streaming || !streamingAssistantId) return null;
      for (const item of items) {
        if (item.kind !== "message") continue;
        if (item.msg.id !== streamingAssistantId) continue;
        return isThinkingClockLive(streaming, item.msg, messages)
          ? item.msg.id
          : null;
      }
      return null;
    }, [items, messages, streaming, streamingAssistantId]);

    const virtualizer = useVirtualizer({
      count: items.length,
      getScrollElement: () => parentRef.current,
      estimateSize: (index) => {
        const item = items[index];
        if (!item) return 72;
        if (item.kind === "clear") return 36;
        if (item.kind === "tool") return 48;
        return 72;
      },
      overscan: 6,
      getItemKey: (index) => items[index]?.id ?? index,
      paddingEnd: 0,
      scrollPaddingEnd: overlayPad,
    });

    const pinToBottom = useCallback(() => {
      const el = parentRef.current;
      if (
        !el ||
        items.length === 0 ||
        !stickToBottomRef.current
      ) {
        return;
      }
      virtualizer.scrollToIndex(items.length - 1, { align: "end" });
      // Estimate may be short (tool cards collapse, markdown grows). Pin again
      // after layout/measure — two frames so virtualizer can remeasure rows.
      cancelPendingPin();
      const gen = pinGenRef.current;
      pinRafRef.current = requestAnimationFrame(() => {
        pinRafRef.current = requestAnimationFrame(() => {
          pinRafRef.current = null;
          if (gen !== pinGenRef.current) return;
          if (!stickToBottomRef.current) return;
          const node = parentRef.current;
          if (node) node.scrollTop = node.scrollHeight;
        });
      });
    }, [cancelPendingPin, items.length, virtualizer]);

    const scrollToBottom = useCallback(() => {
      stickToBottomRef.current = true;
      suppressReattachRef.current = false;
      const el = parentRef.current;
      if (!el) return;
      if (items.length === 0) {
        cancelPendingPin();
        el.scrollTop = el.scrollHeight;
        return;
      }
      pinToBottom();
    }, [cancelPendingPin, items.length, pinToBottom]);

    const revealRow = useCallback((index: number, selector: string) => {
      const root = parentRef.current;
      if (!root?.clientHeight) return "pending" as const;
      detachFromBottom();
      const row = root.querySelector<HTMLElement>(`[data-index="${index}"]`);
      if (!row || row.dataset.messageId !== items[index].id) {
        virtualizer.scrollToIndex(index, { align: "center" });
        return "pending" as const;
      }
      const rect = row.getBoundingClientRect();
      const available = Math.max(40, root.clientHeight - overlayPad);
      root.scrollTop += rect.top - root.getBoundingClientRect().top - Math.max(0, (available - rect.height) / 2);
      const card = row.querySelector<HTMLElement>(selector);
      card?.animate([{ boxShadow: "inset 0 0 0 2px var(--persimmon-bright)" },
        { boxShadow: "inset 0 0 0 2px transparent" }], { duration: 1500, easing: "ease-in" });
      return "done" as const;
    }, [items, virtualizer, detachFromBottom, overlayPad]);

    useImperativeHandle(
      ref,
      () => ({
        scrollToBottom,
        getContainer: () => parentRef.current,
        revealDiagnosis(requestId: string) {
          const index = items.findIndex(item => item.kind === "message" && item.msg.diagnosisTurn?.requestId === requestId);
          if (index < 0) return;
          detachFromBottom();
          const root = parentRef.current;
          const reveal = (remaining: number) => {
            if (!root || root !== parentRef.current) return;
            const row = root.querySelector<HTMLElement>(`[data-index="${index}"]`);
            const detail = row?.querySelector<HTMLDetailsElement>(".df-progress");
            if (detail && row?.dataset.messageId === items[index].id) {
              detail.open = true;
              detail.scrollIntoView({block:"center"});
            } else if (remaining) {
              virtualizer.scrollToIndex(index, {align:"center"});
              requestAnimationFrame(() => reveal(remaining-1));
            }
          };
          reveal(8);
        },
        revealMessage(messageId: string) {
          const index = items.findIndex(item => item.kind === "message" && item.id === messageId);
          return index < 0 ? "missing" as const : revealRow(index, ".msg-bubble");
        },
        revealTool(tool: ToolRef) {
          const root = parentRef.current;
          if (!root?.clientHeight) return "pending" as const;
          const matches = (item: MessageListItem) => item.kind === "tool" &&
            item.msg.toolName === "Terminal" && item.msg.toolRequestId === tool.requestId &&
            item.msg.toolCallId === tool.toolCallId;
          const index = items.findIndex(matches);
          if (index < 0 || items.some((item, i) => i !== index && matches(item))) return "missing" as const;
          return revealRow(index, ".agent-tool-card");
        },
      }),
      [scrollToBottom, items, virtualizer, detachFromBottom, revealRow],
    );

    const handleScroll = useCallback(() => {
      const el = parentRef.current;
      if (!el) return;
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;

      // Resume following only when the user has returned to the true bottom
      // (not the loose 48px band — that re-stuck after a small wheel-up).
      if (distance <= REATTACH_THRESHOLD && !suppressReattachRef.current) {
        stickToBottomRef.current = true;
        return;
      }

      // Scrollbar / keyboard leave-bottom: detach when clearly away.
      if (userScrollIntentRef.current && distance > BOTTOM_THRESHOLD) {
        detachFromBottom();
      }
    }, [detachFromBottom]);

    const handleWheel = useCallback(
      (e: WheelEvent<HTMLDivElement>) => {
        markUserScrollIntent();
        // deltaY < 0 → user scrolling toward older messages. Detach immediately
        // so the next stream chunk cannot pin before the scroll event settles.
        if (e.deltaY < 0) {
          detachFromBottom();
          return;
        }
        if (e.deltaY > 0) {
          // Allow re-stick once they reach the bottom again.
          suppressReattachRef.current = false;
        }
      },
      [detachFromBottom, markUserScrollIntent],
    );

    const handleTouchStart = useCallback((e: TouchEvent<HTMLDivElement>) => {
      lastTouchYRef.current = e.touches[0]?.clientY ?? null;
    }, []);

    const handleTouchMove = useCallback(
      (e: TouchEvent<HTMLDivElement>) => {
        markUserScrollIntent();
        const y = e.touches[0]?.clientY;
        const prev = lastTouchYRef.current;
        lastTouchYRef.current = y ?? null;
        // Finger moving down → content scrolls up (toward older messages).
        if (prev != null && y != null && y > prev + 2) {
          detachFromBottom();
          return;
        }
        if (prev != null && y != null && y < prev - 2) {
          suppressReattachRef.current = false;
        }
      },
      [detachFromBottom, markUserScrollIntent],
    );

    const handlePointerDown = useCallback(
      (e: PointerEvent<HTMLDivElement>) => {
        // Scrollbar drag starts on the container gutter (outside client width).
        const el = parentRef.current;
        if (!el) return;
        if (e.nativeEvent.offsetX >= el.clientWidth) markUserScrollIntent();
      },
      [markUserScrollIntent],
    );

    useEffect(
      () => () => {
        cancelPendingPin();
        if (userScrollIntentTimerRef.current != null) {
          clearTimeout(userScrollIntentTimerRef.current);
        }
      },
      [cancelPendingPin],
    );

    useEffect(() => {
      if (!stickToBottomRef.current || items.length === 0) return;
      pinToBottom();
    }, [stickKey, items.length, overlayPad, pinToBottom]);

    // Tool cards auto-expand/collapse without changing stickKey text length;
    // re-pin when content height changes while we still intend to stick.
    useEffect(() => {
      const el = parentRef.current;
      if (!el || messages.length === 0) return;
      const inner = el.firstElementChild;
      if (!inner) return;
      const ro = new ResizeObserver(() => {
        if (!stickToBottomRef.current) return;
        pinToBottom();
      });
      ro.observe(inner);
      return () => ro.disconnect();
    }, [messages.length, pinToBottom]);

    const scrollProps = {
      onScroll: handleScroll,
      onWheel: handleWheel,
      onTouchStart: handleTouchStart,
      onTouchMove: handleTouchMove,
      onPointerDown: handlePointerDown,
    } as const;

    if (messages.length === 0) {
      return (
        <div className={className} ref={parentRef} {...scrollProps}>
          {emptyContent}
          {pendingContent}
        </div>
      );
    }

    const virtualItems = virtualizer.getVirtualItems();

    return (
      <div
        className={`${className} is-virtualized`}
        ref={parentRef}
        {...scrollProps}
      >
        <div>
          <div
            className="chat-messages-virtual-inner"
            style={{
              height: virtualizer.getTotalSize(),
              width: "100%",
              position: "relative",
            }}
          >
            {virtualItems.map((virtualRow) => {
              const item = items[virtualRow.index];
              if (!item) return null;
              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  data-message-id={item.id}
                  ref={virtualizer.measureElement}
                  className="chat-messages-virtual-row"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  {item.kind === "clear" ? (
                    <ContextClearDivider compacted={item.compacted} />
                  ) : item.kind === "tool" ? (
                    inlineTool?.id === item.msg.id ? (
                      <div className="msg msg-assistant memory-inline">
                        <div className="msg-agent"><AgentAvatar avatar={agentAvatar || ""} seed={agentSeed} tile className="msg-agent-avatar"/></div>
                        <div className="msg-bubble">
                          <div className="msg-header"><strong>{agentName}</strong><span className="msg-header-time">{formatMsgTime(item.msg.timestamp)}</span></div>
                          {inlineTool.content}
                        </div>
                      </div>
                    ) : <ToolCallBubble msg={item.msg} />
                  ) : (
                    <MessageBubble
                      msg={item.msg}
                      recall={item.recall}
                      noToolCall={unverifiedReplies.has(item.msg.id)}
                      returnTo={returnTargets.get(item.msg.id)}
                      isStreamingTarget={item.msg.id === streamingAssistantId}
                      streaming={streaming}
                      thinkingClockLive={item.msg.id === thinkingClockLiveId}
                      invalidAttachmentPaths={invalidAttachmentPaths}
                      isEditing={item.msg.id === editingMsgId}
                      onRetry={item.msg.role === "user" ? onRetry : undefined}
                      onStartEdit={item.msg.role === "user" ? onStartEdit : undefined}
                      onFork={item.msg.role === "assistant" ? onFork : undefined}
                      onConfirmEdit={onConfirmEdit}
                      onCancelEdit={onCancelEdit}
                      onDelete={onDelete}
                      onOpenCitation={onOpenCitation}
                      onEditAgent={item.msg.errorKind === "model_config" ? onEditAgent : undefined}
                      agentName={agentName}
                      agentAvatar={agentAvatar}
                      agentSeed={agentSeed}
                      showAvatar={avatarMessageIds.has(item.msg.id)}
                    />
                  )}
                  {item.kind === "message" && item.msg.diagnosisTurn && (
                    <DiagnosisProgress turn={item.msg.diagnosisTurn} messages={messages} streaming={streaming}/>
                  )}
                </div>
              );
            })}
          </div>
          <div>{pendingContent}</div>
        </div>
      </div>
    );
  },
);

export default memo(MessageList);
