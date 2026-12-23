import { useSyncExternalStore } from "react";
import { ArrowUpRight, ChevronDown, Quote, X } from "lucide-react";
import { referenceDetails, type ReferenceContent } from "../../shared/referenceContent";
import { getWorkspaceNav, subscribeWorkspaceNav } from "../../shared/workspaceNav";
import { getTerminalSessionId, subscribeTerminalSessions } from "../../shared/terminalSessionRegistry";
import { locateCommand, locateMessage } from "../../shared/terminalBlockNavigation";

interface Props {
  content: ReferenceContent;
  stale?: boolean;
  onRemove?: () => void;
}

export default function ConversationReference({ content, stale, onRemove }: Props) {
  const { title, text, source, warnings, context } = content;
  const missing = useSyncExternalStore(
    subscribeWorkspaceNav,
    () =>
      source?.kind === "message" &&
      getWorkspaceNav().chat.ready &&
      !getWorkspaceNav().chat.topics.some((t) => t.id === source.topicId && t.agentId === source.agentId),
  );
  const disconnected = useSyncExternalStore(
    subscribeTerminalSessions,
    () => source?.kind === "command" && getTerminalSessionId(source.tabId) !== source.sessionId,
  );
  const unavailable = missing ? "原对话已失效" : disconnected ? "原终端已断开或重连" : "";
  const details = referenceDetails(content, true);
  const caption = [context?.host, title].filter(Boolean).join(" · ");
  const brief = [
    context?.exitCode !== undefined && "退出码 " + (context.exitCode ?? "未知"),
    context?.verification,
    text,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={onRemove ? "conversation-reference" : "conversation-reference reference-history"}>
      <details>
        <summary>
          <Quote size={14} />
          <span>
            <strong title={caption}>{caption}</strong>
            <small>{brief}</small>
          </span>
          <ChevronDown size={14} />
        </summary>
        <pre>
          {details && details + "\n"}
          {text}
        </pre>
      </details>
      <div className="reference-actions">
        {source && source.kind !== "selection" && (
          <button
            type="button"
            title={unavailable || "查看来源"}
            aria-label="查看来源"
            disabled={!!unavailable}
            onClick={() =>
              source.kind === "command" ? locateCommand(source, source.topicId) : locateMessage(source)
            }
          >
            <ArrowUpRight size={15} />
          </button>
        )}
        {onRemove && (
          <button type="button" aria-label="移除引用" title="移除引用" onClick={onRemove}>
            <X size={15} />
          </button>
        )}
      </div>
      {(stale || unavailable || warnings.length > 0) && (
        <p role="status">
          {stale ? "目标已变化，请移除后重新引用" : [unavailable, ...warnings].filter(Boolean).join(" · ")}
        </p>
      )}
    </div>
  );
}
