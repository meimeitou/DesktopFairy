import { Stethoscope, X } from "lucide-react";
import { warning } from "@cherrystudio/ui";
import { useState } from "react";
import type { DiagnosisPreviewData } from "../../shared/terminalDiagnosis";

export default function DiagnosisPreview({ data, close, confirm, topicId, tabId }: {
  topicId: string; tabId: string;
  data: DiagnosisPreviewData; close: () => void;
  confirm: (parts: { partId: string; lineIndexes: number[] }[], reference?: string) => void;
}) {
  const [removed, setRemoved] = useState(new Set<string>());
  const [query, setQuery] = useState("");
  const [reference, setReference] = useState("");
  const [results, setResults] = useState<import("../../shared/terminalDiagnosis").Report>();
  const [busy, setBusy] = useState(false);
  async function lookup(hit?: {baseId: string; path: string}) {
    setBusy(true);
    try {
      const result = await window.electronAPI.invoke("terminal:diagnosis:report", { topicId, tabId, query,
        action: hit ? "read" : "search", baseId: hit?.baseId, path: hit?.path });
      if (hit) setReference(result.content); else setResults(result);
    } catch (e) { warning((e as Error).message); } finally { setBusy(false); }
  }
  const parts = data.parts ?? [];
  const selections = parts.map(({ partId, lines }) => ({
    partId, lineIndexes: lines.flatMap((_, i) => removed.has(partId + "-" + i) ? [] : [i]),
  })).filter(item => item.lineIndexes.length);
  return <div className="tc-popover tc-preview" role="dialog" aria-label="排障内容预览">
    <div className="tc-row tc-dialog-heading">
      <Stethoscope size={17}/><strong>加入排障草稿的内容</strong>
      <button aria-label="关闭排障预览" onClick={close}><X size={15}/></button>
    </div>
    <p>请检查敏感信息，取消勾选可去除整行。发送的内容会进入当前对话的模型历史。</p>
    {parts.length > 1 && <p>按执行时间排列，已成功的命令仅供对照。可移除无关记录。</p>}
    {parts.map(({ partId, label, lines }) => {
      const included = selections.some(item => item.partId === partId);
      return <section key={partId}>
        <div className="tc-row"><span>{partId} · {label}</span>
          <button onClick={() => {
            const next = new Set(removed);
            lines.forEach((_, i) => {
              const key = partId + "-" + i;
              if (included) next.add(key); else next.delete(key);
            });
            setRemoved(next);
          }}>{included ? "移除整条" : "恢复整条"}</button></div>
        {lines.map((line, i) => {
          const key = partId + "-" + i;
          return <label key={key}><input type="checkbox" checked={!removed.has(key)} onChange={() => {
            const next = new Set(removed);
            if (!next.delete(key)) next.add(key);
            setRemoved(next);
          }}/>{line || " "}</label>;
        })}
      </section>;
    })}
    <details className="tc-reference">
      <summary>查找历史处理方案{reference && " · 已附加 H1"}</summary>
      <div className="tc-row">
        <input placeholder="服务名或错误关键词" value={query} onChange={e => setQuery(e.target.value)}/>
        <button disabled={busy} onClick={() => lookup()}>搜索知识库</button>
      </div>
      {results && !results.hits.length && <p>{results.bases.length ? "没有匹配的笔记" : "请先绑定本地知识库"}</p>}
      {results?.hits.map(hit => <button key={hit.baseId+hit.path} disabled={busy} onClick={() => lookup(hit)}
        title={hit.text}>{hit.path} · 引用</button>)}
    </details>
    {reference && <><p>历史参考 H1 · 请删去不需要的内容</p>
      <textarea aria-label="历史摘录" value={reference} onChange={e => setReference(e.target.value)}/>
      <button onClick={() => setReference("")}>移除引用</button></>}
    <div className="tc-row tc-actions">
      <button onClick={close}>取消</button>
      <button className="tc-cta" disabled={!selections.length} onClick={() => confirm(selections, reference.trim())}>加入输入框</button>
    </div>
  </div>;
}
