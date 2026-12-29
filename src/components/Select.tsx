import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { ChevronDown } from "lucide-react";
import { useAnchoredPanel } from "../hooks/useAnchoredPanel";
import "./Select.css";

export interface SelectOption {
  key: string;
  label: string;
}

export interface SelectProps {
  options: SelectOption[];
  value: string;
  onChange: (key: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** 对外暴露的无障碍标签（无可见 label 时使用） */
  "aria-label"?: string;
  /** 关联外部可见 label 的 id */
  "aria-labelledby"?: string;
}

/**
 * 自建下拉框：选项面板向上/向下展开，随触发器宽度。
 * 视觉沿用 ModelSelector 面板语言。
 */
export default function Select({
  options,
  value,
  onChange,
  placeholder = "请选择",
  disabled = false,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledby,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useAnchoredPanel<HTMLUListElement>(open, { maxHeight: 240, onDismiss: () => setOpen(false) });
  const uid = useId().replace(/:/g, "");
  const listboxId = `df-select-${uid}-listbox`;

  const selectedIndex = options.findIndex((o) => o.key === value);
  const selectedLabel =
    selectedIndex >= 0 ? options[selectedIndex].label : placeholder;

  const commit = useCallback(
    (key: string) => {
      onChange(key);
      setOpen(false);
      triggerRef.current?.focus();
    },
    [onChange],
  );

  const openList = () => {
    setActiveIndex(Math.max(0, selectedIndex));
    setOpen(true);
  };

  // Keep active option in view while navigating.
  useEffect(() => {
    if (!open || activeIndex === null) return;
    const items = listRef.current?.querySelectorAll("li");
    items?.[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, listRef]);

  const moveActive = (delta: number) => {
    if (!options.length) return;
    setActiveIndex((prev) => {
      if (prev === null) return delta > 0 ? 0 : options.length - 1;
      return (prev + delta + options.length) % options.length;
    });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        openList();
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        moveActive(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        moveActive(-1);
        break;
      case "Home":
        e.preventDefault();
        if (options.length) setActiveIndex(0);
        break;
      case "End":
        e.preventDefault();
        if (options.length) setActiveIndex(options.length - 1);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        if (activeIndex !== null && options[activeIndex])
          commit(options[activeIndex].key);
        break;
    }
  };

  return (
    <div
      className={`df-select${open ? " open" : ""}${
        disabled ? " disabled" : ""
      }`}
    >
      <button
        type="button"
        className="df-select-trigger"
        onClick={() => open ? setOpen(false) : openList()}
        onKeyDown={onKeyDown}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledby}
        ref={triggerRef}
      >
        <span
          className={`df-select-value${selectedIndex >= 0 ? "" : " placeholder"}`}
        >
          {selectedLabel}
        </span>
        <span className="df-select-caret" aria-hidden="true">
          <ChevronDown size={10} />
        </span>
      </button>
      {open && (
        <ul className="df-select-list" role="listbox" id={listboxId} ref={listRef}>
          {options.map((opt, i) => (
            <li key={opt.key} role="option" aria-selected={i === selectedIndex}>
              <button
                type="button"
                className={`df-select-option${i === selectedIndex ? " selected" : ""}${
                  i === activeIndex ? " active" : ""
                }`}
                onMouseEnter={() => setActiveIndex(i)}
                onClick={(event) => {
                  // FormItem wraps controls in a label. Closing removes this
                  // button before the label's default activation, which would
                  // otherwise click the trigger and reopen the menu.
                  event.preventDefault();
                  commit(opt.key);
                }}
              >
                {opt.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
