import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowUp, ArrowUpRight, AtSign, Check, ChevronDown, ChevronRight, EyeOff, Globe2, Heart, History, MessageSquarePlus,
  Monitor, Paperclip, Plus, Puzzle, Search, Server, Settings, Slash, SquareTerminal, X,
} from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Popover, PopoverAnchor, PopoverContent, warning,
} from "@cherrystudio/ui";
import type { WorkbenchController } from "../../hooks/useWorkbench";
import type { ChatAttachment } from "../../shared/chatAttachments";
import type { HostConnectTarget } from "../../shared/hostWorkspace";
import { workbenchGreeting, workbenchUrl } from "../../shared/workbench";
import { openWorkspaceSettings, requestCreateAgent } from "../../shared/workspaceNav";
import { openPiPlugins } from "../../shared/workspaceTabs";
import AgentAvatar from "../AgentAvatar";
import { RecentList, WorkbenchDialogs } from "./WorkbenchDialogs";
import fairy from "./fairy.svg";
import "./Workbench.css";

const Live2DCanvas = lazy(() => import("../Live2DCanvas"));

type Props = { controller: WorkbenchController };
type PickMode = "agents" | "mention" | "slash";
type Choice = { title: string; detail?: string; icon: ReactNode; group: string; action: () => void; current?: boolean };

function Companion({ controller: c }: Props) {
  const [index, setIndex] = useState(0);
  const [show, setShow] = useState(false);
  const [menu, setMenu] = useState(false);
  const greet = () => { setIndex(n => n + 1); setShow(true); };
  const lines = ["我在，随时叫我。", "按 / 试试快捷操作", "今天想做点什么？", "试试搜索最近的对话"];
  useEffect(() => {
    if (!show) return;
    const timer = setTimeout(() => setShow(false), 3000);
    return () => clearTimeout(timer);
  }, [show, index]);
  return <div className="wb-pet">
    <button className="wb-pet-model" aria-label="与桌宠互动" aria-haspopup="menu" onClick={greet}
      onContextMenu={e => { e.preventDefault(); setMenu(true); }}>
      <span>
        <Suspense fallback={null}>
          <Live2DCanvas modelPath={c.settings.modelPath} modelScale={1.1} modelOffsetY={5}
            interactivePreview live2dSpeechBubble={false} followMainWindowVisibility={false} />
        </Suspense>
      </span>
    </button>
    {show && <div className="wb-speech">{lines[(index - 1) % lines.length]}</div>}
    <DropdownMenu open={menu} onOpenChange={setMenu}>
      <DropdownMenuTrigger asChild>
        <button className="wb-pet-anchor" tabIndex={-1} aria-label="桌宠菜单"/>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" collisionPadding={8} className="workspace-create-menu">
        <DropdownMenuItem onSelect={greet}><Heart size={15}/>和桌宠打招呼</DropdownMenuItem>
        <DropdownMenuItem onSelect={c.togglePet}><EyeOff size={15}/>隐藏桌宠</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <button className="wb-hide" title="隐藏工作台桌宠" onClick={c.togglePet}><X size={14} /></button>
  </div>;
}

