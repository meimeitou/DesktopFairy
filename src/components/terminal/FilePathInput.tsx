import { useAnchoredPanel } from "../../hooks/useAnchoredPanel";
import { useEffect, useId, useMemo, useState, type Ref } from "react";
import { File, Folder } from "lucide-react";
import { pathMatches, pathQuery, type Listing, type Match } from "./filePathSearch";

interface Props {
  ref: Ref<HTMLInputElement>;
  local?: boolean;
  hidden?: boolean;
  directoriesOnly?: boolean;
  value: string;
  current?: Listing;
  list: (dir: string) => Promise<Listing>;
  change: (value: string) => void;
  cancel: () => void;
  submit: () => void;
  navigate: (path: string) => void;
  openFile: (path: string) => void;
}

export default function FilePathInput({
  ref, local = false, hidden = true, directoriesOnly = false,
  value, current, list, change, cancel, submit, navigate, openFile,
}: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const options = useAnchoredPanel(open, { maxHeight: 260, prefer: "below" });
  const [index, setIndex] = useState(-1);
  const [result, setResult] = useState<{ parent: string; listing?: Listing; error?: string }>();
  const folder = current?.folder ?? "";
  const { parent, query } = pathQuery(value, folder, local, window.electronAPI.isWindows);
  const lookup = open && parent !== folder ? parent : "";

  // A suggestion request must never navigate the panel or overwrite a newer path.
  useEffect(() => {
    if (!lookup) return;
    let active = true;
    const timer = setTimeout(() => {
      list(lookup).then(listing => {
        if (active) setResult({ parent: lookup, listing });
      }).catch(() => {
        if (active) setResult({ parent: lookup, error: "无法读取该目录" });
      });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [lookup, list]);

  const response = result?.parent === lookup ? result : undefined;
  const listing = lookup ? response?.listing : current;
  const items = useMemo(() => open && listing ? pathMatches(listing, query, hidden, directoriesOnly) : [],
    [open, listing, query, hidden, directoriesOnly]);
  const selected = items[index];
  useEffect(() => {
    if (index < 0) options.current?.scrollTo(0, 0);
    else options.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index, items, options]);

  function close() {
    setOpen(false);
    setIndex(-1);
    setResult(undefined);
  }
  function edit(text: string) {
    change(text);
    setOpen(true);
    setIndex(-1);
  }
  function choose(item: Match) {
    close();
    if (item.directory) navigate(item.path);
    else {
      cancel();
      openFile(item.path);
    }
  }

  const label = local ? "本机目录" : "远程目录";
  return (
    <div className="sf-path-input">
      <input
        ref={ref} value={value} title={value} placeholder={"输入" + label + "或文件名"}
        role="combobox" aria-label={label} aria-autocomplete="list" autoComplete="off" spellCheck={false}
        aria-expanded={open} aria-controls={open ? id : undefined}
        aria-activedescendant={selected ? id + "-" + index : undefined}
        onClick={() => setOpen(true)}
        onBlur={close}
        onChange={event => edit(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && (open || value !== folder)) {
            event.preventDefault();
            event.stopPropagation();
            close();
            cancel();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            const down = event.key === "ArrowDown";
            if (!items.length) setIndex(down ? 0 : -1);
            else if (!selected) setIndex(down ? 0 : items.length - 1);
            else setIndex((index + (down ? 1 : -1) + items.length) % items.length);
          } else if (event.key === "Tab" && !event.shiftKey && open && items.length) {
            const item = selected ?? items[0];
            if (item.path === value && !item.directory) return;
            event.preventDefault();
            edit(item.path + (item.directory ? (local && window.electronAPI.isWindows ? "\\" : "/") : ""));
          } else if (event.key === "Enter") {
            event.preventDefault();
            const target = selected ?? items.find(item => item.name === query);
            if (target) choose(target);
            else {
              close();
              submit();
            }
          }
        }}
      />
      {open && (
        <div ref={options} id={id} role="listbox" className="sf-path-options"
          aria-label={label + "候选"} onMouseDown={event => {
            // Split-pane activation would move focus to xterm before the click.
            event.preventDefault();
            event.stopPropagation();
          }}>
          {items.map((item, i) => {
            const Icon = item.directory ? Folder : File;
            return (
              <button key={item.path} id={id + "-" + i} type="button" role="option" tabIndex={-1}
                aria-selected={i === index} title={item.path} onClick={() => choose(item)}>
                <Icon size={14} />
                <span>{item.name}{item.directory && "/"}</span>
              </button>
            );
          })}
          {!items.length && <div role="status">{response?.error ?? (!listing && lookup ? "正在读取目录…" : "没有匹配项")}</div>}
        </div>
      )}
    </div>
  );
}
