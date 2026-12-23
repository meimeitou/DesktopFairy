import { useEffect, useEffectEvent, useRef, useState } from "react";
import { warning } from "@cherrystudio/ui";
import type { Target, Generation } from "../../shared/terminalDiagnosis";
import { assertDiagnosisTarget } from "../../shared/terminalDiagnosis";

export default function DiagnosisGenerate({ target, kind, label, notes, draft, accept, extra: supplied, editExtra }: {
  target: Target; kind: "plan" | "checks" | "report"; label: string; notes?: string; draft?: string;
  extra?: string; editExtra?: (value: string) => void;
  accept: (value: Generation) => void;
}) {
  const [preview, show] = useState<Generation>();
  const [busy, setBusy] = useState(false);
  const [question, ask] = useState("");
  const [local, setLocal] = useState("");
  const extra = supplied ?? local;
  const edit = editExtra ?? setLocal;
  const pending = useRef<() => void>(undefined);
  function cancel() {
    pending.current?.();
    pending.current = undefined;
    setBusy(false); show(undefined);
  }
  const prepare = useEffectEvent(() => { void start(); });
  useEffect(() => () => { pending.current?.(); pending.current = undefined; }, []);
  useEffect(() => {
    if (pending.current) cancel();
    if (kind === "checks") prepare();
  }, [kind, notes, draft, extra]);
  async function start() {
    if (pending.current) return;
    const generationId = crypto.randomUUID();
    const request = (action: string, payload = {}) => window.electronAPI.invoke("terminal:diagnosis:generate",
      { ...target, kind, generationId, action, ...payload });
    const abort = () => { void request("cancel").catch(() => {}); };
    pending.current = abort;
    setBusy(true);
    try {
      assertDiagnosisTarget({ ...target, label });
      const result = await request("preview", { notes: [notes,extra].filter(Boolean).join("\n") });
      if (pending.current === abort) {
        show(result);
        submit.current = async () => {
          setBusy(true);
          try {
            assertDiagnosisTarget({ ...target, label });
            const value = await request("run", { previewId: result.previewId });
            if (pending.current !== abort) return;
            assertDiagnosisTarget({ ...target, label });
            ask(value.question || "");
            if (!value.question) accept(value);
          } catch (e) { if (pending.current === abort) warning((e as Error).message); }
          finally { if (pending.current === abort) cancel(); }
        };
      }
    } catch (e) {
      if (pending.current === abort) { warning((e as Error).message); cancel(); }
    } finally { if (pending.current === abort) setBusy(false); }
  }
  const submit = useRef<() => Promise<void>>(undefined);
  const data = preview?.data;
  const parts = Object.entries(data?.evidence ?? {});
  const history = parts.filter(([id]) => id.startsWith("H")).length;
  return <section className="df-generate">
    {question && <p>{question}</p>}
    {(!preview || kind === "checks") && <div className="df-inline">
      <input aria-label="生成补充要求" placeholder="补充目标或限制（可选）" maxLength={1000} value={extra}
        onChange={e => { cancel(); edit(e.target.value); }}/>
      {!preview && <button className="df-primary" disabled={busy} onClick={start}>{kind === "checks" ? "刷新预览" : label}</button>}
    </div>}
    {data && <>
      <p>{data.question}</p>
      <details>
        <summary>核对发送材料 · {parts.length-history} 条证据 · {history} 条历史 · {data.attempts.length} 次操作</summary>
        <p>终端 {data.shell || "未知"} · 含原文，请检查敏感内容及截断标记</p>
        {data.notes && <p>补充要求 · {data.notes}</p>}
        {parts.map(([id,text]) => <pre key={id}>{id} · {text}</pre>)}
        {data.attempts.map(a => <p key={a.commandId}>{a.label} · 退出 {a.exitCode ?? "未知"}</p>)}
        {data.verification?.checks.map((c,i) => <p key={i}>{c.description} · {data.verification.results[i].reason}</p>)}
        {data.remaining?.map(s => <p key={s.id}>{s.title} · {s.purpose}<code>{s.command}</code></p>)}
      </details>
      <footer>
        {kind !== "checks" || busy ? <button onClick={cancel}>取消生成</button> : <small>仅生成建议，不执行命令</small>}
        <button className="df-primary" disabled={busy} onClick={() => submit.current?.()}>{busy ? "生成中…" : kind === "checks" ? label : "确认生成"}</button>
      </footer>
    </>}
  </section>;
}
