import { createDraftChannel } from "./draftChannel";
import { getTerminalSessionId } from "./terminalSessionRegistry";
import { getWorkspaceTabs } from "./workspaceTabs";

export type ToolRef = { topicId: string; requestId: string; toolCallId: string };
export type CommandBoundary = { at: number } & (
  | { kind: "prompt" }
  | { kind: "start" | "end"; row: CommandSummary }
);
export type TerminalOutput = { attemptId?: string; sessionId: string; data: string; boundaries?: CommandBoundary[] };

export type CommandSummary = {
  tool?: ToolRef;
  commandId: string;
  label?: string;
  source: "user" | "agent" | "unknown";
  commandSource: string;
  truncated?: boolean;
  commandCompleteness?: "complete" | "first" | "missing" | "truncated";
  sawStart?: boolean;
  trustedEnd?: boolean;
  sequence?: number;
  status: "running" | "exited" | "unknown" | "cancelled" | "timed-out" | "disconnected";
  startedAt: number;
  durationMs?: number;
  exitCode: number | null;
};

export type DevService = { commandId: string } & (
  | { kind: "conflict" | "listener"; port: number; check: string; alternative: string; process?: string; pid?: string }
  | { kind: "starting" }
  | { kind: "running"; port: number; status?: number }
);

export type DraftWriteResult = { epoch: number; changed: boolean };

export type CommandState = {
  sessionId: string;
  tabId: string;
  revision: number;
  directoryRevision?: number;
  epoch?: number;
  incident?: { id?: string; anchorId?: string; category?: string; count?: number; commandIds?: string[]; muted: boolean };
  integrated: boolean;
  inChild?: boolean;
  sshProbeTimedOut?: boolean;
  startupIssue?: "initializing" | "plain" | "timeout" | "missing";
  activity?: "unknown" | "nested" | "recognizing" | "ready" | "running" | "editing" | "interactive" | "password" | "recovering" | "closed";
  detectedShell?: "bash" | "zsh";
  current?: CommandSummary;
  latest?: CommandSummary;
  recent?: CommandSummary[];
};

export type DiagnosisInput = {
  fileReference?: boolean;
  topicId: string;
  tabId: string;
  sessionId: string;
  label: string;
  diagnosis?: { evidenceId: string; lines?: number[]; refs?: EvidenceRef[] };
  planAttempt?: PlanAttempt;
  verificationId?: string;
  question?: string;
  diagnosisFollowUp?: { requestId: string; sessionId: string };
};

export function assertDiagnosisTarget({ topicId, tabId, sessionId }: DiagnosisInput) {
  const current = getWorkspaceTabs().activeTabId;
  if (getTerminalSessionId(tabId) !== sessionId ||
    (current !== `chat:${topicId}` && current !== `terminal:${tabId}`)) throw new Error("终端或对话已切换，请重新选择");
}

export const terminalFollowUps = createDraftChannel<DiagnosisInput & { skillId?: string }>(assertDiagnosisTarget);

const diagnosisDrafts = createDraftChannel(assertDiagnosisTarget);
export const listenForDiagnosis = diagnosisDrafts.listen;
export const stageDiagnosis = diagnosisDrafts.stage;

export type CommandRef = { tabId: string; sessionId: string; commandId: string };
export type EvidenceRef = { partId: string; commandId?: string; label: string };
export type DiagnosisPreviewData = {
  label: string; evidenceId: string; refs: EvidenceRef[];
  parts?: (EvidenceRef & { lines: string[] })[];
};
export type Check = {
  description: string;
  command?: string;
  kind: "exit" | "outputEquals" | "manual" | "contains" | "notContains" | "number";
  op?: "lt" | "lte" | "eq" | "gte" | "gt";
  code?: number;
  text?: string;
};
export type CheckResult = {
  state: "pending" | "inconclusive" | "passed" | "failed";
  commandId?: string;
  reason: string;
  timestamp?: number;
};
export type Verification = {
  id: string; revision: number; checks: Check[]; results: CheckResult[]; confirmed: boolean; outdated?: boolean;
  candidates: (CheckResult & { index: number; startedAt: number; exitCode: number | null })[];
};
export type DiagnosisTurn = {
  rootRequestId: string; requestId: string; topicId: string; sessionId: string;
  phase: "analyze" | "investigate" | "verify"; refs?: EvidenceRef[];
  verification?: Verification;
  history?: Verification[];
  verificationId?: string;
  outcome?: "aborted" | "limited" | "error" | "done";
};
export type SuggestionContext = {
  evidence?: { text: string; exitCode: number | null; warnings: string[] }[];
  directory?: string;
  commands?: { text: string; completeness: string }[];
  selection?: string;
};
export type AssistMode = "ask" | "cmd" | "explain" | "fix" | "analyze" | "summary" | "complete";
export type Suggestion = { kind: "answer"; text: string } | { kind: "clarify"; question: string } | {
  kind: "command"; suggestionId: string; command: string; summary?: string; explanation: string; cautions: string[]; epoch: number;
};

export type Target = Pick<DiagnosisInput, "topicId" | "tabId" | "sessionId"> & { rootRequestId: string };
export type PlanAttempt = { planId: string; stepId: string; attemptId: string; revision: number };
export type Step = {
  id: string; title: string; purpose: string; command: string; batch: boolean; selected: boolean;
  kind: "check" | "change"; state: string; commandId?: string; exitCode?: number;
};
export type Plan = { batchIds: string[]; id: string; steps: Step[]; busy: boolean; continuous: boolean; revision: number; attempt?: PlanAttempt };
export type CaseData = { terminalEnabled?: boolean; revision: number; attempts: {commandId: string; label: string; exitCode: number | null}[]; verifications: Verification[]; plan: Plan };
export type Generation = { previewId?: string; data?: {
  question: string; notes: string; shell: string; evidence: Record<string,string>;
  attempts: CaseData["attempts"]; verification?: Verification; remaining?: Step[];
}; question?: string; analysis?: string; advice?: string; steps?: Step[]; checks?: Check[] };
export type Report = {
  reportId: string; content: string; path: string; warning?: string; sanitized?: string;
  bases: { id: string; name: string }[]; hits: { baseId: string; path: string; text: string; title: string }[];
};

// Session-specific text only. Never cache executable plan, evidence or report handles.
type DraftText = { followUp?: string; plan?: string; checks?: string; report?: string };
const scratch = new Map<string, Map<string, DraftText>>();
function draftKey({topicId,sessionId,rootRequestId}: Target) {
  return JSON.stringify([topicId,sessionId,rootRequestId]);
}
export function diagnosisText(target: Target): Readonly<DraftText> {
  return scratch.get(target.tabId)?.get(draftKey(target)) ?? {};
}
export function rememberText(target: Target, patch: DraftText) {
  if (!target.sessionId.startsWith("ssh_")) return;
  const entries = scratch.get(target.tabId) ?? new Map<string,DraftText>();
  const key = draftKey(target);
  const text = {...entries.get(key),...patch};
  if (Object.values(text).some(Boolean)) entries.set(key,text);
  else entries.delete(key);
  if (entries.size) scratch.set(target.tabId,entries);
  else scratch.delete(target.tabId);
}
export function hasReportDraft(tabId: string) {
  return Array.from(scratch.get(tabId)?.values() ?? []).some(d => d.report);
}
export function discardDiagnosisText(tabId: string) { scratch.delete(tabId); }
