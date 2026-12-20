import {
  Columns2,
  Copy,
  PanelLeft,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  WORKSPACE_TAB_COLORS,
  type WorkspaceSplitSide,
  type WorkspaceTab,
} from "../shared/workspaceTabs";
import "./WorkspaceTabContextMenu.css";

const MENU_WIDTH = 228;
const MARGIN = 8;

export default function WorkspaceTabContextMenu({
  tab,
  title,
  x,
  y,
  canSplit,
  split,
  canCloseOthers,
  onSplit,
  onClearSplit,
  onTogglePin,
  onCopyId,
  onClose,
  onCloseOthers,
  onRename,
  onColor,
  onDismiss,
}: {
  tab: WorkspaceTab;
  title: string;
  x: number;
  y: number;
  canSplit: boolean;
  split: boolean;
  canCloseOthers: boolean;
  onSplit: (side: WorkspaceSplitSide) => void;
  onClearSplit: () => void;
  onTogglePin: () => void;
  onCopyId: () => void;
  onClose: () => void;
  onCloseOthers: () => void;
  onRename: () => void;
  onColor: (color: string | null) => void;
  onDismiss: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [submenuSide, setSubmenuSide] = useState<"right" | "left">("right");

  useEffect(() => {
    const menu = menuRef.current;
    const width = menu?.offsetWidth ?? MENU_WIDTH;
    const height = menu?.offsetHeight ?? 320;
    let left = x;
    let top = y;
    if (left + width > window.innerWidth - MARGIN) left = window.innerWidth - width - MARGIN;
    if (top + height > window.innerHeight - MARGIN) top = window.innerHeight - height - MARGIN;
    if (left < MARGIN) left = MARGIN;
    if (top < MARGIN) top = MARGIN;
    setPos({ left, top });
    setSubmenuSide(left + width + 148 > window.innerWidth - MARGIN ? "left" : "right");
  }, [x, y]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    const onPointer = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) onDismiss();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("resize", onDismiss);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("resize", onDismiss);
    };
  }, [onDismiss]);

  const run = (action: () => void) => {
    action();
    onDismiss();
  };

  return createPortal(
    <div
      ref={menuRef}
      className="workspace-tab-menu"
      style={{ left: pos.left, top: pos.top }}
      role="menu"
      aria-label={`${title} 标签操作`}
    >
      {!split && (
        <div
          className={`workspace-tab-menu-item has-sub${canSplit ? "" : " disabled"}`}
          onMouseEnter={() => canSplit && setSubmenuOpen(true)}
          onMouseLeave={() => setSubmenuOpen(false)}
        >
          <Columns2 size={14} />
          <span>将标签页移至拆分</span>
          <span className="workspace-tab-menu-arrow">›</span>
          {submenuOpen && canSplit && (
            <div className={`workspace-tab-submenu ${submenuSide}`} role="menu">
              <button type="button" role="menuitem" onClick={() => run(() => onSplit("left"))}>
                <PanelLeft size={14} />
                左侧
              </button>
              <button type="button" role="menuitem" onClick={() => run(() => onSplit("right"))}>
                <PanelRight size={14} />
                右侧
              </button>
            </div>
          )}
        </div>
      )}
      {split && (
        <button type="button" className="workspace-tab-menu-item" role="menuitem" onClick={() => run(onClearSplit)}>
          <Columns2 size={14} />
          <span>取消拆分</span>
        </button>
      )}
      <div className="workspace-tab-menu-sep" />
      <button type="button" className="workspace-tab-menu-item" role="menuitem" onClick={() => run(onTogglePin)}>
        {tab.pinned ? <PinOff size={14} /> : <Pin size={14} />}
        <span>{tab.pinned ? "取消固定" : "固定标签"}</span>
      </button>
      <button type="button" className="workspace-tab-menu-item" role="menuitem" onClick={() => run(onCopyId)}>
        <Copy size={14} />
        <span>复制标签页 ID</span>
      </button>
      <div className="workspace-tab-menu-sep" />
      <button type="button" className="workspace-tab-menu-item" role="menuitem" onClick={() => run(onClose)}>
        <X size={14} />
        <span>关闭</span>
        <kbd>⌘W</kbd>
      </button>
      <button
        type="button"
        className="workspace-tab-menu-item"
        role="menuitem"
        disabled={!canCloseOthers}
        onClick={() => run(onCloseOthers)}
      >
        <X size={14} />
        <span>关闭其他</span>
      </button>
      <div className="workspace-tab-menu-sep" />
      <button type="button" className="workspace-tab-menu-item" role="menuitem" onClick={() => run(onRename)}>
        <Pencil size={14} />
        <span>更改标题</span>
        <kbd>⌘R</kbd>
      </button>
      <div className="workspace-tab-menu-colors">
        <div className="workspace-tab-menu-colors-label">标签颜色</div>
        <div className="workspace-tab-menu-swatches">
          <button
            type="button"
            className={`workspace-tab-swatch none${tab.color ? "" : " selected"}`}
            aria-label="无颜色"
            onClick={() => run(() => onColor(null))}
          />
          {WORKSPACE_TAB_COLORS.map((color) => (
            <button
              key={color.id}
              type="button"
              className={`workspace-tab-swatch${tab.color === color.value ? " selected" : ""}`}
              style={{ background: color.value }}
              aria-label={color.label}
              onClick={() => run(() => onColor(color.value))}
            />
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
