import { canOpenTerminal } from "../../shared/terminalSupport";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, ChevronRight, CircleStop, Copy, FolderGit2, FolderOpen, FolderPlus, History, Info,
  Link2, MessageSquarePlus, Pencil, Plug, Plus, Settings2, ShieldCheck, SquareTerminal, Trash2, X, type LucideIcon } from "lucide-react";
import { keyOf, kindName, removeProject } from "../../shared/resources";
import { flushSettingsSave, setSettings } from "../../shared/settingsStore";
import { rememberTerminalAssistant, terminalAgentBusy } from "../../shared/hostWorkspace";
import { openWorkspaceSettings, requestCreateAgent } from "../../shared/workspaceNav";
import { closeWorkspaceTab, openWorkspaceTab } from "../../shared/workspaceTabs";
import { type Action, type DialogState, failure, newTerminal, openResource, resourceRequest, show,
  talk, terminalAction, updateResources, useFiles, useResources } from "./actions";
import { directoryPath, sameProjectPath } from "./directorySearch";
import { DirectoryPicker } from "./DirectoryPicker";
import { getTerminalTools } from "../../shared/terminalToolsSidebar";
import { Description, Face, FileRows, Tile } from "./ResourcePage";

function ContextMenu({ state, close }: { state: DialogState; close: () => void }) {
  const { resource: r, x, y } = state;
  const { agents, nav } = useResources();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const position = () => {
      el.style.left = Math.max(8,Math.min(x,innerWidth-el.offsetWidth-8))+"px";
      const top = state.action === "termAgents" ? y - el.offsetHeight - 6 : y;
      el.style.top = Math.max(8,Math.min(top,innerHeight-el.offsetHeight-8))+"px";
    };
    const outside = (e: Event) => { if (!el.contains(e.target as Node)) close(); };
    position();
    el.focus();
    const navigate = (e: KeyboardEvent) => {
      if (!["ArrowDown","ArrowUp","Home","End"].includes(e.key)) return;
      const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>("button:enabled"));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length-1 :
        e.key === "ArrowDown" ? index+1 : index < 0 ? buttons.length-1 : index-1;
      e.preventDefault();
      buttons[(next+buttons.length)%buttons.length]?.focus();
    };
    el.addEventListener("keydown", navigate);
    window.addEventListener("resize", position);
    document.addEventListener("pointerdown",outside,true);
    return () => {
      el.removeEventListener("keydown",navigate);
      window.removeEventListener("resize",position);
      document.removeEventListener("pointerdown",outside,true);
    };
  }, [close,x,y,state.action]);
  function entry(Icon: LucideIcon, text: string, action: Action | (() => void), danger = false) {
    return <button className={"option"+(danger ? " red" : "")} role="menuitem" onClick={() => {
      close();
      if (typeof action === "function") action();
      else show(action,r);
    }}><Icon size={15} />{text}</button>;
  }
  const currentDirectory = () => {
    void window.electronAPI.invoke("resource:inspect",{ action:"cwd",sessionId:r.sessionId,tabId:r.id })
      .then((value: { path?:string; error?:string }) => {
        if (!value.path) throw new Error(value.error || "无法读取终端工作目录");
        show("project",r,{path:value.path});
      }).catch(failure);
  };
  const terminal = r.kind === "terminal";
  const divider = <div className="divider" />;
  if (state.action === "termAgents") {
    const busy = terminalAgentBusy(nav.chat, r.id);
    return <div className="float pop-termAgent" role="menu" tabIndex={-1} ref={ref}>
      <div className="cap">切换智能体</div>
      {agents.map(agent => <button className="option" role="menuitemradio" aria-checked={state.agentId === agent.id}
        disabled={busy} key={agent.id} onClick={() => { close(); rememberTerminalAssistant(r.id,agent.id); }}>
        <Face agent={agent} /><Description name={agent.name} meta={agent.description} />
        {state.agentId === agent.id && <Check size={16} />}
      </button>)}
      {divider}{entry(MessageSquarePlus,"使用当前智能体打开对话",() => void talk(r).catch(failure))}
      {entry(Plus,"新建智能体",requestCreateAgent)}
    </div>;
  }
  return <div className="float" tabIndex={-1} role="menu" ref={ref} onContextMenu={e => e.preventDefault()}>
    <div className="cap">{r.name}</div>
    {entry(MessageSquarePlus,terminal ? "使用智能体打开对话" : "新对话",() => void talk(r).catch(failure))}
    {!terminal && canOpenTerminal(r.hostId) && entry(SquareTerminal,"新建终端","terminal")}
    {!terminal && entry(Link2,"绑定智能体","link")}
    {terminal && entry(FolderGit2,"关联项目","relate")}
    {r.kind === "host" && entry(FolderPlus,"添加项目","project")}
    {terminal && <>{entry(FolderPlus,"将当前目录添加为项目",currentDirectory)}{divider}</>}
    {entry(FolderOpen,"打开文件管理器",terminal ? () => { openResource(r); getTerminalTools(r.id)?.show("files"); } : "files")}
    {terminal ? <>
      {entry(History,"查看命令历史",() => { openResource(r); getTerminalTools(r.id)?.show("history"); })}
      {entry(Pencil,"重命名","rename")}{entry(Copy,"复制为新终端","duplicate")}
      {r.offline && entry(Plug,"重新连接","reconnect")}
      {divider}{entry(CircleStop,"结束会话","end",true)}
    </> : <>
      {divider}{entry(Settings2,kindName[r.kind]+"设置",r.kind)}
      {r.kind === "project" && entry(Trash2,"移除项目","remove",true)}
    </>}
  </div>;
}

