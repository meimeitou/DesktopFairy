import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, FolderOpen, History, X } from "lucide-react";
import { sidebarLayout, type ToolsPage } from "../../shared/terminalToolsSidebar";
import "./TerminalToolsSidebar.css";

const pages = [
  ["files", "文件", FolderOpen],
  ["history", "命令", History],
  ["forward", "转发", ArrowLeftRight],
] as const;

export default function TerminalToolsSidebar({
  host,
  page,
  ssh,
  change,
  slot,
  children,
}: {
  host: HTMLElement;
  page: ToolsPage;
  ssh: boolean;
  change: (page?: ToolsPage) => void;
  slot: (node: HTMLDivElement | null) => void;
  children: ReactNode;
}) {
  const [width, setWidth] = useState(() => Number(localStorage.getItem("sf.width")) || 320);
  useLayoutEffect(() => {
    const resize = () => {
      const size = sidebarLayout(host.clientWidth, width);
      host.style.setProperty("--sf-width", size.width + "px");
      host.toggleAttribute("data-sf-docked", size.docked);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host, { box: "border-box" });
    return () => {
      observer.disconnect();
      host.style.removeProperty("--sf-width");
      host.removeAttribute("data-sf-docked");
    };
  }, [host, width]);

  return createPortal(
    <aside
      className="terminal-tools"
      aria-label="终端工具"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          change();
        }
      }}
    >
      <div
        className="sf-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整侧栏宽度"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const next = sidebarLayout(host.clientWidth, host.getBoundingClientRect().right - e.clientX);
          if (next.docked) setWidth(next.width);
        }}
        onPointerUp={() => localStorage.setItem("sf.width", String(width))}
      />
      <nav aria-label="终端工具页">
        {pages.map(
          ([key, title, Icon]) =>
            (ssh || key !== "forward") && (
              <button
                key={key}
                data-page={key}
                aria-pressed={key === page}
                onClick={() => {
                  if (key !== page) change(key);
                }}
              >
                <Icon size={15} />
                {title}
              </button>
            ),
        )}
        <button className="tt-close" title="关闭" aria-label="收起终端侧栏" onClick={() => change()}>
          <X size={15} />
        </button>
      </nav>
      <div className={page === "files" ? "tt-body" : "tt-body tt-content"} ref={slot}>
        {children}
      </div>
    </aside>,
    host,
  );
}
