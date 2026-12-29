import { useAnchoredPanel } from "../../hooks/useAnchoredPanel";
import { rememberText } from "../../shared/terminalDiagnosis";
import { useEffect, useLayoutEffect, useEffectEvent, useRef, useState } from "react";
import { warning } from "@cherrystudio/ui";
import { assertDiagnosisTarget, type Plan, type Step, type Target, type DiagnosisInput } from "../../shared/terminalDiagnosis";
import { locateCommand } from "../../shared/terminalBlockNavigation";
import DiagnosisGenerate from "./DiagnosisGenerate";

const api = window.electronAPI;
const labels: Record<string,string> = {
  pending:"待处理", skipped:"已跳过", denied:"未执行", interrupted:"已中断", unknown:"结果未知",
  exited:"已执行", failed:"检查异常", waiting:"等待调用", approving:"核对授权", running:"执行中",
};
const blank = (): Step => ({ id: crypto.randomUUID(), title:"", purpose:"", command:"", kind:"check", batch:false, selected:true, state:"pending" });
type Props = {
  target: Target; mode: string; host: string; streaming: boolean; visible: boolean;
  submit: (task: DiagnosisInput) => Promise<void>; plan: Plan; open: boolean; running: boolean;
  onClose: () => void; allow: boolean; modeLabel: string;
};

