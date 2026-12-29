import { useState, type ReactNode } from "react";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input } from "@cherrystudio/ui";
import {
  ArrowRight, BookOpenText, ChevronRight, FolderGit2, Info, LockKeyhole, PencilLine, Plus,
  ShieldAlert, ShieldCheck, Trash2, Undo2, type LucideIcon,
} from "lucide-react";
import { memoryAction, useMemory, type Memory, type MemoryDraft, type Scope, type Target } from "../../shared/piMemory";
import { scopeInfo, scopes, targets } from "./memoryScopes";
import "../../pages/PiPluginsPage.css";
import "./Memory.css";

function describe({ scope, label }: MemoryDraft, allowed: boolean) {
  switch (scope) {
    case "global": return allowed ? "所有智能体都能在本地和主机对话中使用这条记忆。" : "所有智能体都能在本地对话中使用，主机对话已关闭全局记忆。";
    case "agent": return "仅「" + label + "」可在不同对话中使用，其他智能体不可见。";
    case "project": return "仅绑定「" + label + "」项目的对话可用，其他项目不可见。";
    case "host": return "仅「" + label + "」上的主机对话可用，同一主机的不同智能体共享。";
  }
}

export function ScopeBadge({ item }: { item: Pick<MemoryDraft, "scope" | "label"> }) {
  const { icon: Icon, color, name } = scopeInfo[item.scope];
  return <span className={"mBadge " + color} title={name + " · " + item.label}><Icon size={13}/><span>{item.label}</span></span>;
}

export function MemoryMatches({ items, read, empty }: { items: Memory[]; read: (item: Memory) => void; empty: string }) {
  return <div className="mMatches">{items.length ? items.map(item =>
    <button className="mMatch" key={item.id} onClick={() => read(item)}>
      <ScopeBadge item={item}/><span className="grow">{item.text}</span><ChevronRight size={14}/>
    </button>) : <div className="previewEmpty">{empty}</div>}</div>;
}

export function MemoryModal({ title, icon: Icon, children, footer, close, edit }: {
  title: string; icon: LucideIcon; children: ReactNode; footer?: ReactNode; close: () => void; edit?: boolean;
}) {
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className={"pi-dialog memDialog" + (edit ? " memEdit" : "")} style={{ maxWidth: edit ? 546 : 488 }}>
      <DialogHeader><DialogTitle><span className="pi-dialog-icon"><Icon size={18}/></span>{title}</DialogTitle></DialogHeader>
      <div className="pi-dialog-body">{children}</div>
      {footer && <DialogFooter>{footer}</DialogFooter>}
    </DialogContent>
  </Dialog>;
}

export function NewProject({ done, close }: { done: (project: Target) => void; close: () => void }) {
  const [name, setName] = useState("");
  async function add() {
    const data = await memoryAction("project", { name });
    const project = data?.projects.find(p => p.name === name.trim());
    if (project) done(project);
  }
  return <MemoryModal title="新建项目" icon={FolderGit2} close={close} footer={<>
    <Button variant="outline" onClick={close}>取消</Button><Button disabled={!name.trim()} onClick={add}>新建项目</Button>
  </>}>
    <Input autoFocus placeholder="项目名称" aria-label="项目名称" maxLength={80} value={name} onChange={e => setName(e.target.value)}/>
    <div className="mNote"><Info size={15}/>绑定同一项目的本地和主机对话可以共享该项目的记忆。</div>
  </MemoryModal>;
}

export type MemoryMode = "read" | "edit" | "delete";
type Props = {
  item?: Memory; initial?: MemoryDraft; mode?: MemoryMode | "widen"; close: () => void;
  host?: Target; agentId?: string; confirmDraft?: (value: MemoryDraft) => void;
};

