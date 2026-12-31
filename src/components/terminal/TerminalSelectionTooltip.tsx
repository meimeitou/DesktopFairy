import { Bot, Copy, MessageSquare, Search, Sparkles } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface Props {
  text: string;
  x: number;
  y: number;
  onAsk: () => void;
  onDiagnose: () => void;
  onAddToChat: () => void;
  onReference: () => void;
  onClose: () => void;
}

const MARGIN = 8;

export default function TerminalSelectionTooltip({
  text,
  x,
  y,
  onAsk,
  onDiagnose,
  onAddToChat,
  onReference,
  onClose,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y + MARGIN });

  useLayoutEffect(() => {
    const tooltip = ref.current;
    const container = tooltip?.offsetParent;
    if (!tooltip || !(container instanceof HTMLElement)) return;

    const updatePosition = () => {
      // The terminal shrinks when its assistant opens or is resized. Keep the
      // whole menu inside that clipping boundary, using its rendered size.
      const maxLeft = Math.max(MARGIN, container.clientWidth - tooltip.offsetWidth - MARGIN);
      const maxTop = Math.max(MARGIN, container.clientHeight - tooltip.offsetHeight - MARGIN);
      const left = Math.max(MARGIN, Math.min(x, maxLeft));
      const below = y + MARGIN;
      const top = Math.max(
        MARGIN,
        Math.min(below > maxTop ? y - tooltip.offsetHeight - MARGIN : below, maxTop),
      );
      setPos((prev) => prev.left === left && prev.top === top ? prev : { left, top });
    };

    updatePosition();
    const observer = new ResizeObserver(updatePosition);
    observer.observe(container);
    observer.observe(tooltip);
    return () => observer.disconnect();
  }, [x, y]);

  useEffect(() => {
    const handleScroll = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      onClose();
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("keydown", handleKey);
    };
  }, [onClose]);

  const handleCopy = () => {
    void navigator.clipboard.writeText(text);
    onClose();
  };

  return (
    <div
      ref={ref}
      className="terminal-selection-tooltip"
      role="group"
      aria-label="终端选区操作"
      style={{ left: pos.left, top: pos.top }}
    >
      <button type="button" className="terminal-context-menu-item" onClick={onAsk}>
        <Sparkles size={16} />询问智能体
      </button>
      <button type="button" className="terminal-context-menu-item" onClick={onDiagnose} title="将选区加入排障草稿">
        <Search size={16} />排查选中内容
      </button>
      <button type="button" className="terminal-context-menu-item" onClick={onAddToChat} title="发送到 AI 助手输入框">
        <MessageSquare size={16} />引用到当前对话
      </button>
      <button type="button" className="terminal-context-menu-item" onClick={onReference}>
        <Bot size={16} />引用到智能体…
      </button>
      <div className="terminal-context-menu-divider" />
      {/* 保留 xterm 焦点，避免向开启焦点上报的 TUI 发送失焦事件并触发重绘。 */}
      <button
        type="button"
        className="terminal-context-menu-item"
        onMouseDown={(event) => event.preventDefault()}
        onClick={handleCopy}
        title="复制到剪贴板"
      >
        <Copy size={16} />
        <span>复制</span>
      </button>
    </div>
  );
}
