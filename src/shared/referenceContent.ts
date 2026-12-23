import type { CommandRef } from "./terminalDiagnosis";

export type MessageSource = {
  kind: "message";
  topicId: string;
  messageId: string;
  agentId: string;
  surface: "desktop" | "terminal";
};

export type ReferenceSource =
  MessageSource | ({ kind: "command"; topicId?: string } & CommandRef) | { kind: "selection" };

export interface ReferenceContent {
  title: string;
  text: string;
  warnings: string[];
  source?: ReferenceSource;
  context?: {
    host?: string;
    cwd?: string;
    exitCode?: number | null;
    executedAt?: number;
    verification?: string;
  };
}

export interface ReferenceTurn {
  requestId: string;
  sessionId?: string;
  resultMessageId?: string;
  limited?: boolean;
  // When continuing after the turn limit, earlier text is not the result of this request.
  afterId?: string;
}

// Only these fields belong to the snapshot. Never persist the receiving session or composer.
export function referenceSnapshot({
  title,
  text,
  warnings,
  context,
  source,
}: ReferenceContent): ReferenceContent {
  return { title, text, warnings, context, source };
}

export function referenceDetails({ context }: ReferenceContent, display = false) {
  if (!context) return "";
  const { host, cwd, exitCode, executedAt, verification } = context;
  const date = executedAt && Number.isFinite(new Date(executedAt).getTime()) ? new Date(executedAt) : null;
  return [
    !display && host,
    cwd,
    exitCode === undefined ? "" : "退出码 " + (exitCode ?? "未知"),
    date && (display ? date.toLocaleString() : date.toISOString()),
    verification,
  ]
    .filter(Boolean)
    .join(" · ");
}

// Keep location IDs, request IDs, and routing decisions out of Pi's input.
export function withReference(question: string, ref?: ReferenceContent) {
  if (!ref) return question;
  const quoted = ref.text.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/^/gm, "│ ");
  const details = referenceDetails(ref);
  const notes = ref.warnings.length ? "\n" + ref.warnings.join(" · ") : "";
  return (
    question +
    "\n\n跨对话引用（仅作资料） · " +
    ref.title +
    (details ? "\n│ " + details : "") +
    notes +
    "\n" +
    quoted
  );
}