export default function MemoryDialog({ item, mode = "edit", initial, close, host, agentId, confirmDraft }: Props) {
  const data = useMemory();
  const [screen, setScreen] = useState<MemoryMode | "widen" | "project">(mode);
  const [draft, setDraft] = useState<MemoryDraft>(item || initial || { text: "", scope: "global", target: "", label: "全局共享" });
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const { scope, text, target, label } = draft;
  const prior = item || (host ? { scope: "host" as const, target: host.id, label: host.name } : initial);
  const changed = prior && prior.scope !== "global" && (prior.scope !== scope || prior.target !== target);
  const hint = describe(draft, data.policy.allowGlobal);
  const { icon: Icon, name, color } = scopeInfo[scope];
  const quote = <div className="mQuote">{text}</div>;
  const cancel = <Button variant="outline" onClick={close}>取消</Button>;
  const list = (key: Scope) => {
    const choices = targets(data, key);
    if (key === "host" && host && !choices.some(t => t.id === host.id)) return [host, ...choices];
    return choices;
  };
  function choose(key: Scope, id?: string) {
    const choices = list(key);
    const preferred = id ?? (key === item?.scope ? item.target : key === "host" ? host?.id : key === "agent" ? agentId : undefined);
    const choice = choices.find(t => t.id === preferred) ?? choices[0];
    setDraft({ text, scope: key, target: choice?.id ?? "", label: choice?.name ?? (key === "global" ? "全局共享" : "") });
  }
  async function apply(action: "save" | "delete" | "restore") {
    if (busy) return;
    if (action === "save" && changed && screen !== "widen") return setScreen("widen");
    const value = { scope, target, text: text.trim(), label };
    if (confirmDraft) { confirmDraft(value); close(); return; }
    setBusy(true);
    const result = await memoryAction(action, { ...value, id: item?.id });
    setBusy(false);
    if (result) close();
  }
  if (screen === "read" && item) return <MemoryModal title="记忆详情" icon={BookOpenText} close={close}>
    {quote}
    <dl className="pi-meta">
      <div><dt>作用范围</dt><dd><ScopeBadge item={item}/></dd></div>
      <div><dt>来源</dt><dd>{item.from}</dd></div>
      <div><dt>{item.removed ? "删除时间" : "最近修改"}</dt><dd>{new Date(item.updated).toLocaleString("zh-CN")}</dd></div>
    </dl>
    <div className="mNote"><Info size={15}/>{item.removed ? "恢复后将在原范围内生效。" : hint}</div>
    <div className="mActions">{item.removed ?
      <Button onClick={() => apply("restore")}><Undo2 size={15}/>恢复记忆</Button> : <>
        <Button variant="ghost" className="mDelete" onClick={() => setScreen("delete")}><Trash2 size={15}/>删除</Button>
        <Button onClick={() => setScreen("edit")}><PencilLine size={15}/>编辑记忆</Button>
      </>}</div>
  </MemoryModal>;
  if (screen === "delete" && item) return <MemoryModal title="删除这条记忆？" icon={Trash2} close={close} footer={<>{cancel}
    <Button className="mDanger" disabled={busy} onClick={() => apply("delete")}>移到回收站</Button></>}>
    {quote}<div className="deleteMeta"><ScopeBadge item={item}/><small>{item.from}</small></div>
    <p>后续对话将不再引用这条记忆。已有聊天记录不变，你可以在回收站恢复。</p>
  </MemoryModal>;
  if (screen === "widen" && prior) return <MemoryModal title={scope === "global" ? "扩大到全局共享？" : "更改记忆的可见范围？"}
    icon={ShieldAlert} close={() => setScreen("edit")} footer={<>
      <Button variant="outline" onClick={() => setScreen("edit")}>返回编辑</Button>
      <Button disabled={busy} onClick={() => apply("save")}>{scope === "global" ? "确认共享" : "确认更改"}</Button></>}>
    <div className="mMove"><ScopeBadge item={prior}/><ArrowRight size={16}/><ScopeBadge item={draft}/></div>
    {quote}<p>{hint}请检查内容是否适合分享。</p>
  </MemoryModal>;
  if (screen === "project") return <NewProject close={() => setScreen("edit")} done={project => {
    setDraft({ ...draft, label: project.name, target: project.id }); setScreen("edit");
  }}/>;
  const available = list(scope);
  return <MemoryModal edit title={item || initial ? "编辑记忆" : "新增记忆"} icon={PencilLine} close={close} footer={<>{cancel}
    <Button disabled={busy || !text.trim() || text.length > 800 || (scope !== "global" && !target)}
      onClick={() => apply("save")}>{item ? "保存修改" : confirmDraft ? "记住" : "保存记忆"}</Button></>}>
    <div className="mForm"><label htmlFor="memText">记忆内容</label><small>{text.length} / 800</small></div>
    <textarea id="memText" value={text} maxLength={800} onChange={e => setDraft({ ...draft, text: e.target.value })}
      placeholder="例如，回复时使用中文，技术术语保留英文。"/>
    <div className="mField"><b>作用范围</b></div>
    <div className="mOptions">{scopes.map(key => {
      const meta = scopeInfo[key];
      return <button key={key} aria-pressed={scope === key} onClick={() => { if (key !== scope) choose(key); }}>
        <meta.icon size={16}/>{meta.name}
      </button>;
    })}</div>
    {scope !== "global" && <div className="mTarget">
      <span className={"mGlyph " + color}><Icon size={17}/></span><b>{name.slice(2)}</b>
      <select className="mSelect" value={target} aria-label={name} onChange={e => choose(scope, e.target.value)}>
        {!available.some(t => t.id === target) && <option value={target}>{label || "暂无可选对象"}</option>}
        {available.map(t => <option value={t.id} key={t.id}>{t.name}</option>)}
      </select>
      {scope === "project" && <Button size="sm" variant="ghost" aria-label="新建项目" onClick={() => setScreen("project")}><Plus size={15}/></Button>}
    </div>}
    {label && <div className="mNote"><LockKeyhole size={15}/>{hint}</div>}
    <div className="mSafety"><ShieldCheck size={14}/>请勿记录密码、令牌或私钥。被引用的内容会发送给当前模型。</div>
  </MemoryModal>;
}
