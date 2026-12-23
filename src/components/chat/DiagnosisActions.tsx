import { diagnosisText, rememberText } from "../../shared/terminalDiagnosis";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, warning } from "@cherrystudio/ui";
import { diagnosisActions, type DiagnosisAction } from "../../shared/diagnosisProgress";
import type { CaseData, DiagnosisInput, Target, Verification } from "../../shared/terminalDiagnosis";
import { getTerminalSessionId, subscribeTerminalSessions } from "../../shared/terminalSessionRegistry";
import DiagnosisPlan from "./DiagnosisPlan";
import DiagnosisVerification from "./DiagnosisVerification";
import DiagnosisReport from "./DiagnosisReport";

const api = window.electronAPI;
type Props = {
  target: Target; mode: string; host: string; visible: boolean; streaming: boolean; awaiting: boolean;
  reveal: () => void; storedId?: string; save: (v: Verification) => void;
  submit: (task: DiagnosisInput) => Promise<void>; preflight: () => void;
};
type Panel = "followUp" | "plan" | "verify" | "report";
const initial = "请在当前终端继续检查原因，先报告检查结果，不修改系统。";

export default function DiagnosisActions(props: Props) {
  const { target, mode, host, visible, awaiting, streaming, submit } = props;
  const { topicId, tabId, sessionId, rootRequestId } = target;
  const connected = useSyncExternalStore(subscribeTerminalSessions, () => getTerminalSessionId(tabId) === sessionId);
  const [data, setData] = useState<CaseData | null>();
  const disabled = data?.terminalEnabled === false;
  const [unavailable, setUnavailable] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const scratch = diagnosisText(target);
  const [text, setText] = useState(scratch.followUp ?? initial);
  function edit(value: string) {
    rememberText(target,{followUp:value === initial ? undefined : value});
    setText(value);
  }
  const [retry, setRetry] = useState(0);
  const trigger = useRef<HTMLElement | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const revision = useRef(-1);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    const read = () => getTerminalSessionId(tabId) === sessionId && void api.invoke("terminal:diagnosis:case", { topicId, tabId, sessionId, rootRequestId, action:"read" })
      .then(value => {
        if (!live) return;
        setUnavailable(false);
        if (value && value.revision < revision.current) return;
        revision.current = value?.revision ?? -1;
        setData(prev => prev && value && prev.revision === value.revision &&
          prev.terminalEnabled === value.terminalEnabled ? prev : value);
      }).catch(() => { if (live && !streaming) setUnavailable(true); });
    const off = api.onDiagnosisUpdated?.(v => {
      if (v.topicId === topicId && v.tabId === tabId && v.rootRequestId === rootRequestId &&
          v.sessionId === sessionId && v.revision > revision.current) read();
    });
    read();
    return () => { live = false; off?.(); };
  }, [connected, topicId, tabId, sessionId, rootRequestId, streaming, mode, visible]);

  const actions = diagnosisActions(data, connected && !unavailable, streaming, awaiting);
  const plan = data?.plan;
  const pending = plan?.steps.filter(s => s.state === "pending").length;
  const labels: Record<DiagnosisAction,string> = {
    plan: pending ? "查看计划 · 剩余 " + pending + " 步" : plan?.steps.length ? "查看计划" : "排障计划",
    verify:"验证结果", report:"生成报告", followUp:"继续排查", confirm:"确认已恢复", results:"查看结果",
    retry:"重新验证", pause:"暂停", stop:"停止计划", history:"查看记录",
  };
  function close() {
    setPanel(null);
    requestAnimationFrame(() => (trigger.current?.isConnected ? trigger.current : more.current)?.focus());
  }
  function activate(action: DiagnosisAction, button: HTMLElement | null) {
    trigger.current = button;
    if (action === "history") {
      setPanel(null);
      props.reveal();
      return;
    }
    if (action === "confirm") {
      const v = data?.verifications.at(-1);
      if (v) void api.invoke("terminal:diagnosis:verification", {...target,action:"evaluate",id:v.id,
        expectedRevision:v.revision,confirm:true}).then(props.save).catch(e => warning(e.message));
      return;
    }
    if (action === "retry") setRetry(n => n+1);
    if (action === "pause" || action === "stop") return;
    const next = action === "results" || action === "retry" ? "verify" : action;
    if (panel === next && action !== "retry" && action !== "results") close();
    else setPanel(next);
  }
  const offline = actions[0] === "history";
  const running = actions[0] === "pause";
  const idle = !!actions.length && !offline && !running;
  const menu: DiagnosisAction[] = ["plan", "followUp", "verify", "report", "history"];
  const extras = menu.filter(a => (panel === "followUp" ? a !== "followUp" : !actions.includes(a)) && !(a === "verify" && (actions.includes("results") || actions.includes("retry"))));
  const allow = !disabled && mode !== "plan";
  const modeLabel = disabled ? "终端工具已禁用" : ({ normal:"审批", plan:"只读", smart:"智能", "full-auto":"自动" })[mode];
  const common = {target, mode, host, visible, streaming, submit, allow, onClose:close, modeLabel};
  return <div className="diagnosis-followup df-verify df-actions" hidden={!actions.length} onKeyDown={e => {
    if (e.key === "Escape" && panel && !e.defaultPrevented) { e.stopPropagation(); close(); }
  }}>
    {offline && <span>{connected ? "原排障已结束" : "原排障终端已断开"}</span>}
    {offline && (scratch.followUp || scratch.plan || scratch.checks) && <details>
      <summary>查看草稿</summary>
      <textarea aria-label="上次排障草稿" readOnly rows={5}
        value={[scratch.followUp,scratch.plan,scratch.checks].filter(Boolean).join("\n\n")}/>
    </details>}
    {idle && panel === "followUp" ? <>
      <span>{host} · {modeLabel}</span>
      <input autoFocus aria-label="排障追问" value={text} onChange={e => edit(e.target.value)}/>
      <button className="df-primary" disabled={!text.trim()} onClick={() => {
        void submit({...target,label:text.trim(),diagnosisFollowUp:{requestId:rootRequestId,sessionId}})
          .then(() => { edit(initial); close(); }).catch(e => warning(e.message));
      }}>发送</button>
      <button onClick={() => {edit(initial); close();}}>取消</button>
    </> : !running && actions.map((a,i) => <button className={i ? "" : "df-primary"} key={a}
      onClick={e => activate(a,e.currentTarget)}>{labels[a]}</button>)}
    {idle && data && <DropdownMenu>
      <DropdownMenuTrigger asChild><button ref={more} aria-label="更多排障操作">更多</button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top">
        {extras.map(a => <DropdownMenuItem key={a} onSelect={() => activate(a,more.current)}>{labels[a]}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>}
    {!offline && plan && <>
      <DiagnosisPlan {...common} plan={plan} open={panel === "plan" && visible && (idle || running)} running={running}/>
      <DiagnosisVerification {...common} canConfirm={!actions.includes("confirm") && !data.verifications.at(-1)?.outdated} open={panel === "verify" && idle && visible} retry={retry} preflight={props.preflight}
        storedId={props.storedId} save={props.save} revision={data.verifications.at(-1)?.revision} activeId={data.verifications.at(-1)?.id} caseRevision={data.revision}/>
      <DiagnosisReport target={target} open={panel === "report" && idle && visible} onClose={close} revision={data.revision}/>
    </>}
  </div>;
}