function Composer({ controller: c }: Props) {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [target, setTarget] = useState<HostConnectTarget>();
  const [mode, setMode] = useState<PickMode>();
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const token = (value: string) => value.match(/(?:^|(?<=[\s\u4e00-\u9fff，。]))([@/])([^\s@/]*)$/);
  const match = token(text);
  const query = mode === "agents" ? "" : match?.[2].toLowerCase() || "";
  const withoutToken = match && mode !== "agents" ? text.slice(0, -match[0].length) : text;
  const url = !target && !attachments.length && workbenchUrl(text);
  const chosenHost = target?.kind === "host" && c.settings.sshHosts.find(h => h.id === target.hostId);
  const agent = c.agent;
  const start = (host?: HostConnectTarget) => c.start({ text: "", attachments: [] }, host);
  const quick = [
    { title: "新建对话", icon: MessageSquarePlus, kind: "chat", run: () => start() },
    { title: "本地终端", icon: SquareTerminal, kind: "term", run: c.terminal },
    { title: "连接主机", icon: Server, kind: "ssh", run: () => c.setModal("hosts") },
    { title: "浏览器", icon: Globe2, kind: "web", run: () => c.web() },
  ];
  const actions = [
    ...quick,
    { title: "搜索对话与主机", icon: Search, kind: "term", run: () => c.setModal("search") },
    { title: "Pi 插件", icon: Puzzle, kind: "chat", run: () => openPiPlugins() },
    { title: "设置", icon: Settings, kind: "chat", run: () => openWorkspaceSettings() },
  ];
  const choices: Choice[] = mode === "slash" ? actions.map(({ title, icon: Icon, kind, run }) =>
    ({ title, group: "快捷操作", icon: <span className={"wb-box " + kind}><Icon size={16}/></span>, action: run })) : [
    ...c.settings.agents.map(a => ({
      group: "智能体", title: a.name, current: a.id === agent?.id, action: () => c.setSelected(a.id),
      icon: <AgentAvatar avatar={a.avatar} seed={a.id} tile className="wb-avatar"/>,
    })),
    ...(mode === "agents" ? [{ group: "", title: "新建智能体", action: requestCreateAgent, icon: <Plus size={17}/> }] : [
      { group: "主机", title: "本机", icon: <span className="wb-box term"><Monitor size={16}/></span>, action: () => setTarget({ kind: "local" }) },
      ...c.settings.sshHosts.map(h => ({
        group: "主机", title: h.name || h.host, detail: h.user + "@" + h.host,
        icon: <span className="wb-box ssh"><Server size={16}/></span>,
        action: () => setTarget({ kind: "host", hostId: h.id }),
      })),
    ]),
  ];
  const filtered = choices.filter(i => (i.title + " " + (i.detail || "")).toLowerCase().includes(query));
  function change(value: string) {
    setText(value);
    const prefix = token(value)?.[1];
    setMode(prefix === "@" ? "mention" : prefix === "/" ? "slash" : undefined);
    setCursor(0);
  }
  function insert(prefix: string) {
    change(withoutToken + (withoutToken && !/\s$/.test(withoutToken) ? " " : "") + prefix);
    input.current?.focus();
  }
  function choose(choice: Choice) {
    setText(withoutToken);
    setMode(undefined);
    input.current?.focus();
    choice.action();
  }
  async function send() {
    if (c.busy) return;
    if (!text.trim() && !attachments.length && !target) return input.current?.focus();
    if (!url && /^https?:\/\/[^\s/]*@\S+$/i.test(text.trim())) {
      warning("请先移除网址中的登录信息");
      return;
    }
    if (url) await c.web(url);
    else await c.start({ text: text.trim(), attachments }, target);
  }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    const key = event.key;
    if (mode && (key === "ArrowDown" || key === "ArrowUp") && filtered.length) {
      event.preventDefault();
      setCursor(i => (i + (key === "ArrowDown" ? 1 : -1) + filtered.length) % filtered.length);
    } else if (key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (mode && filtered[cursor]) choose(filtered[cursor]);
      else void send();
    }
  }
  useEffect(() => {
    menu.current?.querySelector(".picked")?.scrollIntoView({ block: "nearest" });
  }, [cursor, mode]);
  if (mode && c.modal) setMode(undefined);
  async function attach() {
    try {
      const picked = await window.electronAPI.invoke("file:select") as ChatAttachment[] | null;
      if (picked?.length) setAttachments(list => [...new Map([...list, ...picked].map(f => [f.path, f])).values()]);
    } catch { warning("无法添加附件"); }
  }
  return <>
    <Popover open={!!mode} onOpenChange={open => { if (!open) setMode(undefined); }}>
      <PopoverAnchor asChild>
        <div className="wb-compose">
          {(target || attachments.length > 0) && <div className="wb-tags">
            {target && <button onClick={() => setTarget(undefined)}><Server size={14}/>
              {target.kind === "local" ? "本机" : chosenHost ? chosenHost.name || chosenHost.host : "主机已删除"}<X size={13}/></button>}
            {attachments.map(f => <button key={f.id} title={"移除 " + f.name} onClick={() => setAttachments(list => list.filter(x => x.id !== f.id))}>
              <Paperclip size={13}/><span>{f.name}</span><X size={13}/></button>)}
          </div>}
          <textarea rows={1} ref={input} value={text} disabled={c.busy} spellCheck={false}
            placeholder="输入问题，@ 选择智能体或主机，/ 查看快捷操作" aria-label="工作台输入框"
            onChange={e => change(e.target.value)} onKeyDown={onKey}/>
          <div className="wb-actions">
            <button className="wb-person" title="选择智能体" onClick={() => {
              setMode(mode === "agents" ? undefined : "agents"); setCursor(0); input.current?.focus();
            }}>
              {agent && <AgentAvatar avatar={agent.avatar} seed={agent.id} tile className="wb-avatar"/>}
              <span>{agent?.name || "选择智能体"}</span><ChevronDown size={13}/>
            </button>
            <i/>
            <button title="添加附件" onClick={attach}><Paperclip size={16}/></button>
            <button title="选择智能体或主机" onClick={() => insert("@")}><AtSign size={17}/></button>
            <button title="快捷操作" onClick={() => insert("/")}><Slash size={16}/></button>
            <button className="wb-search" title="快速搜索" onClick={() => c.setModal("search")}><span>搜索</span><kbd>⌘ K</kbd></button>
            <button className="wb-send" title={url ? "在浏览器打开" : "发送"} disabled={c.busy} onClick={send}>
              {url ? <ArrowUpRight size={19}/> : <ArrowUp size={19}/>}
            </button>
          </div>
        </div>
      </PopoverAnchor>
      <PopoverContent align="start" sideOffset={7} collisionPadding={10} className="wb-pop"
        onOpenAutoFocus={e => e.preventDefault()} onCloseAutoFocus={e => e.preventDefault()}
        onInteractOutside={e => { if ((e.target as HTMLElement).closest(".wb-compose")) e.preventDefault(); }}
        onEscapeKeyDown={() => { if (!query) setText(withoutToken); }}>
        <div ref={menu}>
          {!filtered.length && <div className="wb-empty">没有匹配项</div>}
          {filtered.map((choice, i) => <div key={i}>
            {choice.group && filtered[i - 1]?.group !== choice.group && <div className="wb-label">{choice.group}</div>}
            <button className={"wb-entry" + (i === cursor ? " picked" : "")} onClick={() => choose(choice)}>
              {choice.icon}<span>{choice.title}{choice.detail && <small>{choice.detail}</small>}</span>
              {choice.current ? <Check size={15}/> : choice.group === "主机" ? <Plus size={14}/> : null}
            </button>
          </div>)}
        </div>
      </PopoverContent>
    </Popover>
    <div className="wb-quick">
      {quick.map(({ title, icon: Icon, kind, run }) => <button key={kind} disabled={c.busy} className={kind} onClick={run}>
        <Icon size={17}/>{title}
      </button>)}
    </div>
  </>;
}

