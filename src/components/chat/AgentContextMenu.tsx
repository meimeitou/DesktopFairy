import { Copy, MessageSquarePlus, Pencil, Settings, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import "../WorkspaceTabContextMenu.css";

import {
  PERSONAL_ASSISTANT_ID,
  type AgentConfig,
} from "../../shared/agent";

interface Props {
  agent?: AgentConfig;
  /** 锚点（视口坐标）：菜单在锚点右侧展开 */
  x: number;
  y: number;
  onDismiss: () => void;
  onNewChat?: (agentId: string) => void;
  onRename?: (agentId: string) => void;
  onEdit: (agentId: string) => void;
  onDuplicate: (agent: AgentConfig) => void;
  onRequestDelete: (agentId: string) => void;
}

export default function AgentContextMenu({
  agent,
  x,
  y,
  onDismiss,
  onNewChat,
  onRename,
  onEdit,
  onDuplicate,
  onRequestDelete,
}: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const margin = 8;
    menu.style.left = `${Math.max(margin, Math.min(x, window.innerWidth - menu.offsetWidth - margin))}px`;
    menu.style.top = `${Math.max(margin, Math.min(y, window.innerHeight - menu.offsetHeight - margin))}px`;
  }, [x, y, agent, onNewChat, onRename]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onDismiss);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onDismiss);
    };
  }, [onDismiss]);

  if (!agent) return null;
  const locked = agent.id === PERSONAL_ASSISTANT_ID;
  return createPortal(
    <div ref={menuRef} className="workspace-tab-menu" role="menu" aria-label={`${agent.name} 智能体操作`}>
      {onNewChat && (
        <>
          <button type="button" className="workspace-tab-menu-item" role="menuitem" onClick={() => onNewChat(agent.id)}>
            <MessageSquarePlus size={14} />
            <span>新对话</span>
          </button>
          <div className="workspace-tab-menu-sep" role="separator" />
        </>
      )}
      {onRename && (
        <button type="button" className="workspace-tab-menu-item" role="menuitem" onClick={() => onRename(agent.id)}>
          <Pencil size={14} />
          <span>重命名</span>
        </button>
      )}
      <button type="button" className="workspace-tab-menu-item" role="menuitem" onClick={() => onEdit(agent.id)}>
        <Settings size={14} />
        <span>智能体设置…</span>
      </button>
      <button type="button" className="workspace-tab-menu-item" role="menuitem" onClick={() => onDuplicate(agent)}>
        <Copy size={14} />
        <span>复制</span>
      </button>
      <div className="workspace-tab-menu-sep" role="separator" />
      <button
        type="button"
        className="workspace-tab-menu-item"
        role="menuitem"
        disabled={locked}
        title={locked ? "默认智能体不可删除" : undefined}
        style={locked ? undefined : { color: "var(--rust)" }}
        onClick={() => onRequestDelete(agent.id)}
      >
        <Trash2 size={14} />
        <span>删除智能体</span>
      </button>
    </div>,
    document.body,
  );
}