const basename = (path?: string) => path?.split("/").filter(Boolean).at(-1) || "";
const hints = {
  host:"新终端默认使用主机智能体，关联项目时优先使用项目智能体。",
  project:"关联此项目的终端优先使用项目智能体，可在终端底栏切换。",
};
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="formrow"><span>{label}</span>{children}</div>;
}

function Editor({ state, close }: { state: DialogState; close: () => void }) {
  const { action, resource: r } = state;
  const { agents, members, projects, hosts, terminals } = useResources();
  const editing = r?.kind === action;
  const project = action === "project";
  const terminal = action === "terminal" || action === "duplicate";
  const choosing = action === "choose";
  const linking = action === "link";
  const existing = r ? members(r) : [];
  const [bound,setBound] = useState(() => editing || linking ? existing.map(a => a.id) : []);
  const [hostId,setHostId] = useState(r?.hostId || "local");
  const [projectId,setProjectId] = useState(r?.kind === "project" ? r.id : r?.projectId || "");
  const [name,setName] = useState(editing || action === "rename" ? r.name : project ? basename(state.path) :
    action === "duplicate" ? r.name+" 副本" : terminal ? r?.kind === "project" ? r.name : "终端 "+(terminals.length+1) : "");
  const [description,setDescription] = useState(editing && project ? r.description || "" : "");
  const [address,setAddress] = useState(editing && r.host ? `${r.host.user}@${r.host.host.includes(":") ? "["+r.host.host+"]" : r.host.host}:${r.host.port}` : "");
  const [path,setPath] = useState(state.path ?? r?.path ?? "");
  const local = hostId === "local";
  const windows = local && window.electronAPI.isWindows;
  const parentOf = (value: string) => windows ? directoryPath(value, "..", true)
    : value.slice(0, value.lastIndexOf("/")) || "/";
  const [folder,setFolder] = useState<string | null>(action === "files" ? path.startsWith("file:") ? parentOf(path.slice(5)) : path : null);
  const files = useFiles(hostId, folder, action === "files" && folder !== null);
  const currentFolder = files.list?.path || folder;
  const [preview,setPreview] = useState<{path: string; text: string}>();
  const [error,setError] = useState(state.error);
  const [busy,setBusy] = useState(false);
  const selecting = folder !== null && action !== "files";
  const host = hosts.find(h => h.id === hostId);
  const localEdit = editing && action === "host" && local;
  const panel = useRef<HTMLDivElement>(null);
  const titles: Partial<Record<Action, string>> = {
    project: editing ? "编辑项目" : "新建项目", host: editing ? "主机设置" : "添加主机",
    terminal:"新建终端", duplicate:"新建终端", link:"绑定智能体", choose:"选择智能体", relate:"关联项目",
    rename:"重命名终端", end:"结束终端会话？", reconnect:"重新连接终端", remove:"移除项目？", error:"操作未完成",
  };
  const title = folder !== null ? selecting ? "选择目录" : local ? "本机文件" : "SFTP 文件" : titles[action];
  const confirm = terminal ? "创建终端" : linking ? "保存绑定" :
    project && !editing ? "创建项目" : action === "end" ? "结束会话" : action === "remove" ? "移除项目" :
    action === "relate" ? "确定" : action === "reconnect" ? "确认重连" : "保存";
  const hasSave = !["files","choose","error"].includes(action);
  useLayoutEffect(() => {
    const el = panel.current;
    const previous = document.activeElement as HTMLElement;
    (el.querySelector<HTMLInputElement>("input:not(:disabled)") || el).focus();
    return () => previous?.focus?.();
  },[]);
  const toggle = (id: string) => setBound(prev => prev.includes(id) ? prev.filter(key => key !== id) : [...prev,id]);
  const chips = <Field label="绑定智能体（可选）"><div className="selectPeople flex wrap">
    {agents.map(a => <button key={a.id} aria-pressed={bound.includes(a.id)} className={`personChip ${bound.includes(a.id) ? "on" : "weak"}`}
      onClick={() => toggle(a.id)}><Face agent={a} size={19} /><span className="cut">{a.name}</span>
      {bound.includes(a.id) ? <Check size={14} /> : <Plus size={14} />}</button>)}
  </div></Field>;
  const relation = <Field label={terminal ? "关联项目（可选）" : "关联项目"}>
    <select aria-label="关联项目" className="control" value={projectId} onChange={e => {
      const id = e.target.value;
      setProjectId(id);
      if (terminal) setPath(projects.find(p => p.id === id)?.path || "");
    }}>
      <option value="">不关联项目</option>
      {projects.filter(p => p.hostId === hostId).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  </Field>;
  const nameLabel = terminal || action === "rename" ? "终端名称" : project ? "项目名称" : "主机名称";
  const nameField = <Field label={nameLabel}><input aria-label={nameLabel} className="control" value={name} disabled={localEdit}
    onChange={e => setName(e.target.value)} /></Field>;
  const guard = async (run: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await run(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const inspect = async (file: string) => {
    const value = await resourceRequest<{content:string}>(hostId,file,"preview");
    setPreview({ path:file, text:value.content });
  };
  const initialFile = action === "files" && state.path?.startsWith("file:") ? state.path.slice(5) : undefined;
  useEffect(() => {
    if (!initialFile) return;
    let active = true;
    resourceRequest<{content:string}>(hostId,initialFile,"preview").then(value => {
      if (active) setPreview({ path:initialFile,text:value.content });
    },err => { if (active) setError(err.message); });
    return () => { active = false; };
  },[hostId,initialFile]);
  const save = () => guard(async () => {
    const label = name.trim();
    if ((project || terminal || action === "host" || action === "rename") && !label) throw new Error("请填写"+nameLabel);
    if (terminal || project) {
      if (!host) throw new Error("请选择有效主机");
      const input = path.trim();
      let target = windows ? input : input.replace(/\/+$/, "") || (input ? "/" : "");
      if (project && !target) throw new Error("请选择项目目录");
      if (target) {
        await flushSettingsSave();
        const verified = await resourceRequest<{path: string}>(hostId, target, "verify");
        if (windows) target = verified.path;
      }
      if (terminal) await newTerminal(label,hostId,target,projectId);
      else {
        const id = editing ? r.id : crypto.randomUUID();
        if (projects.some(p => p.id !== id && p.hostId === hostId && sameProjectPath(p.path, target, windows))) throw new Error("该目录已添加为项目");
        const record = { id, name:label, path:target, hostId, description:description.trim() };
        updateResources(prev => {
          const next = editing && hostId !== r.hostId ? removeProject(prev,id) : prev;
          return { ...next, projects: editing ? prev.projects.map(p => p.id === id ? record : p) : [...prev.projects,record],
            bindings: { ...next.bindings, [`project:${id}`]:bound },
            associations: r?.kind === "terminal" && r.hostId === hostId ? { ...next.associations, [r.id]:id } : next.associations };
        });
        openWorkspaceTab("project",id);
      }
    } else if (action === "host") {
      const id = editing ? r.id : crypto.randomUUID();
      if (!localEdit) {
        const match = address.trim().match(/^([^@\s]+)@(\[[^\]]+\]|[^:@\s]+)(?::(\d{1,5}))?$/);
        if (!match || Number(match[3] ?? 22) > 65535 || Number(match[3]) === 0) throw new Error("请输入 用户名@主机:端口，端口可省略");
        const info = { id, name:label, user:match[1], host:match[2].replace(/^\[|\]$/g,""), port:Number(match[3] || 22) };
        setSettings(prev => ({ ...prev, sshHosts:editing ? prev.sshHosts.map(h => h.id === id ? {...h,...info} : h)
          : [...prev.sshHosts,{ ...info,authMethod:"auto" }] }));
      }
      updateResources(prev => ({ ...prev,bindings:{ ...prev.bindings,[`host:${id}`]:bound } }));
      openWorkspaceTab("host",id);
    } else if (linking) {
      updateResources(prev => ({ ...prev,bindings:{ ...prev.bindings,[keyOf(r)]:bound } }));
    } else if (action === "remove") {
      updateResources(prev => removeProject(prev,r.id));
      closeWorkspaceTab(keyOf(r));
    } else if (action === "relate") {
      updateResources(prev => ({ ...prev,associations:{ ...prev.associations,[r.id]:projectId } }));
    } else if (action === "rename") terminalAction(r.id,"rename",label);
    else if (action === "end") terminalAction(r.id,"end");
    else if (action === "reconnect") { openResource(r); terminalAction(r.id,"reconnect"); }
    await flushSettingsSave();
    close();
  });
  const cancel = () => {
    if (busy) return;
    if (selecting) { setFolder(null); setError(""); }
    else close();
  };
  const summary = r && <div className="bindTarget flex"><Tile r={r} size={20} /><div className="grow">
    <div className="flex"><b className="cut">{r.name}</b><span className="badge mut">{kindName[r.kind]}</span></div>
    <div className="mut small break">{r.meta}</div></div></div>;
  return <div className="veil" onMouseDown={e => { if (e.target === e.currentTarget) cancel(); }}>
    <div className={"dialog "+action} ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
      onKeyDown={e => {
        if (e.key === "Tab") {
          const items = Array.from(panel.current.querySelectorAll<HTMLElement>("button:enabled,input:enabled,select:enabled"));
          const edge = e.shiftKey ? items[0] : items.at(-1);
          if (edge === document.activeElement || panel.current === document.activeElement) {
            e.preventDefault(); (e.shiftKey ? items.at(-1) : items[0])?.focus();
          }
        }
        if (e.key === "Escape") { e.stopPropagation(); cancel(); }
        if (!selecting && e.key === "Enter" && !e.nativeEvent.isComposing && e.target instanceof HTMLInputElement && hasSave) void save();
      }}>
      <header><h2>{title}</h2><span className="grow" /><button className="ico" title="关闭" onClick={cancel}><X size={16} /></button></header>
      {selecting ? <DirectoryPicker hostId={hostId} initialPath={folder.trim()} onCancel={cancel} onPick={value => {
        setPath(value);
        if (project && !name) setName(basename(value));
        cancel();
      }} /> : <>
      <div className="dbody">
        {folder !== null ? <>
          <div className="location flex">
            <button className="ico" disabled={!preview && (windows ? !currentFolder || currentFolder === parentOf(currentFolder) : folder === "/")} title="返回上级目录" onClick={() => {
              if (preview) setPreview(undefined);
              else setFolder(parentOf(currentFolder));
              setError("");
            }}><ArrowLeft size={16} /></button>
            <span className={windows ? "mono break grow" : "mono break"}>{preview?.path || currentFolder}</span>
            {windows && files.list && <button className="ico" title="在文件资源管理器中打开当前目录"
              disabled={busy} onClick={() => void guard(async () => {
                await resourceRequest(hostId, currentFolder, "open-directory");
              })}><FolderOpen size={16}/></button>}
          </div>
          {preview ? <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere", userSelect:"text"}}>{preview.text}</pre> :
            <FileRows {...files} open={(file,dir) => {
              setError(""); if (dir) setFolder(file); else void guard(() => inspect(file));
            }} project={file => show("project",host,{path:file})} />}
        </> : choosing || linking ? <>
          {summary}
          {linking ? <div className="flex selectTitle"><b>选择智能体</b><span className="grow" /><span className="faint">已选 {bound.length} 个</span></div>
            : <p className="mut">{existing.length ? "选择一位已绑定的智能体开始对话。" : "本次选择仅用于当前对话。"}</p>}
          <div className="memberChoices">{(choosing && existing.length ? existing : agents).map(a => {
            const checked = bound.includes(a.id);
            return <button key={a.id} disabled={busy} className={"memberChoice"+(checked ? " checked" : "")}
              aria-pressed={linking ? checked : undefined} onClick={() => {
                if (linking) toggle(a.id);
                else void guard(async () => { await talk(r,a.id); close(); });
              }}>
              <Face agent={a} size={31} /><Description name={a.name} meta={a.description} />
              {linking ? <span className="checkSquare">{checked && <Check size={13} />}</span> : <ChevronRight size={15} />}
            </button>;
          })}</div>
          {linking ? <div className="hintLine flex"><Info size={14} />{hints[r.kind]}</div> :
            <button className="inline iris managePeople" onClick={() => show("link",r)}><Link2 size={14} />{existing.length ? "管理绑定" : "绑定智能体"}</button>}
        </> : terminal || project ? <>
          {nameField}
          <Field label="所属主机"><select className="control" aria-label="所属主机" value={hostId} onChange={e => {
            setHostId(e.target.value); setPath(""); setProjectId(""); setError("");
          }}>{!host && <option value={hostId}>主机已移除</option>}{hosts.filter(h => !terminal || canOpenTerminal(h.id)).map(h => <option key={h.id} value={h.id}>{h.name}</option>)}</select></Field>
          {terminal && relation}
          <Field label={project ? "项目目录" : "初始目录"}><div className="flex">
            <input className="control grow" aria-label="目录路径" placeholder={windows ? "C:\\Projects\\atlas" : project ? "/srv/atlas" : "默认主目录"} value={path} onChange={e => setPath(e.target.value)} />
            <button className="weak" onClick={() => { setFolder(path || ""); setError(""); }}><FolderOpen size={15} />{local ? "选择目录" : "浏览 SFTP"}</button>
          </div></Field>
          {project && chips}
          {project && <Field label="项目说明（选填）"><input className="control" aria-label="项目说明" value={description} onChange={e => setDescription(e.target.value)} /></Field>}
          <div className="mut small">{project ? <><Info size={13} /> 仅保存目录引用，文件留在原主机。</> : "创建独立的 Shell，会话可在关闭标签后保留。"}</div>
        </> : action === "host" ? <>
          {nameField}
          {!localEdit && <Field label="SSH 地址"><input className="control" aria-label="SSH 地址" value={address} placeholder="user@host:22" onChange={e => setAddress(e.target.value)} /></Field>}
          {chips}
          {!localEdit && <button className="inline iris" onClick={() => { close(); openWorkspaceSettings({ tab:"ssh",hostId:editing ? r.id : undefined,addHost:!editing }); }}>
            <ShieldCheck size={14} />高级设置 · 凭据与跳板机</button>}
        </> : action === "relate" ? <>{relation}<p className="small mut">保留当前 Shell 的工作目录 {r.path}</p></> :
          action === "rename" ? nameField : action !== "error" && <>{summary}<p className="mut">{action === "remove" ?
            "仅移除项目引用，保留目录及文件。" : action === "end" ? "将结束当前 Shell，保留已有对话记录。" : "将创建新的 Shell 连接，原有进程不会恢复。"}</p></>}
      </div>
      {error && <div className="formError break" role="alert">{error}</div>}
      {!choosing && <footer>
        {linking && <button className="inline mut" onClick={() => setBound([])}>清空选择</button>}
        <span className="grow" />
        <button className="weak" onClick={cancel}>{hasSave ? "取消" : "关闭"}</button>
        {hasSave && <button className={["end","remove"].includes(action) ? "danger" : "primary"} disabled={busy}
          onClick={() => void save()}>{busy ? "处理中…" : confirm}</button>}
      </footer>}
      </>}
    </div>
  </div>;
}

export function ResourceDialogs() {
  const [state,setState] = useState<DialogState>();
  useEffect(() => {
    const open = (e: Event) => setState((e as CustomEvent<DialogState>).detail);
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setState(prev => (prev?.action === "menu" || prev?.action === "termAgents") ? undefined : prev); };
    window.addEventListener("workspace:resource",open);
    window.addEventListener("keydown",escape);
    return () => {
      window.removeEventListener("workspace:resource",open);
      window.removeEventListener("keydown",escape);
    };
  },[]);
  if (!state) return null;
  const close = () => setState(prev => prev === state ? undefined : prev);
  return createPortal(<div className="df-res">{state.action === "menu" || state.action === "termAgents" ? <ContextMenu state={state} close={close} /> :
    <Editor key={state.action+state.resource?.id} state={state} close={close} />}</div>,document.body);
}
