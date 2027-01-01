import { canOpenTerminal } from "../../shared/terminalSupport";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuTrigger, Switch,
} from "@cherrystudio/ui";
import {
  ArrowUpRight, ChevronRight, Ellipsis, Globe2, History, MessageSquare, Monitor, Pin, PinOff, Plug, Plus,
  Puzzle, Search, SearchX, Server, SlidersHorizontal, SquareTerminal, X, type LucideIcon,
} from "lucide-react";
import type { WorkbenchController } from "../../hooks/useWorkbench";
import { setSettings } from "../../shared/settingsStore";
import { recentTime, type Recent, type RecentKind } from "../../shared/workbench";
import { openWorkspaceSettings } from "../../shared/workspaceNav";
import AgentAvatar from "../AgentAvatar";

const icons: Record<RecentKind, LucideIcon> = { chat: MessageSquare, term: SquareTerminal, web: Globe2, ssh: Server, pi: Puzzle };
type Props = { controller: WorkbenchController };
type DialogProps = Props & { onCommands: () => void };

function RecentRow({ item, controller: c, now }: Props & { item: Recent; now: number }) {
  const [open, setOpen] = useState(false);
  const agent = c.settings.agents.find(a => a.id === item.agentId);
  const Icon = icons[item.kind];
  const visit = () => c.openGroup([item]);
  return <div className={"wb-row " + item.kind} onContextMenu={e => { e.preventDefault(); setOpen(true); }}>
    <button className="wb-visit" onClick={visit} title={item.title}>
      <span className="wb-box"><Icon size={16}/></span>
      <span className="wb-title">{item.title}</span>
      {item.pinned && <Pin size={13}/>}
      <span className="wb-source">
        {agent && <AgentAvatar avatar={agent.avatar} seed={agent.id} tile className="wb-avatar"/>}
        <span>{item.detail}</span>
      </span>
      <time>{recentTime(item.at, now)}</time>
      <ArrowUpRight className="wb-go" size={16}/>
    </button>
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild><button className="wb-options" aria-label={item.title + "的更多操作"}><Ellipsis size={16}/></button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} className="workspace-create-menu">
        <DropdownMenuItem onSelect={visit}><ArrowUpRight size={15}/>打开</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => c.updateRecent(item, false)}>
          {item.pinned ? <PinOff size={15}/> : <Pin size={15}/>}{item.pinned ? "取消置顶" : "置顶"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => c.updateRecent(item, true)}><X size={15}/>从最近使用中移除</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}

export function RecentList({ items, controller, now }: Props & { items: Recent[]; now: number }) {
  return <div className="wb-rows">
    {items.map(item => <RecentRow key={item.key} item={item} controller={controller} now={now}/>)}
  </div>;
}

function Picker({ controller: c, onCommands }: DialogProps) {
  const hostsOnly = c.modal === "hosts";
  const searching = c.modal === "search";
  const [query, setQuery] = useState("");
  const [now] = useState(Date.now);
  const [filter, setFilter] = useState("all");
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const matches = (value: string) => value.toLowerCase().includes(query.trim().toLowerCase());
  const enabled = (kind: string) => filter === "all" || filter === kind;
  const agents = searching && enabled("chat") ? c.settings.agents.filter(a => matches(a.name)) : [];
  const hosts = (hostsOnly || (searching && enabled("ssh"))) ? c.settings.sshHosts.filter(h => matches([h.name, h.user, h.host, h.group].join(" "))) : [];
  const local = hostsOnly && canOpenTerminal() && matches("本机 localhost");
  const pool = searching && query.trim() ? c.searchable : c.recent;
  const items = hostsOnly ? [] : pool.filter(i => enabled(i.kind) && matches([i.title, i.detail, i.url].join(" ")));
  const addHost = () => { c.setModal(null); openWorkspaceSettings({ tab: "ssh", addHost: true }); };
  function move(step: number) {
    const rows = [...list.current!.querySelectorAll<HTMLButtonElement>(".wb-visit,.wb-entry")];
    if (!rows.length) return;
    const current = rows.findIndex(row => row.classList.contains("picked"));
    const next = step === 0 ? 0 : (current + step + rows.length) % rows.length;
    rows.forEach((row, i) => row.classList.toggle("picked", next === i));
    rows[next].scrollIntoView({ block: "nearest" });
  }
  useEffect(() => { list.current!.scrollTop = 0; move(0); }, [filter, query, c.recent]);
  return <>
    <div className="wb-picker">
      <label><Search size={16}/>
        <input ref={input} autoFocus value={query} placeholder={hostsOnly ? "搜索主机名称、地址或用户名" : searching ? "搜索对话、智能体、主机和网页" : "搜索最近打开的内容"}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") list.current?.querySelector<HTMLButtonElement>(".picked")?.click();
            if (["ArrowDown", "ArrowUp"].includes(event.key)) {
              event.preventDefault(); move(event.key === "ArrowDown" ? 1 : -1);
            }
          }}/>
        <kbd>Esc</kbd>
      </label>
      {!hostsOnly && <div className="wb-filters">
        {Object.entries({ all: "全部", chat: "对话", ...(canOpenTerminal() && { term: "终端" }), ssh: "主机", web: "网页" }).map(([id, text]) =>
          <button key={id} aria-pressed={filter === id} onClick={() => { setFilter(id); input.current?.focus(); }}>{text}</button>)}
      </div>}
      <div ref={list} className="wb-results">
        {!!agents.length && <div className="wb-label">智能体</div>}
        {agents.map(a => <button key={a.id} className="wb-entry" onClick={() => void c.start({ text: "", attachments: [] }, undefined, a.id)}>
          <AgentAvatar avatar={a.avatar} seed={a.id} tile className="wb-avatar"/><span>{a.name}</span><ChevronRight size={14}/>
        </button>)}
        {(local || !!hosts.length) && <div className="wb-label">可连接的主机</div>}
        {local && <button className="wb-entry" onClick={() => void c.start({ text: "", attachments: [] }, { kind: "local" })}>
          <span className="wb-box term"><Monitor size={16}/></span><span>本机<small>本地终端与对话</small></span><ChevronRight size={14}/>
        </button>}
        {hosts.map(h => <button key={h.id} className="wb-entry" onClick={() => void c.start({ text: "", attachments: [] }, { kind: "host", hostId: h.id })}>
          <span className="wb-box ssh"><Server size={16}/></span><span>{h.name || h.host}<small>{h.user}@{h.host}{h.port !== 22 ? ":" + h.port : ""}</small></span><ChevronRight size={14}/>
        </button>)}
        {!!items.length && <div className="wb-label">{searching ? "对话与标签页" : "最近打开"}</div>}
        <RecentList controller={c} items={items} now={now}/>
        {!local && !items.length && !agents.length && !hosts.length && <div className="wb-empty">
          <SearchX size={24}/><p>没有匹配的{hostsOnly ? "主机" : "内容"}</p>
          {!hostsOnly && query.trim() && <button className="wb-entry" onClick={() => void c.start({ text: query.trim(), attachments: [] })}>用这段文字发起对话</button>}
        </div>}
      </div>
    </div>
    <DialogFooter>
      {hostsOnly && <Button variant="ghost" onClick={addHost}><Plus size={15}/>新增主机</Button>}
      {c.notice?.action === "撤销" ? <Button variant="ghost" onClick={() => {
        c.notice?.apply?.(); c.notify(null);
      }}>撤销移除</Button> : searching && <Button variant="ghost" onClick={() => {
        c.setModal(null); onCommands();
      }}>更多命令</Button>}
      <small>↑ ↓ 选择 · ↵ {hostsOnly ? "连接" : "打开"}</small>
    </DialogFooter>
  </>;
}

