import type { ChatMsg } from "./chatMessages";
import type { CaseData, DiagnosisTurn, Verification, CommandState } from "./terminalDiagnosis";

export function verificationLabel(data: Verification) {
  if (data.outdated) return "验证已过期";
  if (data.results.some(row => row.state === "failed")) return "验证未通过";
  if (!data.results.length || data.results.some(row => row.state !== "passed")) return "验证未完成";
  return data.confirmed ? "用户确认已恢复" : "所选检查已通过";
}

export function terminalOutcome(fact: NonNullable<ChatMsg["terminalFact"]>) {
  const known = fact.status === "exited" && fact.sawStart && fact.trustedEnd && Number.isInteger(fact.exitCode);
  const status = known ? "退出 " + fact.exitCode : ({
    running: "执行中", unknown: "结果未知", exited: "结果未知",
    disconnected: "连接中断 · 结果未知", cancelled: "已取消或接管", "timed-out": "已超时",
  }[fact.status] ?? "结果未知");
  const duration = fact.sawStart && Number.isFinite(fact.durationMs) && fact.durationMs! >= 0
    ? (fact.durationMs! / 1000).toFixed(1) + "s" : "";
  const success = !!known && fact.exitCode === 0;
  return { status, duration, success, failed: !success && fact.status !== "running" };
}

export function diagnosisSteps(messages: ChatMsg[], turn: DiagnosisTurn, live?: CommandState) {
  const steps = new Map<string, { label: string; status: string; commandId?: string; failed: boolean }>();
  for (const m of messages) {
    if (m.type !== "tool" || m.toolRequestId !== turn.requestId || !m.toolCallId ||
        !["Terminal", "terminal_context"].includes(m.toolName || "")) continue;
    const current = live?.sessionId === turn.sessionId ? live.current : undefined;
    const running = current?.tool?.requestId === turn.requestId && current.tool.toolCallId === m.toolCallId;
    const fact = m.terminalFact ?? (running ? current : undefined);
    let label = m.toolName === "Terminal" ? "终端命令" : "读取终端状态";
    if (m.toolName === "Terminal" && m.toolArgs) {
      try {
        const args = JSON.parse(m.toolArgs);
        if (typeof args.command === "string") label = args.command.split(/\s+/)[0].slice(0, 32) || label;
      } catch { /* incomplete streaming parameters */ }
    }
    const outcome = fact && terminalOutcome(fact);
    const status = fact?.status === "running" && live?.activity === "password" ? "等待密码" : outcome?.status ?? {
      awaiting_approval: "待审批", awaiting_input: "等待输入", denied: "已拒绝", error: "失败或取消",
      done: m.toolName === "Terminal" ? "工具已返回" : "已读取", running: "处理中", streaming: "准备中",
    }[m.toolStatus || "streaming"];
    steps.set(m.toolCallId, {
      label, status: status + (outcome?.duration ? " · " + outcome.duration : ""),
      commandId: fact?.sawStart ? fact.commandId : undefined,
      failed: outcome ? outcome.failed
        : m.toolStatus === "error" || m.toolStatus === "denied",
    });
  }
  return [...steps.values()];
}

export type DiagnosisAction = "plan" | "verify" | "followUp" | "report" | "confirm" | "results" | "retry" | "pause" | "stop" | "history";

export function diagnosisActions(data: CaseData | null | undefined, connected: boolean, streaming: boolean, awaitingInput: boolean): DiagnosisAction[] {
  if (!connected) return ["history"];
  if (awaitingInput) return [];
  const plan = data?.plan;
  if (plan?.busy || plan?.continuous) return ["pause", "stop"];
  if (streaming || data === undefined) return [];
  if (!data) return ["followUp"]; // A command explanation has no case.
  const { steps } = data.plan;
  const pending = steps.some(s => s.state === "pending");
  if (steps.some(s => ["failed","unknown","interrupted","denied"].includes(s.state))) return ["plan","verify"];
  const last = data.verifications.at(-1);
  if (last) {
    if (last.outdated) return ["retry","followUp"];
    if (last.results.length && last.results.every(r => r.state === "passed"))
      return [last.confirmed ? "report" : "confirm","results"];
    if (last.results.some(r => r.state === "pending")) return ["results","followUp"];
    return ["followUp","retry"];
  }
  if (pending) return ["plan","verify"];
  return data.attempts.length || steps.some(s => s.state === "exited") ? ["verify","followUp"] : ["followUp","verify"];
}
