import {
  buildAgentApiMessages,
  buildAgentHistoryMessages,
  classifyStreamError,
  filterForAgentHistory,
} from "../../shared/chatMessages";
import {
  acceptSendDraft,
  applySendFail,
  beginContinue,
  beginSend,
  genSessionId,
  type AgentSessionState,
} from "../../shared/agentSession";
import { acceptResourceDraft } from "../../shared/agentResourceScope";
import type { ChatAttachment } from "../../shared/chatAttachments";
import {
  agentStreamRejection,
  openAgentStream,
  type AgentStreamOpenPayload,
} from "./IpcChatTransport";

import { withReference, referenceSnapshot, type ReferenceContent } from "../../shared/referenceContent";

type ComposerState = AgentSessionState & { attachments?: ChatAttachment[] };
type RequestInput =
  | {
    kind: "message";
    reference?: ReferenceContent;
    text: string;
    rawText: string;
    attachments?: ChatAttachment[];
    files?: Parameters<typeof buildAgentApiMessages>[2];
    rewindMessageId?: string;
    resend: boolean;
  }
  | { kind: "compact" | "continue" | "pending" };

export type AgentRequestOptions<State extends ComposerState> = {
  key?: string;
  request: Omit<AgentStreamOpenPayload, "requestId" | "messages" | "userMessage" | "contextEpoch" | "rewindMessageId" | "compact" | "continue">;
  input: RequestInput;
  submitted: State;
  read: () => State | undefined;
  patch: (update: (current: State) => State) => void;
  onStart?: () => void;
  failure?: "record" | "record-transport-error";
};

export async function submitAgentRequest<State extends ComposerState>(
  options: AgentRequestOptions<State>,
  register: (key: string, requestId: string, compact: boolean) => () => void,
) {
  const { input, submitted, request, read, patch } = options;
  const previous = read();
  if (!previous || previous.streaming) return { status: "stale" } as const;

  const requestId = genSessionId();
  const rewindMessageId = input.kind === "message" ? input.rewindMessageId : undefined;
  const rewindIndex = rewindMessageId ? previous.messages.findIndex((message) => message.id === rewindMessageId) : -1;
  if (rewindMessageId && rewindIndex < 0) return { status: "stale" } as const;
  const transcript = rewindIndex < 0 ? previous.messages : previous.messages.slice(0, rewindIndex);
  const history = filterForAgentHistory(transcript);
  const compact = input.kind === "compact";
  const messages = input.kind === "message"
    ? buildAgentApiMessages(history, withReference(input.text, input.reference), input.files ?? { textFiles: [], images: [] })
    : buildAgentHistoryMessages(history);
  const base = { ...previous, messages: transcript };
  const message = input.kind === "message" ? input : undefined;
  const next = input.kind === "continue"
    ? beginContinue(base, requestId)
    : beginSend(base, {
      requestId,
      userText: message?.text ?? "",
      rawText: message?.rawText,
      terminalSessionId: request.terminalSessionId,
      resourceTarget: request.resourceTarget,
      reference: message?.reference && referenceSnapshot(message.reference),
      selectedSkillIds: request.selectedSkillIds,
      selectedHosts: request.selectedHosts,
      attachments: message?.attachments?.length ? [...message.attachments] : undefined,
      isCompact: compact,
      keepInput: true,
    });
  const userMessage = message && next.messages.length === transcript.length + 2 ? next.messages.at(-2) : undefined;
  if (userMessage && request.terminalSessionId && (request.diagnosis || request.diagnosisFollowUp)) {
    userMessage.diagnosisTarget = request.diagnosisFollowUp ?? { requestId, sessionId: request.terminalSessionId };
    userMessage.diagnosisTurn = {
      rootRequestId: userMessage.diagnosisTarget.requestId, requestId, topicId: request.topicId,
      sessionId: request.terminalSessionId, refs: request.diagnosis?.refs, verificationId: request.verificationId,
      phase: request.diagnosis ? "analyze" : request.verificationId ? "verify" : "investigate",
    };
  }
  const release = register(options.key ?? request.topicId, requestId, compact);
  patch(() => ({ ...previous, ...next }));
  options.onStart?.();

  const outcome = await openAgentStream({
    ...request,
    requestId,
    contextEpoch: transcript.findLast((message) => message.type === "clear")?.id,
    rewindMessageId,
    compact,
    continue: input.kind === "continue" || undefined,
    messages,
    userMessage,
  }).then(
    (result) => ({ result }),
    (cause: unknown) => ({ error: `请求失败：${cause instanceof Error ? cause.message : String(cause)}` }),
  );
  const transportError = "error" in outcome;
  const validation = "result" in outcome ? outcome.result : undefined;
  const error = transportError ? outcome.error : agentStreamRejection(outcome.result);

  const live = read();
  if (error !== null) {
    release();
    if (live?.requestId !== requestId) return { status: "stale" } as const;
    const record = options.failure === "record" || (transportError && options.failure === "record-transport-error");
    const failed = record
      ? applySendFail(live, requestId, error, classifyStreamError(error) ?? undefined)
      : { messages: previous.messages, streaming: previous.streaming, requestId: previous.requestId };
    patch(() => ({ ...live, ...failed, skillErrors: validation?.skillErrors, hostErrors: validation?.hostErrors }));
    return { status: "rejected", error, recorded: record } as const;
  }

  // A short request may already have emitted done before IPC resolves.
  if (!live || (live.requestId !== null && live.requestId !== requestId)) return { status: "stale" } as const;
  if (input.kind === "message" && !request.diagnosis && !request.diagnosisFollowUp) {
    const accepted = acceptSendDraft(live, input.resend || live.attachments !== submitted.attachments, submitted);
    const nextDraft = accepted !== live && live.attachments ? { ...accepted, attachments: [] } : accepted;
    const nextState = acceptResourceDraft(nextDraft, request.resourceTarget, rewindMessageId);
    if (nextState !== live) patch(() => nextState);
  }
  return { status: "accepted" } as const;
}
