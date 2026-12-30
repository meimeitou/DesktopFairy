import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AtSign, Check, ChevronDown, Clock3, FolderGit2, Layers, Pin, RotateCcw, Server, SquareTerminal, WandSparkles, X } from "lucide-react";
import type { SlashCommand } from "../../shared/slashCommands";
import type { ResourceChoice } from "../../shared/agentResourceScope";
import { kindName, targetOf, type ResourceTarget } from "../../shared/resources";
import { Description, Tile } from "./ResourcePage";
import { useResources } from "./actions";

export interface ResourceSelection {
  target?: ResourceTarget;
  once: boolean;
  change: (choice: ResourceChoice) => void;
}

export function ResourceComposer({ selection, skills, picker, onOpen, dismiss, locked }: {
  selection: ResourceSelection; skills: SlashCommand[]; picker?: { query: string; pinByDefault?: boolean };
  onOpen: () => void; dismiss: (skillId?: string) => void; locked: boolean;
}) {
  const { hosts, projects, terminals } = useResources();
  const [scope, setScope] = useState(false);
  const [category,setCategory] = useState("全部");
  const [search,setSearch] = useState("");
  const [index,setIndex] = useState(0);
  const anchor = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const query = picker?.query;
  const open = !!picker;
  const { target, once, change } = selection;
  const Icon = !target ? Layers : target.kind === "project" ? FolderGit2 : target.kind === "host" ? Server : SquareTerminal;
  const host = hosts.find(h => h.id === target?.hostId);
  const update = (value: string) => { setSearch(value); setIndex(0); };
  const rows = [
    ...[...terminals,...projects,...hosts].map(r => ({
      id:r.kind+r.id, name:r.name, type:kindName[r.kind], meta:r.meta, icon:<Tile r={r} />, disabled:r.offline,
      choose: () => { change({ kind: picker?.pinByDefault ? "pin" : "pick", target: targetOf(r) }); dismiss(); },
    })),
    ...skills.filter(cmd => cmd.group === "skill").map(cmd => ({
      id:"skill"+cmd.id, name:cmd.label, type:"技能", meta:cmd.description, icon:<span className="tile"><WandSparkles size={16} /></span>,
      disabled:false, choose:() => dismiss(cmd.id),
    })),
  ].filter(row => (category === "全部" || category === row.type) &&
    (row.name+" "+row.meta).toLowerCase().includes(search.trim().toLowerCase()));
  const [lastQuery, setLastQuery] = useState<string>();
  if (lastQuery !== query) {
    setLastQuery(query);
    update(query ?? "");
    setCategory("全部");
    setScope(false);
  }
  useLayoutEffect(() => {
    if (!open && !scope) return;
    const el = popup.current;
    const place = () => {
      const rect = anchor.current.getBoundingClientRect();
      const x = scope ? rect.right-el.offsetWidth : (rect.left+rect.right-el.offsetWidth)/2;
      el.style.left = Math.max(8,Math.min(x,innerWidth-el.offsetWidth-8))+"px";
      el.style.bottom = Math.max(8,innerHeight-rect.top+7)+"px";
      el.style.maxHeight = Math.max(100,rect.top-15)+"px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor.current);
    window.addEventListener("resize",place);
    return () => { observer.disconnect(); window.removeEventListener("resize",place); };
  },[open,scope]);
  useEffect(() => {
    if (!scope && !open) return;
    function close(e: Event) {
      if (e.type === "pointerdown" && popup.current?.contains(e.target as Node)) return;
      if (e.type === "keydown" && (e as KeyboardEvent).key !== "Escape") return;
      if (e.type === "keydown") { e.preventDefault(); e.stopPropagation(); }
      setScope(false);
      if (open) dismiss();
    }
    document.addEventListener("pointerdown",close,true);
    document.addEventListener("keydown",close,true);
    return () => {
      document.removeEventListener("pointerdown",close,true);
      document.removeEventListener("keydown",close,true);
    };
  },[open,scope,dismiss]);
  useEffect(() => { popup.current?.querySelector(".hi")?.scrollIntoView({block:"nearest"}); },[index]);
  return <div className="df-res resource-context" ref={anchor}>
    <div className="context flex">
      <button className={"target"+(target ? " iris" : "")} disabled={locked} title="选择本对话的主机、项目或终端" onClick={onOpen}>
        <Icon size={15} /><span className="cut">{target?.name || "选择主机、项目或终端"}</span><ChevronDown size={12} />
      </button>
      {target && <span className="where cut">{target.kind === "host" ? "主机" : host?.name}</span>}
      <span className="grow" />
      {target ? <button className="scope" disabled={locked} title="作用范围" onClick={() => setScope(true)}>
        {once ? <Clock3 size={13} /> : <Pin size={13} />}{once ? "仅本次" : "本对话"}<ChevronDown size={11} />
      </button> : <span className="small mut">普通对话</span>}
    </div>
    {(scope || open) && createPortal(<div className="df-res">
      <div ref={popup} className={scope ? "float" : "float pop-pick"} onKeyDown={e => e.stopPropagation()}>
        {scope ? <>
          <div className="cap">作用范围</div>
          <button className="option" onClick={() => { change({ kind: "once", target }); setScope(false); }}><Clock3 size={15} />仅本次任务{once && <Check size={15} />}</button>
          <button className="option" onClick={() => { change({ kind: "pin", target }); setScope(false); }}><Pin size={15} />固定到本对话{!once && <Check size={15} />}</button>
          <button className="option" onClick={() => { change({ kind: "clear" }); setScope(false); }}><RotateCcw size={15} />恢复普通对话</button>
        </> : <>
          <div className="filter flex"><AtSign size={16} className="iris" />
            <input className="grow" placeholder="搜索主机、项目、终端或技能" autoFocus value={search} onChange={e => update(e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || !rows.length) return;
                if (["ArrowDown","ArrowUp","Enter"].includes(e.key)) e.preventDefault();
                if (e.key === "ArrowDown") setIndex((index+1)%rows.length);
                if (e.key === "ArrowUp") setIndex((index+rows.length-1)%rows.length);
                if (e.key === "Enter" && rows[index] && !rows[index].disabled) rows[index].choose();
              }} />
            <button className="ico" title="取消选择" onClick={() => dismiss()}><X size={14} /></button>
          </div>
          <div className="groups flex">{["全部","主机","项目","终端","技能"].map(label =>
            <button key={label} className={label === category ? "on" : ""} onClick={() => { setCategory(label); setIndex(0); }}>{label}</button>)}</div>
          <div className="hits">{rows.map((item,i) =>
            <button key={item.id} className={"option result"+(i===index ? " hi" : "")} disabled={item.disabled}
              onMouseMove={() => setIndex(i)} onClick={item.choose}>
              {item.icon}<Description name={item.name} meta={item.meta} /><small>{item.disabled ? "不可用" : item.type}</small>
            </button>)}{!rows.length && <div className="empty">没有匹配的结果</div>}</div>
          <div className="keys flex"><kbd>↑↓</kbd>选择 <kbd>↵</kbd>确认<span className="grow" />{picker?.pinByDefault ? "默认固定到本对话" : "默认仅本次任务"}</div>
        </>}
      </div>
    </div>,document.body)}
  </div>;
}