function Preferences({ controller: c }: Props) {
  const [prefs, setPrefs] = useState(c.prefs);
  const [light, setLight] = useState(c.settings.uiTheme === "light");
  return <>
    <div className="wb-pref">
      {([["recent", "显示最近使用"], ["shortcuts", "显示快捷键提示"]] as const).map(([key, label]) =>
        <label key={key}>{label}<Switch checked={prefs[key]} onCheckedChange={v => setPrefs(p => ({ ...p, [key]: v }))}/></label>)}
      <label>浅色模式<Switch checked={light} onCheckedChange={setLight}/></label>
    </div>
    <DialogFooter>
      <Button variant="ghost" onClick={() => c.setModal(null)}>取消</Button>
      <Button onClick={() => {
        setSettings(s => ({ ...s, workbench: prefs, uiTheme: light ? "light" : "dark" }));
        c.setModal(null);
      }}>完成</Button>
    </DialogFooter>
  </>;
}

export function WorkbenchDialogs({ controller: c, onCommands }: DialogProps) {
  let title: string, Icon: LucideIcon, content: ReactNode;
  const host = c.reconnect.find(item => item.kind === "ssh");
  if (c.modal === "preferences") {
    title = "工作台偏好"; Icon = SlidersHorizontal;
    content = <Preferences controller={c}/>;
  } else if (c.modal === "reconnect" && host) {
    title = "重新连接主机"; Icon = Server;
    content = <>
      <div className="wb-reconnect">
        <div className="wb-entry"><span className="wb-box ssh"><Server size={16}/></span><span>{host.title}<small>{host.detail}</small></span></div>
        <p>{host.topicId ? "保留左侧对话，在右侧重新连接终端。" : "将重新建立终端会话。"}上次运行的命令不会重新执行。</p>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={() => c.setModal(null)}>取消</Button>
        <Button onClick={() => c.openGroup(c.reconnect, true)}>重新连接</Button>
      </DialogFooter>
    </>;
  } else {
    const hosts = c.modal === "hosts";
    title = hosts ? "连接主机" : c.modal === "search" ? "快速搜索" : "最近使用";
    Icon = hosts ? Plug : c.modal === "search" ? Search : History;
    content = <Picker controller={c} onCommands={onCommands}/>;
  }
  return <Dialog open onOpenChange={open => { if (!open) c.setModal(null); }}>
    <DialogContent className="wb-dialog" style={{ maxWidth: ["reconnect", "preferences"].includes(c.modal!) ? 436 : 550 }}
      onOpenAutoFocus={e => {
        const field = (e.target as HTMLElement).querySelector("input");
        if (field) { e.preventDefault(); field.focus(); }
      }}>
      <DialogHeader><DialogTitle><Icon size={18}/>{title}</DialogTitle></DialogHeader>
      {content}
    </DialogContent>
  </Dialog>;
}
