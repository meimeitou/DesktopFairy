import { ArrowLeft, ChevronRight, Folder, X } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { resourceRequest, useFiles } from "./actions";
import { directoryPath, directoryQuery, matchDirectories, windowsDirectoryInput } from "./directorySearch";

interface Props {
  hostId: string;
  initialPath: string;
  onPick: (path: string) => void;
  onCancel: () => void;
}

export function DirectoryPicker({hostId, initialPath, onPick, onCancel}: Props) {
  const windows = hostId === "local" && window.electronAPI.isWindows;
  const initial = windows ? windowsDirectoryInput(initialPath) : initialPath;
  const absolute = /^\/|^~(\/|$)/.test(initial) || (windows && /^[A-Za-z]:\//.test(initial));
  const [folder, setFolder] = useState(absolute ? directoryPath("~", initial, windows) : "~");
  const [draft, setDraft] = useState<string | null>(!absolute && initial ? initial : null);
  const [pickerError, setPickerError] = useState("");
  const [picking, setPicking] = useState(false);
  const [cursor, setCursor] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const id = useId();
  const current = useFiles(hostId, folder, true, "directories");
  const base = current.list?.path ?? folder;
  const {parent, query} = directoryQuery(base, draft ?? "", windows);
  const other = useFiles(hostId, parent, parent !== base, "directories", 180);
  const {list, error} = parent === base ? current : other;
  const matches = useMemo(() => matchDirectories(list?.entries ?? [], query), [list, query]);
  const index = cursor >= 0 ? cursor : query && matches.length ? 0 : -1;
  const selected = matches[index];
  const childPath = (name: string) => list.path.replace(/\/$/, "") + "/" + name;
  const chosen = selected ? childPath(selected.name) : !query ? list?.path : undefined;
  const value = draft ?? base.replace(/\/$/, "") + "/";
  const location = list?.path ?? parent;
  const up = directoryPath(location, "..", windows);

  function edit(text: string | null) {
    setPickerError("");
    setDraft(windows && text ? windowsDirectoryInput(text) : text);
    setCursor(-1);
  }
  async function pickDirectory() {
    setPickerError("");
    setPicking(true);
    try {
      const result = await resourceRequest<{path?: string}>(hostId, list?.path ?? "", "pick-directory");
      if (result.path) onPick(result.path);
    } catch (error) {
      setPickerError(error.message);
    } finally { setPicking(false); }
  }
  function open(path: string) {
    setFolder(path);
    edit(null);
    input.current.focus();
  }
  useLayoutEffect(() => {
    if (draft === null && document.activeElement === input.current) input.current.select();
  }, [base, draft]);
  useLayoutEffect(() => {
    if (index < 0) results.current.scrollTop = 0;
    else results.current.children[index]?.scrollIntoView({block:"nearest"});
  }, [index, list, query]);

  return <>
    <div className="dbody dirPicker">
      <div className="location flex">
        <button className="ico" disabled={location === up} title="返回上级目录"
          onClick={() => open(up)}><ArrowLeft size={16} /></button>
        <input ref={input} autoFocus className="mono grow" role="combobox" aria-label="搜索目录或输入路径"
          autoComplete="off" spellCheck={false} aria-autocomplete="list" aria-controls={id} aria-expanded
          aria-activedescendant={selected ? id + "-" + index : undefined}
          placeholder="输入目录名或路径" value={value} onChange={e => edit(e.target.value)}
          onPaste={e => {
            const raw = e.clipboardData.getData("text/plain").trim();
            const text = windows ? windowsDirectoryInput(raw) : raw;
            if (/^\/|^~\//.test(text) || (windows && /^(?:[A-Za-z]:\/|~$)/.test(text))) { e.preventDefault(); edit(text); }
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) { e.stopPropagation(); return; }
            if (e.key === "Escape" && draft !== null) {
              e.stopPropagation();
              edit(null);
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (matches.length) setCursor(e.key === "ArrowDown" ? (index + 1) % matches.length :
                index <= 0 ? matches.length - 1 : index - 1);
            } else if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              if (selected) open(chosen);
              else if (draft && !query) open(parent);
              else if (query && draft?.includes("/")) open(directoryPath(base, draft, windows));
              else if (chosen) onPick(chosen);
            }
          }} />
        {draft !== null && <button className="ico" title="清除搜索" onClick={() => open(folder)}><X size={14} /></button>}
      </div>
      <div className="dirHint flex faint">
        {draft !== null
          ? <span className="grow cut dirPath" dir="rtl" title={location}><bdi dir="ltr">{location}</bdi></span>
          : <span className="grow cut">输入目录名或路径搜索</span>}
        <span>↑↓ 选择 · ↵ 进入</span>
      </div>
      <div className="flist dirResults" ref={results} id={id} role="listbox" aria-label="目录列表" aria-busy={!list && !error}>
        {matches.map((entry,i) => {
          const path = childPath(entry.name);
          return <div className="file flex" key={entry.name}>
            <button type="button" className={"grow" + (i === index ? " on" : "")} title={path}
              id={id+"-"+i} role="option" aria-selected={i === index} tabIndex={-1} onClick={() => open(path)}>
              <Folder size={16} className="folderI" /><span className="cut">{entry.name}</span>
              <span className="grow" /><ChevronRight size={13} />
            </button>
          </div>;
        })}
        {!matches.length && <div role="status" className={"empty break" + (error ? " red" : "")}>
          {error || (!list ? "正在读取目录…" : query ? "没有匹配的目录" : "无子目录")}
        </div>}
      </div>
    </div>
    {pickerError && <div className="formError break" role="alert">{pickerError}</div>}
    <footer>
      {windows && <button className="weak" disabled={picking} onClick={pickDirectory}>系统选取目录</button>}
      <span className="grow cut faint" title={chosen}>{selected?.name}</span>
      <button className="weak" onClick={onCancel}>取消</button>
      <button className="primary" title={chosen} disabled={!chosen} onClick={() => onPick(chosen)}>选择此目录</button>
    </footer>
  </>;
}