export default function DiagnosisPlan({ target, mode, host, streaming, visible, submit, plan, open,
  onClose, allow, modeLabel, running }: Props) {
  const panelRef = useAnchoredPanel<HTMLElement>(open, { width: 440, align: "end", maxHeight: 490 });
  const [editing, edit] = useState<Step[]>();
  const [proposal, propose] = useState<Step[]>();
  const [confirmation, setConfirm] = useState("");
  const [locked, lock] = useState(false);
  const { topicId, tabId, rootRequestId, sessionId } = target;
  useLayoutEffect(() => {
    if (editing || proposal) rememberText(target,{plan:(editing ?? proposal)?.map(s =>
      [s.title,s.purpose,s.command].filter(Boolean).join(" · ")).join("\n")});
  }, [editing,proposal,target]);
  const auto = useRef(false);
  const generation = useRef(0);
  const submitting = useRef(false);
  const latest = useRef(plan);
  useLayoutEffect(() => {
    if (plan.revision >= latest.current.revision) latest.current = plan;
  }, [plan]);

  function interrupt(action: "pause" | "stop", p = latest.current) {
    auto.current = false;
    generation.current++;
    if (!p.continuous && !p.busy) return;
    void api.invoke("terminal:diagnosis:plan", { ...target, action, planId:p.id,
      revision:p.revision, attemptId:p.attempt?.attemptId }).catch(() => {});
  }
  const pause = useEffectEvent(() => interrupt("pause"));
  useLayoutEffect(() => {
    const onHide = () => { if (document.hidden) pause(); };
    document.addEventListener("visibilitychange", onHide);
    if (!visible || !allow) pause();
    return () => { document.removeEventListener("visibilitychange", onHide); pause(); };
  }, [visible, allow, mode, topicId, tabId, rootRequestId, sessionId]);

  async function act(action: string, step?: Step) {
    if (submitting.current || plan.revision !== latest.current.revision) return;
    submitting.current = true;
    lock(true);
    const token = generation.current;
    const execute = ["next","batch","single","retry"].includes(action);
    let value: Plan | undefined;
    try {
      if (execute) {
        assertDiagnosisTarget({ ...target, label:"" });
        if (!allow || document.hidden || !visible || streaming) throw new Error("请回到可执行的终端");
      }
      auto.current = action === "batch" || action === "next";
      value = await api.invoke("terminal:diagnosis:plan", {
        ...target, planId:plan.id, revision:plan.revision, action, mode, stepId:step?.id,
        ...(action === "select" && {selected:!step.selected}),
        ...(!step?.batch && confirmation === plan.revision + step?.id && {confirmCommand:step?.command}),
        ...(action === "save" && {steps:editing}),
      });
      if (value.revision >= latest.current.revision) latest.current = value;
      setConfirm("");
      if (action === "save") { edit(undefined); propose(undefined); }
      if (execute && step && value.attempt) {
        if (token !== generation.current || document.hidden) { interrupt("pause",value); return; }
        assertDiagnosisTarget({...target,label:""});
        await submit({ ...target, label:"排障步骤 · " + step.title, planAttempt:value.attempt,
          diagnosisFollowUp:{requestId:rootRequestId,sessionId} });
      }
    } catch (e) {
      if (token !== generation.current) return;
      if (execute) interrupt("pause",value ?? plan);
      warning((e as Error).message);
    } finally { submitting.current = false; lock(false); }
  }
  const first = plan.steps.find(s => s.id === plan.batchIds[0]);
  const nextId = first?.id;
  const advance = useEffectEvent(() => {
    if (auto.current && latest.current.revision === plan.revision && first) void act("next",first);
  });
  useEffect(() => {
    if (!auto.current || !plan.continuous || plan.busy || locked || streaming || !visible || !nextId || !allow) return;
    const timer = setTimeout(() => advance(),500);
    return () => clearTimeout(timer);
  }, [plan.id,plan.revision,plan.continuous,plan.busy,nextId,locked,streaming,visible,allow]);
  const busy = plan.busy || plan.continuous || streaming || locked;
  const single = plan.steps.find(s => s.state === "pending" && !s.batch);
  const patch = (id: string, changes: Partial<Step>) => edit(old => old?.map(s => s.id === id ? {...s,...changes} : s));
  const complete = plan.steps.filter(s => ["exited","skipped"].includes(s.state));
  const panel = open && <section ref={panelRef} className="df-check-panel df-plan" role="dialog" aria-label="排障计划">
    <header><strong>排障计划 · {host}</strong>
      <span>{modeLabel}</span>
      <button aria-label="收起计划" onClick={onClose}>收起</button>
    </header>
    {!busy && (!plan.steps.length || editing) && <DiagnosisGenerate target={target} kind="plan" label={plan.steps.length ? "建议修订" : "生成排障计划"}
      draft={JSON.stringify(editing)} notes={editing ? editing.map(s => s.title).join("、") : undefined}
      accept={r => { if (editing || plan.steps.length) propose(r.steps); else edit(r.steps); }}/>}
    {proposal && <fieldset>
      <strong>建议替换待办 · 既有执行事实保留</strong>
      {proposal.map(s => <p key={s.id}>{s.title} · <code>{s.command}</code></p>)}
      <footer><button onClick={() => propose(undefined)}>保留原计划</button>
        <button onClick={() => { edit(proposal); propose(undefined); }}>采用并编辑</button></footer>
    </fieldset>}
    {editing ? <>
      {editing.map((s,i) => <fieldset key={s.id}>
        <div><input aria-label="步骤标题" placeholder="检查目标" value={s.title} onChange={e => patch(s.id,{title:e.target.value})}/>
          <button disabled={!i} onClick={() => {
            const rows = [...editing]; rows.splice(i,1); rows.splice(i-1,0,s); edit(rows);
          }}>上移</button>
          <button onClick={() => edit(editing.filter(r => r.id !== s.id))}>移除</button>
        </div>
        <input aria-label="步骤命令" placeholder="一条命令，留空为人工建议" value={s.command}
          onChange={e => patch(s.id,{command:e.target.value})}/>
        <input aria-label="步骤目的" placeholder="目的与关注结果" value={s.purpose} onChange={e => patch(s.id,{purpose:e.target.value})}/>
        <label><input type="checkbox" checked={s.kind === "change"} onChange={e =>
          patch(s.id,{kind:e.target.checked ? "change" : "check"})}/>要求单独确认</label>
      </fieldset>)}
      <p>只有可识别的简单检查才能连续执行。保存后请核对每一步。</p>
      <footer><button disabled={editing.length >= 8} onClick={() => edit([...editing,blank()])}>添加步骤</button>
        <button onClick={() => { rememberText(target,{plan:undefined}); edit(undefined); }}>取消</button>
        <button className="df-primary" disabled={!editing.length || busy} onClick={() => act("save")}>保存计划</button>
      </footer>
    </> : <>
      {first && single && <p>本次检查将在「{single.title}」前停止。</p>}
      {!!complete.length && <details>
        <summary>已处理 {complete.length} 步</summary>
        {complete.map(s => <div key={s.id}>{s.title} · {labels[s.state]}{s.exitCode != null && " · 退出 " + s.exitCode}
          {s.commandId && <button onClick={() => locateCommand({tabId,sessionId,commandId:s.commandId},topicId)}>定位</button>}
          {s.command && <button onClick={() => navigator.clipboard.writeText(s.command)}>复制</button>}
          {allow && !busy && s.state === "exited" && s.batch && <button onClick={() => act("retry",s)}>重试</button>}
        </div>)}
      </details>}
      {plan.steps.map((s,i) => {
        if (complete.includes(s)) return null;
        const confirm = confirmation === plan.revision + s.id;
        const pending = s.state === "pending";
        return <fieldset key={s.id}>
          <div>
            {pending && s.batch && <input aria-label={"选择" + s.title} type="checkbox" checked={s.selected} disabled={busy}
              onChange={() => act("select",s)}/>}
            <strong>{i+1}. {s.title}</strong>
            <span>{!s.command ? "人工建议" : pending && !s.batch ? "需单独确认" : labels[s.state]}
              {s.exitCode != null && " · 退出 " + s.exitCode}</span>
            <details className="df-step-menu"><summary aria-label="步骤操作">···</summary>
              {s.command && <button onClick={() => navigator.clipboard.writeText(s.command)}>复制</button>}
              {!busy && pending && <button onClick={() => act("skip",s)}>跳过</button>}
              {!busy && allow && s.command && <button onClick={() => {
                if (!s.batch) setConfirm(plan.revision + s.id);
                else void act(pending ? "single" : "retry",s);
              }}>{pending ? "单步执行" : "重试"}</button>}
            </details>
          </div>
          {s.command && <code>{s.command}</code>}
          {s.purpose && <small>{s.purpose}</small>}
          {s.commandId && <button onClick={() => locateCommand({ tabId,sessionId,commandId:s.commandId },topicId)}>定位</button>}
          {confirm && allow && !busy && <footer>
            <span>请核对 {host} 上的命令、参数和影响</span>
            <button onClick={() => setConfirm("")}>取消</button>
            <button className="df-primary" onClick={() => act(pending ? "single" : "retry",s)}>确认执行此命令</button>
          </footer>}
        </fieldset>;
      })}
      {!busy && <footer>
        <button onClick={() => {
          const pending = plan.steps.filter(s => s.state === "pending");
          edit(pending.length ? pending : [blank()]);
        }}>{plan.steps.length ? "编辑计划" : "手动编排"}</button>
        {first?.batch && allow && <button className="df-primary" onClick={() => act("batch",first)}>执行所选检查 · {plan.batchIds.length}</button>}
      </footer>}
    </>}
  </section>;
  return <>
    {running && <>
      <button className="df-primary" onClick={() => interrupt("pause")}>暂停</button>
      <button title="停止后续步骤和待审批请求，已写入的命令可能仍在运行" onClick={() => interrupt("stop")}>停止计划</button>
    </>}
    {panel}
  </>;
}
