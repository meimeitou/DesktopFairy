import { canOpenTerminal } from "../../shared/terminalSupport";
import { useEffect, useState, type ReactNode } from "react";
import { Braces, ChevronDown, ChevronRight, Ellipsis, FileText, Folder, FolderGit2, FolderOpen, FolderPlus,
  GitBranch, Link2, MessageSquare, MessageSquarePlus, Monitor, Plus, Server, Settings2, SquareTerminal, Users, X } from "lucide-react";
import AgentAvatar from "../AgentAvatar";
import type { ResourceResult } from "../../shared/sshResources";
import type { AgentConfig } from "../../shared/agent";
import { type Resource, keyOf } from "../../shared/resources";
import { selectChatTopic } from "../../shared/workspaceNav";
import { closeWorkspaceTab } from "../../shared/workspaceTabs";
import { openBoundHostSession } from "../../shared/hostWorkspace";
import { failure, useFiles, type Listing, type Metrics, more, openResource, resourceRequest, show, talk, useResources } from "./actions";
import "./resources.css";

export function Face({ agent, size = 30 }: { agent: AgentConfig; size?: number }) {
  return <span className="avatarWrap" style={{ width: size, height: size }}><AgentAvatar avatar={agent.avatar} seed={agent.id} tile /></span>;
}
export function Tile({ r, size = 16 }: { r: Resource; size?: number }) {
  const Icon = r.kind === "project" ? FolderGit2 : r.kind === "terminal" ? SquareTerminal : r.host ? Server : Monitor;
  return <span className={`tile type-${r.kind[0]}`}><Icon size={size} /></span>;
}
export function Description({ name, meta }: { name: string; meta?: string }) {
  return <span className="description grow"><span className="cut">{name}</span>{meta && <small className="cut" title={meta}>{meta}</small>}</span>;
}
function Section({ title, tools, children }: { title: string; tools?: ReactNode; children: ReactNode }) {
  return <section className="section"><div className="flex shead"><h3>{title}</h3><span className="grow" />{tools}</div>{children}</section>;
}

export function FileRows({ list, error, limit, open, project }: {
  list?: Listing; error?: string; limit?: number;
  open: (path: string, directory: boolean) => void; project?: (path: string) => void;
}) {
  if (!list) return <div className={error ? "red break" : "empty"}>{error || "正在读取目录…"}</div>;
  const files = list.entries.filter(e => !limit || !e.name.startsWith(".")).slice(0, limit);
  if (!files.length) return <div className="empty">空目录</div>;
  return <div className="flist">{files.map(f => {
    const path = list.path.replace(/\/+$/, "") + "/" + f.name;
    const Icon = f.directory ? Folder : f.name.endsWith(".json") ? Braces : FileText;
    return <div className="file flex" key={f.name}>
      <button className="grow" title={path} onClick={() => open(path, f.directory)}>
        <Icon size={16} className={f.directory ? "folderI" : "faint"} />
        <span className="cut">{f.name}</span><span className="grow" />
        <small>{f.directory ? <ChevronRight size={13} /> : f.size == null ? "" : f.size < 1024 ? f.size+" B" : (f.size/1024).toFixed(1)+" KB"}</small>
      </button>
      {f.directory && project && <button className="ico" title={`将 ${f.name} 添加为项目`} onClick={() => project(path)}><FolderPlus size={15} /></button>}
    </div>;
  })}</div>;
}

