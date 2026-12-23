import { diagnosisText, rememberText } from "../../shared/terminalDiagnosis";
import { useLayoutEffect, useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { warning } from "@cherrystudio/ui";
import type { Report, Target, CommandState } from "../../shared/terminalDiagnosis";
import DiagnosisGenerate from "./DiagnosisGenerate";

const api = window.electronAPI;
export default function DiagnosisReport({ target, historical, open, onClose, revision, recover }: {
  recover?: boolean;
  target: Target; historical?: () => string; open?: boolean; onClose?: () => void; revision?: number;
}) {
  const [report, setReport] = useState<Report>();
  const [baseId, select] = useState("");
  const [content, edit] = useState("");
  const [path, rename] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, notify] = useState("");
  const [saved, setSaved] = useState(false);
  const [manual, setManual] = useState<CommandState["recent"]>([]);
  const [entry, setEntry] = useState("");
  const [label, setLabel] = useState("");
  const [changePath, setChangePath] = useState(false);
  const [source, setSource] = useState<number>();
  const [expired, setExpired] = useState(false);
  useLayoutEffect(() => {
    if (report && (!historical || recover)) rememberText(target,{report:saved ? undefined : content});
  },[target, report, saved, content, historical, recover]);
  const lock = useRef(false);
  const close = onClose ?? (() => setReport(undefined));
  const prepare = useEffectEvent(() => { if (!report) void run(preview); });
  useEffect(() => { if (open) prepare(); }, [open]);
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); notify("");
    try { await fn(); } catch (e) {
      const message = (e as Error).message;
      if (!report) onClose?.();
      if (/报告已失效|记录有更新/.test(message)) setExpired(true);
      warning(message);
    }
    finally { lock.current = false; setBusy(false); }
  }
  async function preview() {
    const r = await api.invoke("terminal:diagnosis:report", { ...target, action:"preview", historical: historical?.() });
    setReport(r); edit(!historical && !report ? diagnosisText(target).report ?? r.content : r.content); rename(r.path); select(r.bases.length === 1 ? r.bases[0].id : ""); setSaved(false);
    setSource(revision); setExpired(false); setChangePath(r.bases.length > 1);
    if (!historical) {
      const state = await api.invoke("terminal:command:state", { ...target, includeRecent:true }) as CommandState;
      setManual(state.recent?.filter(c => c.source === "user") || []);
    }
  }
  async function save() {
    const r = await api.invoke("terminal:diagnosis:report", { ...target, reportId:report?.reportId, action:"save", baseId, content, path });
    if (r.sanitized) { edit(r.sanitized); notify("已遮盖可能的敏感内容，请复核再保存"); return; }
    setSaved(true); notify(r.warning || "已保存到知识库 · " + r.path);
  }
  const stale = expired || source !== revision;
  const copy = <button className={report?.bases.length ? "" : "df-primary"} disabled={busy} onClick={() => run(async () => {
            const result = await api.invoke("terminal:diagnosis:report", { ...target, action:"sanitize", content });
            if (result.content !== content) { edit(result.content); notify("已遮盖可能的敏感内容，请复核再复制"); return; }
            await navigator.clipboard.writeText(content); notify("已复制 Markdown");
          })}>复制 Markdown</button>;
  return <>{historical && <button disabled={busy} onClick={() => run(preview)}>{recover ? "恢复报告草稿" : "导出历史摘要"}</button>}
    {report && (historical || open) && createPortal(<div className="df-overlay df-verify" onKeyDown={e => {
      if (e.key === "Escape") { e.stopPropagation(); close(); }
    }}>
      <section className="df-check-panel df-report" role="dialog" aria-label="排障报告">
        <header><strong>排障报告</strong><button onClick={close}>关闭</button></header>
        {(!!report.bases.length || !historical && !saved) && <details><summary>更多操作</summary>
        {!!report.bases.length && copy}
        {!historical && !saved && <DiagnosisGenerate target={target} kind="report" label="AI 整理说明" draft={content}
          accept={r => edit(old => old + "\n\n### Pi 推测（待核实）\n" + r.analysis + "\n\n### 后续建议\n" + r.advice)}/>}
        {!historical && !saved && !!manual?.length && <details><summary>补充手动处理记录</summary>
          <div className="df-inline"><select value={entry} onChange={e => setEntry(e.target.value)}>
            <option value="">选择本轮手动命令</option>
            {manual.map(c => <option key={c.commandId} value={c.commandId}>{new Date(c.startedAt).toLocaleTimeString()} {c.label} · 退出 {c.exitCode}</option>)}
          </select>
          <input placeholder="处理说明" maxLength={120} value={label} onChange={e => setLabel(e.target.value)}/>
          <button disabled={!entry || !label.trim() || busy} onClick={() => run(async () => {
            const updated = await api.invoke("terminal:diagnosis:case", {...target,action:"attachManual",commandId:entry,label});
            const r = await api.invoke("terminal:diagnosis:report", {...target,action:"preview"});
            setReport(r); setSource(updated.revision);
            const row = updated.attempts.find(c => c.commandId === entry);
            edit(old => old + "\n\n- 手动补充 · " + label + " · 退出 " + (row?.exitCode ?? "未知"));
            setEntry(""); setLabel("");
          })}>添加</button></div></details>}
        </details>}
        {stale && <p>记录已更新或预览已过期，原稿仍可复制。<button disabled={busy} onClick={() => run(preview)}>{saved ? "生成最新报告" : "用最新记录替换草稿"}</button></p>}
        <p>请检查正文和路径，删除敏感信息。编辑不会更改验证结论。</p>
        <textarea aria-label="报告正文" readOnly={saved} value={content} onChange={e => edit(e.target.value)}/>
        {report.bases.length ? <div className="df-inline">
          {changePath && !saved ? <>
          <select aria-label="目标知识库" disabled={saved} value={baseId} onChange={e => select(e.target.value)}>
            <option value="">选择知识库</option>
            {report.bases.map(b => <option value={b.id} key={b.id}>{b.name}</option>)}</select>
          <input aria-label="报告路径" disabled={saved} value={path} onChange={e => rename(e.target.value)}/>
          </> : <><span>{report.bases.find(b => b.id === baseId)?.name} / {path}</span>
          {!saved && <button onClick={() => setChangePath(true)}>更改</button>}</>}
        </div> : <p>当前对话未绑定知识库，可复制 Markdown。</p>}
        {status && <p role="status">{status}</p>}
        <footer>
          {!report.bases.length && copy}
          {saved ? <button onClick={() => run(async () => { await api.invoke("knowledge:open_file", {baseId,path}); })}>打开笔记</button> :
            !!report.bases.length && <button className="df-primary" disabled={busy || stale || !baseId || !content.trim() || !path} onClick={() => run(save)}>保存到知识库</button>}
        </footer>
      </section>
    </div>,document.body)}
  </>;
}
