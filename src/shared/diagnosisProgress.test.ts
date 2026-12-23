import { describe, expect, it } from "vitest";
import { diagnosisActions, diagnosisSteps, verificationLabel } from "./diagnosisProgress";
import type { ChatMsg } from "./chatMessages";
import type { CaseData, DiagnosisTurn, Verification } from "./terminalDiagnosis";
import { applyToolEvent, emptyAgentSessionState } from "./agentSession";

const turn: DiagnosisTurn = {
  topicId: "chat", rootRequestId: "a", requestId: "b", sessionId: "s", phase: "investigate",
};
const msg: ChatMsg = { id: "1", type: "tool", role: "assistant", content: "", toolName: "Terminal",
  toolRequestId: "b", toolCallId: "t", toolStatus: "done" };

describe("diagnosis progress", () => {
  it("keeps repeated tool IDs separate across follow ups and counts only real commands", () => {
    const steps = diagnosisSteps([
      { ...msg, toolRequestId: "a" }, msg, { ...msg, toolCallId: "ctx", toolName: "terminal_context" },
      { ...msg, toolStatus: "denied" },
    ], turn);
    expect(steps.map(s => s.status)).toEqual(["已拒绝", "已读取"]);
    expect(steps.filter(s => s.commandId)).toHaveLength(0);
  });

  it("retains a shell failure despite a successful tool response", () => {
    const event = { requestId: "b", toolCallId: "t", toolName: "Terminal" };
    const state = applyToolEvent(emptyAgentSessionState(), { ...event, status: "running", terminalFact: {
      commandId: "c", status: "exited", source: "agent", startedAt: 0, commandSource: "agent", sawStart: true, trustedEnd: true, exitCode: 7,
    } });
    const done = applyToolEvent(state, { ...event, status: "done" });
    expect(diagnosisSteps(done.messages, turn)[0]).toMatchObject({ commandId: "c", status: "退出 7", failed: true });
  });

  it("does not infer success or elapsed time from an unconfirmed exit", () => {
    const steps = diagnosisSteps([{ ...msg, terminalFact: {
      commandId: "c", status: "exited", source: "agent", startedAt: 0, durationMs: 500, commandSource: "agent", exitCode: 0,
    } }], turn);
    expect(steps[0]).toMatchObject({ status: "结果未知", failed: true, commandId: undefined });
  });

  it("separates passing checks from a user-confirmed recovery", () => {
    const data: Verification = { id: "v", results: [{ state: "passed", reason: "" }], checks: [],
      revision: 1, confirmed: false, candidates: [] };
    expect(verificationLabel(data)).toBe("所选检查已通过");
    expect(verificationLabel({ ...data, confirmed: true })).toBe("用户确认已恢复");
    expect(verificationLabel({ ...data, confirmed: true, outdated: true })).toBe("验证已过期");
    data.results.push({ state: "inconclusive", reason: "" });
    expect(verificationLabel(data)).toBe("验证未完成");
  });
});

it("chooses one action pair from current facts, never from assistant prose", () => {
  const data = { plan:{steps:[]}, attempts:[], verifications:[] } as unknown as CaseData;
  const actions = () => diagnosisActions(data,true,false,false);
  expect(diagnosisActions(undefined,true,false,false)).toEqual([]);
  expect(diagnosisActions(null,true,false,false)).toEqual(["followUp"]);
  expect(actions()).toEqual(["followUp","verify"]);
  data.plan.steps.push({state:"pending"} as CaseData["plan"]["steps"][number]);
  expect(actions()).toEqual(["plan","verify"]);
  data.plan.steps[0].state = "exited";
  expect(actions()).toEqual(["verify","followUp"]);
  const check = {results:[{state:"failed"}]} as Verification;
  data.verifications.push(check);
  expect(actions()).toEqual(["followUp","retry"]);
  check.results[0].state = "passed";
  expect(actions()).toEqual(["confirm","results"]);
  data.plan.steps.push({state:"pending"} as CaseData["plan"]["steps"][number]);
  expect(actions()).toEqual(["confirm","results"]);
  check.confirmed = true;
  expect(actions()).toEqual(["report","results"]);
  check.outdated = true;
  expect(actions()).toEqual(["retry","followUp"]);
  data.plan.steps[0].state = "interrupted";
  expect(actions()).toEqual(["plan","verify"]);
  data.plan.continuous = true;
  expect(actions()).toEqual(["pause","stop"]);
  expect(diagnosisActions(data,true,true,true)).toEqual([]);
  expect(diagnosisActions(data,false,true,false)).toEqual(["history"]);
});