export default function Workbench({ controller: c, visible }: Props & {visible: boolean}) {
  const [now, setNow] = useState(Date.now);
  const [room, setRoom] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    const observer = new ResizeObserver(([entry]) => setRoom(entry.contentRect.width >= 770 && entry.contentRect.height > 540));
    observer.observe(container.current!);
    return () => { clearInterval(timer); observer.disconnect(); };
  }, []);
  return <div className="workbench" ref={container}>
    <div className="wb-scroll">
      <div className="wb-start">
        <img className="wb-brand" src={fairy} alt=""/>
        <h1>{workbenchGreeting(new Date(now).getHours())}，今天想做些什么？</h1>
        <Composer controller={c}/>
        {c.prefs.recent && <section>
          <div className="wb-heading"><strong>最近使用</strong>
            {c.recent.length > 0 && <button onClick={() => c.setModal("all")}>查看全部<ChevronRight size={14}/></button>}
          </div>
          {c.recent.length ? <RecentList items={c.recent.slice(0, 4)} controller={c} now={now}/> :
            <div className="wb-empty"><History size={24}/><p>最近打开的对话、终端和网页会显示在这里</p>
              <button onClick={() => void c.start({ text: "", attachments: [] })}>开始新对话</button>
            </div>}
        </section>}
      </div>
      {c.prefs.shortcuts && <div className="wb-hints">
        <button onClick={() => c.setModal("search")}><kbd>⌘ K</kbd>快速搜索</button>
        <button onClick={() => c.setCreateOpen(true)}><kbd>⌘ T</kbd>新建标签页</button>
        <button onClick={c.restore}><kbd>⇧ ⌘ T</kbd>重新打开</button>
      </div>}
    </div>
    {visible && room && c.prefs.pet && c.settings.modelPath && <Companion controller={c}/>}
  </div>;
}

export function WorkbenchOverlays({ controller: c, onCommands }: Props & { onCommands: () => void }) {
  const toast = c.notice;
  return <>
    {c.modal && <WorkbenchDialogs controller={c} key={c.modal} onCommands={onCommands}/>}
    {toast && !c.modal && <div className="wb-toast" role="status"><History size={16}/><span>{toast.text}</span>
      {toast.action && <button onClick={() => { c.notify(null); toast.apply?.(); }}>{toast.action}</button>}
      <button title="关闭提示" onClick={() => c.notify(null)}><X size={14}/></button>
    </div>}
  </>;
}
