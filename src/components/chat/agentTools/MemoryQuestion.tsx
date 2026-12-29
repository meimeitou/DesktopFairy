import { useState } from "react";
import { Button } from "@cherrystudio/ui";
import { BookOpenText, Check, ChevronDown, ChevronRight, LockKeyhole, Server, Settings } from "lucide-react";
import { getMemoryQuestion } from "./askUserQuestionParse";
import { MEMORY_ID } from "../../../shared/piPlugins";
import { openPiPlugins } from "../../../shared/workspaceTabs";
import { useMemory, visibleReferences, type MemoryDraft, type MemoryRequest } from "../../../shared/piMemory";
import type { ChatMsg } from "../../../shared/chatMessages";
import PluginGlyph from "../../pi/PluginGlyph";
import MemoryDialog, { MemoryModal, MemoryMatches, ScopeBadge } from "../../pi/MemoryDialog";
import "./MemoryQuestion.css";

interface Props {
  approvalId: string;
  question: string;
  request: MemoryRequest;
  disabled: boolean;
  onChoice: (choice: "仅本次" | "记住", draft?: MemoryDraft) => void;
}

function MemoryHeading() {
  return (
    <header>
      <PluginGlyph id={MEMORY_ID} size={27}/><strong>共享记忆</strong><small>pi-memory</small>
      <Button variant="ghost" size="sm" aria-label="插件设置" onClick={() => openPiPlugins(true)}><Settings size={15}/></Button>
    </header>
  );
}

export default function MemoryQuestion({ approvalId, question, request, disabled, onChoice }: Props) {
  const [edit, setEdit] = useState<"edit" | "widen">();
  const widen = request.host && request.scope !== "host";
  return <section className="pi-question pi-memory-card" data-tool-approval-id={approvalId}>
    <MemoryHeading/>
    <div>
      <strong>{question}</strong><p>{request.text}</p>
      <div className="pi-question-actions">
        <button className="scopeChoice" disabled={disabled} title="编辑内容或切换范围" onClick={() => setEdit("edit")}>
          <ScopeBadge item={request}/><ChevronDown size={13}/>
        </button>
        <Button disabled={disabled} variant="outline" onClick={() => onChoice("仅本次")}>仅本次</Button>
        <Button disabled={disabled} onClick={() => widen ? setEdit("widen") : onChoice("记住")}><Check size={15}/>记住</Button>
      </div>
      {request.host && <small className="hostExplain"><LockKeyhole size={12}/>{widen ? "保存前将再次确认共享范围" : "仅这台主机的对话可用"}</small>}
    </div>
    {edit && <MemoryDialog mode={edit} initial={request} host={request.host} agentId={request.agentId}
      close={() => setEdit(undefined)} confirmDraft={draft => onChoice("记住", draft)}/>}
  </section>;
}

function readJson(value?: string) {
  try { return JSON.parse(value || "{}") ?? {}; } catch { return {}; }
}

export function MemoryHistory({ msg }: { msg: ChatMsg }) {
  const [show, setShow] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const reference = readJson(msg.toolArgs);
  const { ids, agent, host } = reference;
  const recall = msg.toolCallId?.startsWith("df-memory-recall-") && Array.isArray(ids);
  const { message, details } = readJson(msg.toolResultPreview);
  const data = useMemory(!!details?.memoryId || (!!recall && show));
  if (!recall) {
    const original = getMemoryQuestion(msg)?.request;
    const saved = original && details?.memoryId && visibleReferences(data, [details.memoryId], original)[0];
    const title = details?.memoryId
      ? saved ? "已保存记忆" : !data ? "正在读取记忆" : "这条记忆在当前对话中已不可用"
      : typeof message === "string" ? message : msg.toolStatus === "error" ? "已取消保存" : "共享记忆";
    return <section className="pi-memory-card pi-memory-record">
      <MemoryHeading/>
      <div>
        <strong>{title}</strong>
        {(saved || !details?.memoryId) && <p>{saved?.text ?? original?.text}</p>}
        <div className="pi-question-actions">
          {saved && <ScopeBadge item={saved}/>}
          <Button variant="ghost" onClick={() => openPiPlugins(true)}><BookOpenText size={15}/>管理记忆</Button>
        </div>
      </div>
    </section>;
  }
  const items = visibleReferences(data, ids, reference);
  const selected = items.find(item => item.id === selectedId);
  return <div className="memory-history">
    <button onClick={() => setShow(true)}><BookOpenText size={15}/>已引用 {ids.length} 条记忆<ChevronRight size={13}/></button>
    {selected ? <MemoryDialog item={selected} mode="read" close={() => setSelectedId(undefined)}/> : show &&
      <MemoryModal title="本次引用的记忆" icon={BookOpenText} close={() => setShow(false)} footer={<>
        <Button variant="outline" onClick={() => setShow(false)}>关闭</Button>
        <Button onClick={() => { setShow(false); openPiPlugins(true); }}>查看全部记忆</Button>
      </>}>
        <div className="mRecall">{host && <Server size={16}/>}{host || "本地对话"}<small>{agent}</small></div>
        <MemoryMatches items={items} read={item => setSelectedId(item.id)} empty="本次引用的记忆在当前对话中已不可用"/>
        <div className="mNote"><LockKeyhole size={15}/>只显示当前对话仍可读取的记忆。编辑后显示最新版本。</div>
      </MemoryModal>}
  </div>;
}

export function MemoryOrigin({ msg }: { msg: ChatMsg }) {
  const [show, setShow] = useState(false);
  const reference = readJson(msg.toolArgs);
  const data = useMemory();
  const shared = visibleReferences(data, reference.ids, reference)
    .find(i => i.scope === "global" && i.author && i.author.id !== reference.agentId);
  if (!shared) return null;
  return <div className="memory-history">
    <button className="mOrigin" onClick={() => setShow(true)}>
      <strong><BookOpenText size={15}/>来自{shared.author?.name}的共享记忆<ChevronRight size={14}/></strong>
      <span>{shared.text}</span>
    </button>
    {show && <MemoryDialog item={shared} mode="read" close={() => setShow(false)}/>}
  </div>;
}
