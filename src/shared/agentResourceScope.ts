import type { AgentSessionState } from "./agentSession";
import type { ResourceTarget } from "./resources";

/** A terminal selection belongs to one live shell, even when its tab reconnects. */
export function expiredTerminalTarget(target: ResourceTarget | undefined, sessionFor: (id: string) => string | undefined) {
  return target?.kind === "terminal" && (!target.sessionId || sessionFor(target.id) !== target.sessionId);
}

export type ResourceChoice =
  | { kind: "pick" | "once" | "pin"; target: ResourceTarget }
  | { kind: "clear" };

type ScopeUpdate = {
  resourceDraft: ResourceTarget | undefined;
  /** Omitted preserves the existing pin. null explicitly removes it. */
  pin?: ResourceTarget | null;
};

/** Before a topic exists, keep even a pin in the draft until creation succeeds. */
export function changeResourceScope(
  draft: ResourceTarget | undefined,
  choice: ResourceChoice | { kind: "created" },
  topicId: string | null,
): ScopeUpdate {
  switch (choice.kind) {
    case "created":
      return draft && !draft.once ? { resourceDraft: undefined, pin: draft } : { resourceDraft: draft };
    case "clear":
      return { resourceDraft: undefined, pin: null };
    case "pin": {
      const pin = { ...choice.target };
      delete pin.once;
      return topicId ? { resourceDraft: undefined, pin } : { resourceDraft: pin };
    }
    case "pick":
    case "once":
      // Only demoting the pin itself unpins it. Reconfirming an override keeps the pin.
      return {
        resourceDraft: { ...choice.target, once: true },
        ...(choice.kind === "once" && !draft ? { pin: null } : {}),
      };
  }
}

type ScopeState = Pick<AgentSessionState, "resourceDraft" | "streaming" | "messages">;

function lastTurn(state: ScopeState) {
  return state.messages.findLast(message => message.role === "user" || message.type === "clear");
}

export function resourceSelection(state: ScopeState, pin?: ResourceTarget) {
  const selected = state.resourceDraft ?? pin;
  const target = state.streaming ? lastTurn(state)?.resourceTarget : selected;
  return { selected, target, once: !!target?.once };
}

type ResourceRequest =
  | { kind: "message"; pin?: ResourceTarget; rewindMessageId?: string }
  | { kind: "compact" | "continue" };

/** Resolve before asynchronous preparation. A historical turn with no target stays unscoped. */
export function resourceForRequest(state: ScopeState, request: ResourceRequest, boundSessionId?: string) {
  let source: AgentSessionState["messages"][number] | undefined;
  let resourceTarget: ResourceTarget | undefined;
  if (request.kind === "continue") {
    source = lastTurn(state);
    resourceTarget = source?.resourceTarget;
  } else if (request.kind === "message" && request.rewindMessageId) {
    source = state.messages.find(message => message.id === request.rewindMessageId);
    resourceTarget = source?.resourceTarget;
  } else if (request.kind === "message") {
    resourceTarget = resourceSelection(state, request.pin).selected;
  }
  return { source, resourceTarget, terminalSessionId: resourceTarget?.sessionId ?? boundSessionId };
}

/** Quick actions use the draft. Only a rewind replays a historical message. */
export function acceptResourceDraft<T extends AgentSessionState>(state: T, sent?: ResourceTarget, rewindMessageId?: string): T {
  // Every pick creates a new object, even if the user picked the same resource again.
  if (rewindMessageId || !sent?.once || state.resourceDraft !== sent) return state;
  return { ...state, resourceDraft: undefined };
}
