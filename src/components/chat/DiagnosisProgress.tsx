import { chooseReferenceTarget } from "../../shared/conversationReference";
import { getWorkspaceNav } from "../../shared/workspaceNav";
import { boundTerminalLabel } from "../../shared/hostWorkspace";
import { diagnosisText } from "../../shared/terminalDiagnosis";
import { useContext, useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import type { ChatMsg } from "../../shared/chatMessages";
import { diagnosisSteps, verificationLabel } from "../../shared/diagnosisProgress";
import type { CommandState, DiagnosisTurn } from "../../shared/terminalDiagnosis";
import { TerminalTopicContext, locateCommand } from "../../shared/terminalBlockNavigation";
import { getTerminalSessionId } from "../../shared/terminalSessionRegistry";
import DiagnosisReport from "./DiagnosisReport";
import "./Diagnosis.css";

export default function DiagnosisProgress({ turn, messages, streaming }: {
  turn: DiagnosisTurn; messages: ChatMsg[]; streaming: boolean;
}) {
  const topic = useContext(TerminalTopicContext);
  const tabId = topic?.terminalTabId;
  const { sessionId, topicId, verification } = turn;
  const connected = tabId && topic?.id === topicId && getTerminalSessionId(tabId) === sessionId;
  const [live, setLive] = useState<CommandState>();
  const active = streaming && !turn.outcome;
  useEffect(() => {
    if (!active || !connected || !tabId) return;
    const update = (state: CommandState) => {
      if (state.sessionId === sessionId) setLive(prev => !prev || state.revision >= prev.revision ? state : prev);
    };
    const off = window.electronAPI.onTerminalCommandChanged?.(update, sessionId);
    void window.electronAPI.invoke("terminal:command:state", { sessionId, tabId }).then(s => update(s as CommandState)).catch(() => {});
    return off;
  }, [sessionId, tabId, active, connected]);
  const steps = diagnosisSteps(messages, turn, active ? live : undefined);
  const failed = steps.filter(s => s.failed).length;
  const count = steps.filter(s => s.commandId).length;
  const title = { analyze: "证据分析", investigate: "排查过程", verify: "验证过程" }[turn.phase];
  const state = active ? "进行中" : turn.outcome === "limited" ? "已达轮次上限" : turn.outcome === "error" ?
    "请求失败" : turn.outcome === "aborted" ? "已停止" : "";
  function shareResult() {
    if (!topic?.agentId || !verification) return;
    const message = messages.find(m => m.diagnosisTurn?.requestId === turn.requestId);
    if (!message) return;
    const root = messages.find(m => m.diagnosisTurn?.requestId === turn.rootRequestId);
    const current = messages.findLast(m => m.role === "user");
    const historical = getTerminalSessionId(tabId) !== sessionId || current?.id !== message.id;
    const summary = verificationLabel(verification);
    const rows = verification.checks.map((check, index) => {
      const result = verification.results[index];
      const status = { passed: "通过", failed: "未通过", pending: "待验证", inconclusive: "无法确认" };
      return [check.description, result && status[result.state], result?.reason].filter(Boolean).join(" · ");
    });
    chooseReferenceTarget({
      destination: "desktop",
      source: { kind: "message", topicId: topic.id, messageId: message.id, agentId: topic.agentId, surface: "terminal" },
      title: "排障结果 · " + (topic.name || title),
      host: boundTerminalLabel(tabId, getWorkspaceNav().terminal.groups) ?? undefined,
      verification: historical ? "历史记录（当前状态未验证）" : summary,
      text: [root?.content || message.content, ...rows].join("\n"),
    });
  }
  function link(label: string, commandId?: string) {
    return connected && commandId ? <button onClick={() => locateCommand({ tabId: tabId!, sessionId, commandId }, topicId)}
      title="定位终端">{label}<ArrowUpRight size={12}/></button> : <span>{label}</span>;
  }
  return <details className="df-progress">
    <summary>{title}{turn.phase === "analyze" ? " · " + (turn.refs?.length ?? 1) + " 条" : " · 已执行 " + count + " 条"}
      {!!failed && <span className="df-failed"> · {failed} 项异常</span>}
      {state && " · " + state}
      {verification && " · " + verificationLabel(verification)}
    </summary>
    {turn.refs?.map(ref => <div key={ref.partId}>{link(ref.partId + " · " + ref.label, ref.commandId)}</div>)}
    {steps.map((step, i) => <div key={i}>{link(step.label, step.commandId)}
      <span className={step.failed ? "df-failed" : ""}>{step.status}</span></div>)}
    {turn.history?.map(v => <div key={v.id}><span>此前 · {verificationLabel(v)}</span>
      {v.results.map((r,i) => <span key={i}>{r.timestamp && new Date(r.timestamp).toLocaleTimeString()} {r.reason}</span>)}</div>)}
    {verification?.checks.map((check, i) => <div key={i}>
      {link(check.description, verification.results[i]?.commandId)}<span>{verification.results[i]?.timestamp && new Date(verification.results[i].timestamp!).toLocaleTimeString()} · {verification.results[i]?.reason}</span></div>)}
    {verification && topic?.id === topicId && !streaming &&
      <div><button type="button" onClick={shareResult}>引用结果<ArrowUpRight size={12}/></button></div>}
    {!connected && tabId && topic?.id === topicId && messages.findLast(m => m.diagnosisTurn?.rootRequestId === turn.rootRequestId)?.diagnosisTurn === turn && <DiagnosisReport target={{tabId,topicId,sessionId,rootRequestId:turn.rootRequestId}}
      recover={!!diagnosisText({tabId,topicId,sessionId,rootRequestId:turn.rootRequestId}).report}
      historical={() => {
        const savedDraft = diagnosisText({tabId,topicId,sessionId,rootRequestId:turn.rootRequestId}).report;
        if (savedDraft) return savedDraft;
        const lines = ["# 排障记录 · 历史摘要","原终端已断开，以下仅包含聊天中保留的记录。"];
        for (const m of messages) {
          const t = m.diagnosisTurn;
          if (!t || t.rootRequestId !== turn.rootRequestId || t.topicId !== topicId) continue;
          for (const r of t.refs ?? []) lines.push("- " + r.partId + " · " + r.label);
          for (const s of diagnosisSteps(messages,t)) lines.push("- " + s.label + " · " + s.status);
          for (const v of [...(t.history ?? []),...(t.verification ? [t.verification] : [])]) {
            lines.push("## " + verificationLabel(v));
            v.results.forEach((r,i) => lines.push("- " + v.checks[i].description + " · " + r.reason));
          }
        }
        return lines.join("\n");
      }}/>}
    {!steps.length && !turn.refs?.length && !verification && <div>本轮没有可定位的检查记录</div>}
  </details>;
}
