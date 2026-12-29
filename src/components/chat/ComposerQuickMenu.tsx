import { useAnchoredPanel } from "../../hooks/useAnchoredPanel";
import { Button } from "@cherrystudio/ui";
import { BookOpen, ChevronRight, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";

import KnowledgeBaseList from "../knowledge/KnowledgeBaseList";
import ComposerMcpSection, { type ComposerMcpSelection } from "./ComposerMcpSection";
import "./ComposerQuickMenu.css";

export interface ComposerQuickAction {
  key: string;
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
}

interface Props {
  actions: ComposerQuickAction[];
  mcp?: ComposerMcpSelection;
  /** 传入则菜单底部追加「知识库」可勾选列表 */
  knowledge?: {
    selectedIds: string[];
    onChange: (ids: string[]) => void;
  };
  disabled?: boolean;
}

// 面板按输入框整体定位，宽度跟随输入框。
export default function ComposerQuickMenu({
  actions,
  knowledge,
  mcp,
  disabled = false,
}: Props) {
  const [open, setOpen] = useState(false);
  const panelRef = useAnchoredPanel(open, {
    anchor: ".chat-input-dock", maxHeight: 440, onDismiss: () => setOpen(false),
  });

  const count = knowledge?.selectedIds.length ?? 0;
  // 没有可收进菜单的操作、也没有知识库 → 不渲染触发按钮
  if (actions.length === 0 && !knowledge && !mcp) return null;

  return (
    <div className="composer-quick">
      <Button
        variant="ghost"
        size="sm"
        className={`chat-tool-btn composer-quick-trigger${open ? " active" : ""}`}
        onClick={() => !disabled && setOpen((v) => !v)}
        disabled={disabled}
        aria-label="更多操作"
        aria-expanded={open}
        aria-haspopup="menu"
        title="更多操作"
      >
        <Plus size={16} />
        {count > 0 && <span className="composer-quick-count">{count}</span>}
      </Button>
      {open && (
        <div ref={panelRef} className="composer-quick-panel" role="menu" aria-label="更多操作">
          <div className="composer-quick-panel-body">
            {actions.map((action) => (
              <button
                type="button"
                role="menuitem"
                key={action.key}
                className={`composer-quick-row${action.danger ? " danger" : ""}`}
                disabled={action.disabled}
                onClick={() => {
                  setOpen(false);
                  action.onSelect();
                }}
              >
                {action.icon}
                {action.label}
              </button>
            ))}
            {mcp && <ComposerMcpSection key={mcp.topicId} {...mcp} onOpenSettings={() => setOpen(false)} />}
            {knowledge && (
              <details className="composer-quick-group">
                <summary className="composer-quick-row composer-quick-group-heading">
                  <BookOpen size={16} aria-hidden />
                  <span>知识库 · 已选 {count}</span>
                  <ChevronRight size={14} aria-hidden />
                </summary>
                <div className="composer-quick-group-content">
                  <KnowledgeBaseList
                    selectedIds={knowledge.selectedIds}
                    onChange={knowledge.onChange}
                    disabled={disabled}
                  />
                </div>
              </details>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
