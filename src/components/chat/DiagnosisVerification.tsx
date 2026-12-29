import { useAnchoredPanel } from "../../hooks/useAnchoredPanel";
import { getTerminalSessionId } from "../../shared/terminalSessionRegistry";
import { rememberText } from "../../shared/terminalDiagnosis";
import { useLayoutEffect, useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { warning } from "@cherrystudio/ui";
import { verificationLabel } from "../../shared/diagnosisProgress";
import { locateCommand } from "../../shared/terminalBlockNavigation";
import { assertDiagnosisTarget, type Check, type CommandState, type DiagnosisInput, type Verification, type Target } from "../../shared/terminalDiagnosis";

import DiagnosisGenerate from "./DiagnosisGenerate";

const api = window.electronAPI;
const blank = (): Check => ({ description: "", kind: "exit", code: 0, command: "" });

function expectation(c: Check) {
  const op = {lt:"<",lte:"≤",eq:"=",gte:"≥",gt:">"}[c.op!];
  const match = {outputEquals:"等于",contains:"包含",notContains:"不含",number:op}[c.kind];
  return c.kind === "manual" ? "人工核对" : "期望退出 " + c.code + (c.text ? " · 输出" + match + " " + c.text : "");
}

export default function DiagnosisVerification({ target, storedId, submit, save, allow, modeLabel, host, open, onClose,
  activeId, revision, streaming, retry, preflight, canConfirm, caseRevision }: {
  target: Target; storedId?: string; submit: (task: DiagnosisInput) => Promise<void>;
  save: (value: Verification) => void; allow: boolean; modeLabel: string; host: string; open: boolean;
  onClose: () => void; caseRevision: number; canConfirm: boolean; activeId?: string; revision?: number; streaming: boolean; retry: number; preflight: () => void;
}) {
  const {topicId, tabId, sessionId, rootRequestId} = target;
  const [checks, setChecks] = useState<Check[]>([blank()]);
  const [value, setValue] = useState<Verification>();
  const [question, setQuestion] = useState("");
  const [unsent, setUnsent] = useState("");
  const [draft, setDraft] = useState(false);
  const panelRef = useAnchoredPanel<HTMLElement>(open, { width: 440, align: "end", maxHeight: 490 });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const lock = useRef(false);
  const [notes, setNotes] = useState("");
  useLayoutEffect(() => {
    const lines = checks.filter(c => c.description || c.command || c.text)
      .map(c => [c.description,c.command,expectation(c)].filter(Boolean).join(" · "));
    const text = [question,unsent,notes,...lines].filter(Boolean).join("\n");
    if (text || editing || draft) rememberText(target,{checks:text});
  },[target,question,unsent,notes,checks,editing,draft]);
  const readToken = useRef(0);
  const id = value?.id ?? storedId;
  const latest = useRef<Verification | undefined>(undefined);
  const accept = useCallback((next: Verification) => {
    if (latest.current?.id === next.id && latest.current.revision >= next.revision) return;
    latest.current = next;
    setValue(next);
    setStale(false);
    if (next.results.some(r => r.state !== "pending")) save(next);
  }, [save]);

  useEffect(() => {
    let alive = true;
    function refresh() {
      if (getTerminalSessionId(tabId) !== sessionId) return;
      const token = ++readToken.current;
      void api.invoke("terminal:diagnosis:verification", { topicId, tabId, sessionId, rootRequestId, action:"active" })
        .then(next => {
          if (!alive || token !== readToken.current) return;
          if (next) accept(next);
          else if (id && !streaming) setStale(true);
        }).catch(() => { if (alive && id && !streaming) setStale(true); });
    }
    const off = api.onTerminalCommandChanged?.(state => {
      if (id && state.sessionId === sessionId && state.latest && !state.current) refresh();
    }, sessionId);
    refresh();
    return () => { alive = false; off?.(); };
  }, [topicId, tabId, sessionId, rootRequestId, id, accept, activeId, revision, streaming]);

  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try { assertDiagnosisTarget({ ...target, label: "" }); await fn(); }
    catch (err) { warning((err as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }
  function update(i: number, patch: Partial<Check>) {
    setChecks(checks.map((c, j) => i === j ? { ...c, ...patch } : c));
  }
  function evaluate(fields: Record<string, unknown>) {
    void run(async () => accept(await api.invoke("terminal:diagnosis:verification", {
      ...target, action: "evaluate", id, expectedRevision: value?.revision, ...fields,
    })));
  }
  function fill(index: number) {
    void run(async () => {
      const state = await api.invoke("terminal:command:state", { tabId, sessionId }) as CommandState;
      assertDiagnosisTarget({ ...target, label: "" });
      await api.invoke("terminal:command:insert", { ...target, verificationId: id, index, epoch: state.epoch });
    });
  }
  function begin(automatic: boolean, reuse = false) {
    void run(async () => {
      if (automatic) preflight();
      ++readToken.current;
      const next = await api.invoke("terminal:diagnosis:verification", reuse ?
        {...target, action:"read", id} : {...target, action:"begin", checks});
      accept(next);
      setDraft(false); setEditing(false); setUnsent("");
      if (!automatic) return;
      if (next.results.some(r => r.state !== "pending")) throw new Error("已有检查结果，请核对后重新验证");
      try {
        preflight();
        assertDiagnosisTarget({...target,label:""});
        await submit({...target, label: question.trim() || "请按已确认的命令逐项验证，不修改系统。",
          diagnosisFollowUp:{requestId:rootRequestId,sessionId}, verificationId:next.id});
      } catch (err) {
        const current = await api.invoke("terminal:diagnosis:verification", {...target,action:"read",id:next.id}).catch(() => null);
        if (current) accept(current);
        if (current?.results.every(r => r.state === "pending"))
          setUnsent("未发送 · " + (err as Error).message);
        else throw err;
      }
    });
  }
  function restart(checks: Check[]) {
    setChecks(checks); setDraft(true); setEditing(false); setUnsent("");
  }
  useEffect(() => {
    if (retry) {
      if (latest.current) restart(latest.current.checks);
      else setEditing(true);
    }
  }, [retry]);
  const showForm = draft || !value || stale;
  const automatic = checks.filter(c => c.kind !== "manual").length;
  const pendingCommands = value?.checks.some((c,i) => c.command && value.results[i].state === "pending");
  const canBegin = checks.every(c => c.description.trim() && (c.kind === "manual" ||
    (c.command?.trim() && (c.kind === "exit" || c.text?.trim()))));

  if (!open) return null;
  return <section ref={panelRef} className="df-check-panel" role="dialog" aria-label="结果验证">
      <header><strong>验证结果 · {host}</strong><span>{modeLabel}</span>
        <button aria-label="收起验证" onClick={onClose}><X size={14}/></button></header>
      {showForm ? <>
        {!editing && !canBegin && !draft && <>
          <DiagnosisGenerate target={target} kind="checks" label="生成验证方案" extra={notes} editExtra={setNotes} draft={String(caseRevision)}
            accept={result => restart(result.checks)}/>
          <button onClick={() => setEditing(true)}>手动填写</button>
        </>}
        {editing ? <>
        {checks.map((c, i) => <fieldset key={i}>
          <div><input placeholder="验证目标，如服务可用" aria-label="验证目标" value={c.description} maxLength={200}
            onChange={e => update(i, { description: e.target.value })}/>
          {checks.length > 1 && <button onClick={() => setChecks(checks.filter((_, j) => j !== i))}>移除</button>}</div>
          <div><select aria-label="检查类型" value={c.kind} onChange={e => update(i, { kind: e.target.value as Check["kind"], op: c.op ?? "lt", code: c.code ?? 0 })}>
            <option value="exit">退出码</option><option value="outputEquals">输出完全匹配</option><option value="contains">包含</option>
            <option value="notContains">不包含</option><option value="number">数值比较</option><option value="manual">人工核对</option>
          </select>
          {c.kind !== "manual" && <><span>期望退出</span>
            <input type="number" min="0" max="255" aria-label="期望退出码" value={c.code ?? 0}
              onChange={e => update(i, { code: Number(e.target.value) })}/></>}
          </div>
          {c.kind !== "manual" && <input placeholder="输入要核对的完整命令" aria-label="检查命令" value={c.command ?? ""}
            onChange={e => update(i, { command: e.target.value })}/>}
          {c.kind === "number" && <select aria-label="数值条件" value={c.op} onChange={e => update(i, {op: e.target.value as Check["op"]})}>
            {Object.entries({lt:"小于",lte:"小于等于",eq:"等于",gte:"大于等于",gt:"大于"}).map(([k,v]) => <option value={k} key={k}>{v}</option>)}
          </select>}
          {c.kind !== "exit" && c.kind !== "manual" && <input placeholder="期望输出，如 200" aria-label="期望输出" value={c.text ?? ""}
            onChange={e => update(i, { text: e.target.value })}/>}
        </fieldset>)}
          {checks.length < 5 && <button onClick={() => setChecks([...checks,blank()])}>＋ 添加检查</button>}
        </> : canBegin && checks.map((c,i) => <fieldset key={i}>
          <strong>{c.description}</strong>
          {c.kind !== "manual" && <code>{c.command}</code>}
          <span>{expectation(c)}</span>
        </fieldset>)}
        {(editing || canBegin || draft) && <>
          {allow && !!automatic && <input aria-label="验证问题" placeholder="补充验证问题（可选）" value={question} onChange={e => setQuestion(e.target.value)}/>}
          {!!automatic && automatic !== checks.length && <p>{automatic} 项命令 · {checks.length - automatic} 项人工核对</p>}
          <footer>
            {!editing && <button disabled={busy} onClick={() => setEditing(true)}>编辑条件</button>}
            <button disabled={busy} onClick={() => { setEditing(false); setDraft(false); setChecks([blank()]); }}>取消</button>
            <button disabled={!canBegin || busy} className={allow && automatic ? "" : "df-primary"}
              onClick={() => begin(false)}>开始手动验证</button>
            {allow && !!automatic && <button disabled={!canBegin || busy} className="df-primary" onClick={() => begin(true)}>
              确认并验证 · {automatic} 项</button>}
          </footer>
        </>}
      </> : <>
        <p>{verificationLabel(value)}{!value.confirmed && pendingCommands && " · 手动执行后选择对应记录，或交给 Pi 检查。"}</p>
        {value.checks.map((c, i) => {
          const result = value.results[i];
          return <fieldset key={i}>
            <strong>{c.description}</strong>
            {result.timestamp && <small>检查时间 {new Date(result.timestamp).toLocaleTimeString()}</small>}
            {c.command && <><code>{c.command}</code><div>{expectation(c)}</div></>}
            <div className={"df-result df-" + result.state}>
              <span>{{ pending: "待检查", inconclusive: "无法判断", passed: "已通过", failed: "未通过" }[result.state]} · {result.reason}</span>
              {result.commandId && <button onClick={() => locateCommand({ tabId, sessionId, commandId: result.commandId! }, topicId)}>定位</button>}
            </div>
            {!value.confirmed && (c.kind === "manual" ? <div>
              <button onClick={() => evaluate({ index: i, manual: true })}>人工确认通过</button>
              <button onClick={() => evaluate({ index: i, manual: false })}>未通过</button></div> : <>
              <button onClick={() => fill(i)}>填入终端</button>
              {value.candidates.filter(item => item.index === i).map(item =>
                <button key={item.commandId} data-candidate={item.commandId} onClick={() => evaluate({ index: i, commandId: item.commandId })}>
                  采用 {new Date(item.startedAt).toLocaleTimeString()} · 退出 {item.exitCode ?? "未知"}
                </button>)}
            </>)}
          </fieldset>;
        })}
        {!!unsent && value.results.every(r => r.state === "pending") && <p className="df-failed">{unsent}</p>}
        <footer>
          <button disabled={busy} onClick={() => restart(value.checks)}>重新验证</button>
          {canConfirm && !value.confirmed && value.results.every(r => r.state === "passed") &&
            <button className="df-primary" disabled={busy} onClick={() => evaluate({confirm:true})}>确认已恢复</button>}
          {allow && pendingCommands && value.results.every(r => r.state === "pending") &&
            <button className="df-primary" disabled={busy} onClick={() => begin(true,true)}>
              {unsent ? "重试发送" : "确认并验证"}</button>}
        </footer>
      </>}
    </section>;
}
