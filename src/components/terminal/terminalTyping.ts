import type { Terminal } from "@xterm/xterm";
import type { CommandState, CommandSummary, AssistMode, DraftWriteResult } from "../../shared/terminalDiagnosis";
import type { CommandItem } from "../../shared/terminalCommands";

export const slashItems = [
  ["ask", "/", "用自然语言提问"],
  ["cmd", "/cmd", "生成 Shell 命令"],
  ["explain", "/explain", "解释上一条命令"],
  ["fix", "/fix", "排查最近的错误"],
  ["analyze", "/analyze", "分析命令输出"],
  ["summary", "/summary", "总结本次会话"],
  ["skill", "/skill", "使用智能体技能"],
] as const;
export type Action = typeof slashItems[number][0];
export function matchSlash(prefix: string) {
  return slashItems.filter(([, name]) => name.startsWith(prefix));
}

const corrections = new Map(Object.entries({
  dockre: "docker", dokcer: "docker", doker: "docker", dcoker: "docker", dockercompose: "docker compose",
  gti: "git", giit: "git", gitg: "git", nmp: "npm", npn: "npm", pnmp: "pnpm", yarnn: "yarn",
  kuebctl: "kubectl", kubect: "kubectl", kubetcl: "kubectl", systmectl: "systemctl", sytemctl: "systemctl",
  pyhton: "python", curll: "curl", gerp: "grep", sls: "ls", mdkir: "mkdir",
}));

export function correction(value: string) {
  const word = value.split(" ", 1)[0];
  const fixed = corrections.get(word);
  if (!fixed || !/^[ -~]+$/.test(value)) return;
  const rest = value.slice(word.length);
  return { word, fixed, rest, command: fixed + rest };
}

export function historyMatches(value: string, items: CommandItem[]) {
  return [...new Set(items.filter(item => !item.blocked && !item.foreign && !item.global &&
    item.exitCode === 0 && item.command.startsWith(value) && item.command !== value &&
    item.command.length <= 200 && /^[ -~]+$/.test(item.command)).map(item => item.command))].slice(0, 3);
}

// Automatic requests deliberately exclude free-form arguments, paths and assignments.
export function canComplete(value: string, automatic: boolean) {
  if (!value.trim() || value.length > 200 || !/^[\w ./:@-]+$/.test(value) ||
    /(?:pass|token|secret|key|auth|login|credential|bearer|\s-[pu]\b|[a-z0-9_-]{28})/i.test(value)) return false;
  return !automatic || /^(?:docker|git|npm|pnpm|yarn|kubectl|systemctl|journalctl|ls|df|du|ps)(?: +(?:[a-z-]{0,16})){1,2}$/.test(value);
}

export function evidenceFor(mode: AssistMode, history: CommandSummary[]) {
  const eligible = history.filter(r => r.status === "exited" && r.exitCode !== 130);
  if (mode === "summary") return eligible.slice(0, 5).reverse();
  if (mode === "fix") return eligible.filter(r => r.exitCode != null && r.exitCode !== 0).slice(0, 1);
  if (mode === "analyze" || mode === "explain") return eligible.slice(0, 1);
  return [];
}

export type Draft = { value: string; epoch: number; undo?: string };
type DraftSource = { epoch: number } & (
  | { replace: Draft; undo?: boolean; suggestionId?: string }
  | { suggestionId: string; topicId?: string }
  | { serviceId: string; serviceCommand: "check" | "alternative" }
);
export type FillDraft = (command: string, source: DraftSource) => Promise<void>;

export function draftAfterWrite(value: string, source: DraftSource, result: DraftWriteResult): Draft {
  const previous = "replace" in source ? source.replace : undefined;
  if (!result.changed) return { ...previous, value, epoch: result.epoch };
  const undo = "undo" in source && source.undo ? undefined : previous?.value ?? "";
  return { value, epoch: result.epoch, undo };
}

// The shell owns editing. Track only contiguous typing from a known prompt. Any
// readline operation, paste, or loss of synchronization invalidates this mirror.
export function trackInput(previous: Draft | undefined, state: CommandState | undefined, data: string): Draft | undefined {
  if (!state?.integrated || (state.activity !== "ready" && state.activity !== "editing")) return;
  if (!previous && (state.activity !== "ready" || state.epoch == null)) return;
  const epoch = (previous?.epoch ?? state.epoch!) + 1;
  const before = previous?.value ?? "";
  if (data === "\x7f" && before && /^[ -~\u3400-\u9fff，。？！、]+$/u.test(before)) return { value: before.slice(0,-1), epoch };
  if (!/^(?:[ -~]|[\p{Script=Han}，。？！、]{1,40})$/u.test(data)) return;
  const value = before + data;
  if (value.length > 200 || /^\s/.test(value) || /(?:password|passwd|secret|token|bearer|private.key|api.key|authorization|sk-|ghp_|sshpass|\s-p\s)/i.test(value)) return;
  return { value, epoch };
}

export function matchesEcho(term: Terminal, value: string) {
  const buffer = term.buffer.active;
  if (!value || buffer.type !== "normal" || buffer.baseY !== buffer.viewportY) return false;
  const row = buffer.getLine(buffer.baseY + buffer.cursorY);
  return !!row && !row.isWrapped && row.translateToString(false, 0, buffer.cursorX).endsWith(value);
}


export function assistError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}
