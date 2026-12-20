import { useEffect, useMemo, useRef, useState } from "react";
import { filterCommands, type CommandItem } from "../shared/commandPalette";
import "./CommandPalette.css";

const KIND_LABEL: Record<CommandItem["kind"], string> = {
  topic: "会话",
  terminal: "终端",
  settings: "设置",
  knowledge: "知识库",
  view: "页面",
  browser: "浏览器",
};

export default function CommandPalette({
  open,
  items,
  onClose,
  onPick,
}: {
  open: boolean;
  items: CommandItem[];
  onClose: () => void;
  onPick: (item: CommandItem) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useMemo(() => filterCommands(items, query), [items, query]);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  return (
    <div className="command-palette-backdrop" onClick={onClose}>
      <div
        className="command-palette"
        role="dialog"
        aria-label="跳转到"
        onClick={(event) => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          value={query}
          placeholder="跳转到会话、终端、设置或知识库…"
          aria-label="跳转搜索"
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((value) => Math.min(results.length - 1, value + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((value) => Math.max(0, value - 1));
            } else if (event.key === "Enter" && results[active]) {
              event.preventDefault();
              onPick(results[active]);
            }
          }}
        />
        <div className="command-palette-list" role="listbox">
          {results.length === 0 ? (
            <p className="command-palette-empty">没有匹配项</p>
          ) : (
            results.map((item, index) => (
              <button
                type="button"
                key={item.id}
                role="option"
                aria-selected={index === active}
                className={`command-palette-item${index === active ? " active" : ""}`}
                onMouseEnter={() => setActive(index)}
                onClick={() => onPick(item)}
              >
                <span>{item.title}</span>
                <small>{item.detail || KIND_LABEL[item.kind]}</small>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