function ResourceChart({ stats, samples }: { stats?: Metrics; samples: number[] }) {
  const points = samples.map((v,i) => `${360-(samples.length-1-i)*12},${63-v*.62}`).join(" ");
  const values = [["CPU",stats?.cpu],["内存",stats?.memory],["磁盘",stats?.disk]] as const;
  return <div className="resourceChart"><div className="flex">
    {values.map(([label,n]) => <div key={label} className="grow"><small>{label}</small><h2>{Number.isFinite(n) ? n+"%" : "—"}</h2></div>)}
  </div><svg viewBox="0 0 360 64" preserveAspectRatio="none">
    {samples.length > 1 && <><polygon points={`${360-(samples.length-1)*12},64 ${points} 360,64`} fill="currentColor" opacity=".11" />
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.6" /></>}
  </svg><small>CPU · 最近 60 秒</small></div>;
}

export function ResourcePage({ kind, id }: { kind: "host" | "project"; id: string }) {
  const { all, projects, hosts, terminals, members, agents, nav, data } = useResources();
  const r = all.find(item => item.kind === kind && item.id === id);
  const host = hosts.find(h => h.id === r?.hostId);
  const project = kind === "project";
  const foundHost = !!host;
  const files = useFiles(r?.hostId, r?.path, project && !!host);
  const [samples, setSamples] = useState<number[]>([]);
  const [stats, setStats] = useState<Metrics>();
  const [error, setError] = useState("");
  const live = terminals.find(t => t.hostId === id && !t.offline && t.sessionId?.startsWith("ssh_"));
  const tabId = live?.id;
  const sessionId = live?.sessionId;
  const connected = id === "local" || !!sessionId;
  const [monitor, setMonitor] = useState(false);
  useEffect(() => {
    if (project || !foundHost || (!monitor && !connected)) return;
    let active = true;
    let timer: number;
    let pending = false;
    const poll = async () => {
      if (pending || document.hidden) return;
      pending = true;
      const start = Date.now();
      try {
        let next: Metrics;
        if (sessionId) {
          const result = await window.electronAPI.invoke("ssh:resources",{tabId, sessionId}) as ResourceResult;
          if ("error" in result) throw new Error(result.error);
          const {cpu,memory,disk} = result.snapshot;
          next = {cpu,memory:memory?.percent,disk:disk?.percent};
        } else {
          next = await resourceRequest<Metrics>(id, "", "metrics");
        }
        if (!active) return;
        setError("");
        setStats(next);
        if (Number.isFinite(next.cpu)) setSamples(prev => [...prev.slice(-30), next.cpu]);
        if (connected) timer = window.setTimeout(poll, Math.max(300, 2000 - (Date.now() - start)));
        else setMonitor(false);
      } catch (e) { if (active) { setError(e.message); setMonitor(false); setStats(undefined); } }
      finally { pending = false; }
    };
    const visibility = () => {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange",visibility);
    };
  }, [id, project, foundHost, connected, monitor, host?.meta, tabId, sessionId]);
  if (!r) return <div className="df-res"><p className="empty">此资源已移除</p></div>;
  const people = members(r);
  const related = terminals.filter(t => project ? t.projectId === id : t.hostId === id);
  const chats = nav.chat.topics.filter(topic => {
    const pin = data.pins[topic.id];
    if (topic.terminalTabId && related.some(t => t.id === topic.terminalTabId)) return true;
    if (!project && topic.terminalBinding) {
      const b = topic.terminalBinding;
      if ((b.kind === "local" && id === "local") || (b.kind === "ssh" && b.hostId === id)) return true;
    }
    return pin && (project ? (pin.kind === "project" && pin.id === id) ||
      (pin.kind === "terminal" && related.some(t => t.id === pin.id)) : pin.hostId === id);
  }).sort((a,b) => b.updatedAt - a.updatedAt);
  const list = (items: Resource[], empty: string) => items.length ? items.map(item =>
    <div className="resRow flex" key={keyOf(item)} onContextMenu={e => more(e,item)}>
      <button className="grow rowLink" onClick={() => openResource(item)}><Tile r={item} /><Description name={item.name} meta={item.meta} /></button>
      {item.kind === "terminal" && <span className="badge"><span className={item.offline ? "dot offline" : "dot"} />{item.offline ? "已断开" : "就绪"}</span>}
      <button className="ico" title={item.name+"菜单"} onClick={e => more(e,item)}><Ellipsis size={16} /></button>
    </div>) : <div className="empty">{empty}</div>;
  const start = () => void talk(r).catch(failure);
  const addTerminal = () => show("terminal", r);
  const addProject = () => show("project", r);
  const plus = (title: string, click: () => void) => <button className="ico" title={title} onClick={click}><Plus size={16} /></button>;
  return <div className="df-res resource-pane"><section className="resource"><div className="resourceInner">
    <div className="rhead flex">
      <Tile r={r} size={25} />
      <div className="grow">
        <div className="flex"><h2 className="cut">{r.name}</h2>
          {project ? files.list?.branch && <span className="badge"><GitBranch size={12} />{files.list.branch}</span> :
            <span className={connected ? "badge green" : "badge"}>{connected ? "已连接" : "未连接"}</span>}
        </div>
        <div className="meta flex">{project ? <>
          <button className="inline" disabled={!host} onClick={() => openResource(host)}><Server size={14} />{host?.name || "主机已移除"}</button>
          <ChevronRight size={12} /><span className="mono break">{r.path}</span>
        </> : <><span className={connected ? "dot" : "dot offline"} />{r.host ? "SSH · " + r.meta : "本地" + (stats?.account ? " · "+stats.account : "")}</>}</div>
      </div>
      <button className="ico" title={project ? "项目设置" : "主机设置"} onClick={() => show(kind,r)}><Settings2 size={17} /></button>
      <button className="ico" title="更多操作" onClick={e => more(e,r)}><Ellipsis size={17} /></button>
    </div>
    <div className="racts flex wrap">
      <button className="primary" disabled={!host} onClick={start}><MessageSquarePlus size={15} />新对话{people.length !== 1 && <ChevronDown size={13} />}</button>
      {canOpenTerminal(r.hostId) && <button className="weak" disabled={!host} onClick={addTerminal}><SquareTerminal size={15} />新建终端</button>}
      <button className="weak" disabled={!host} onClick={() => show("files",r)}><FolderOpen size={15} />{r.hostId === "local" ? "文件管理" : "SFTP 文件"}</button>
      {!project && <button className="weak" onClick={addProject}><FolderPlus size={15} />添加项目</button>}
    </div>
    <div className="resgrid"><div>
      {project ? <>
        <Section title="项目文件" tools={<button className="inline iris" onClick={() => show("files",r)}>查看全部<ChevronRight size={13} /></button>}>
          {host && <FileRows {...files} limit={7} open={(path,dir) => show("files",r,{ path: dir ? path : "file:"+path })} project={path => show("project",host,{path})} />}
        </Section>
        {r.description && <Section title="项目说明"><p className="mut break">{r.description}</p></Section>}
      </> : <>
        <Section title="主机资源" tools={!connected && <button className="inline iris" disabled={monitor} onClick={() => setMonitor(true)}>{monitor ? "正在读取…" : "刷新资源"}</button>}>
          <ResourceChart stats={stats} samples={samples} />{error && <p className="red break">{error}</p>}
        </Section>
        <Section title="项目" tools={plus("添加项目",addProject)}>{list(projects.filter(p => p.hostId === id),"暂无项目")}</Section>
      </>}
    </div><div>
      <Section title="智能体" tools={<button className="inline iris" onClick={() => show("link",r)}><Link2 size={14} />{people.length ? "管理绑定" : "绑定智能体"}</button>}>
        {people.length ? people.map(a => <div className="resRow flex partner" key={a.id}>
          <Face agent={a} /><Description name={a.name} meta={a.description} />
          <button className="inline iris" onClick={() => void talk(r,a.id).catch(failure)}><MessageSquare size={14} />对话</button>
        </div>) : <div className="unassigned"><Users size={21} />暂未绑定智能体</div>}
      </Section>
      {canOpenTerminal(r.hostId) && <Section title="关联终端" tools={plus("新建终端",addTerminal)}>{list(related,"暂无终端")}</Section>}
      <Section title="最近对话" tools={plus("新对话",start)}>
        {chats.length ? chats.map(t => <div className="resRow flex" key={t.id}>
          <button className="rowLink grow" onClick={() => t.terminalTabId ? void openBoundHostSession(t.terminalTabId,"left",t.id) : selectChatTopic(t.id)}>
            <span className="tile"><MessageSquare size={16} /></span><Description name={t.name || "新对话"} meta={agents.find(a => a.id === t.agentId)?.name} />
          </button>
          <button className="ico" title="关闭标签页" onClick={() => closeWorkspaceTab("chat:"+t.id)}><X size={14} /></button>
        </div>) : <div className="empty">暂无对话</div>}
      </Section>
    </div></div>
  </div></section></div>;
}
