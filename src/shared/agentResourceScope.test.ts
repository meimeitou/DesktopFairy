import { describe, expect, it } from "vitest";
import { emptyAgentSessionState } from "./agentSession";
import { changeResourceScope, expiredTerminalTarget, resourceForRequest, resourceSelection } from "./agentResourceScope";
import type { ChatMsg } from "./chatMessages";
import type { ResourceTarget } from "./resources";

const project: ResourceTarget = { kind: "project", id: "p", name: "A", hostId: "local", path: "/a" };
const terminal: ResourceTarget = { kind: "terminal", id: "t", name: "B", hostId: "local", sessionId: "pty_1" };
const host: ResourceTarget = { kind: "host", id: "local", name: "本机", hostId: "local" };
const old: ChatMsg = { id: "old", role: "user", content: "pwd", timestamp: 1 };

describe("agent resource scope", () => {
  it("preserves the underlying pin when confirming a temporary override, but can demote a pin itself", () => {
    const picked = changeResourceScope(undefined, { kind: "pick", target: terminal }, "topic");
    expect(picked.pin).toBeUndefined();
    const once = changeResourceScope(picked.resourceDraft, { kind: "once", target: picked.resourceDraft! }, "topic");
    expect(once.pin).toBeUndefined();
    expect(resourceSelection({ ...emptyAgentSessionState(), ...once }, project)).toMatchObject({ target: terminal, once: true });

    const demoted = changeResourceScope(undefined, { kind: "once", target: project }, "topic");
    expect(demoted.pin).toBeNull();
    expect(demoted.resourceDraft).toEqual({ ...project, once: true });
    expect(project.once).toBeUndefined();
  });

  it("defers a pin until creation and never saves the once marker to a pin", () => {
    const picked = changeResourceScope(undefined, { kind: "pick", target: host }, null);
    const created = changeResourceScope(picked.resourceDraft, { kind: "created" }, "topic");
    expect(created).toEqual(picked);
    const pin = { kind: "pin", target: picked.resourceDraft! } as const;
    const pending = changeResourceScope(picked.resourceDraft, pin, null);
    expect(pending.pin).toBeUndefined();
    expect(resourceSelection({ ...emptyAgentSessionState(), ...pending })).toMatchObject({ target: host, once: false });
    expect(changeResourceScope(pending.resourceDraft, { kind: "created" }, "topic"))
      .toEqual({ pin: host, resourceDraft: undefined });
    expect(changeResourceScope(picked.resourceDraft, pin, "topic")).toEqual({ pin: host, resourceDraft: undefined });
    expect(changeResourceScope(picked.resourceDraft, { kind: "clear" }, "topic"))
      .toEqual({ pin: null, resourceDraft: undefined });
  });

  it("keeps history independent of both the pin and the current draft, including unscoped turns", () => {
    const snapshot = { ...terminal, once: true as const };
    const state = {
      ...emptyAgentSessionState(),
      ...changeResourceScope(undefined, { kind: "pick", target: host }, "topic"),
      messages: [old, { ...old, id: "scoped", resourceTarget: snapshot }],
    };
    expect(resourceForRequest(state, { kind: "message", pin: project }).resourceTarget).toMatchObject(host);
    expect(resourceForRequest(state, { kind: "message", pin: project, rewindMessageId: "old" }).resourceTarget).toBeUndefined();
    expect(resourceForRequest(state, { kind: "message", pin: project, rewindMessageId: "scoped" }))
      .toMatchObject({ resourceTarget: snapshot, terminalSessionId: "pty_1" });
    expect(resourceForRequest(state, { kind: "continue" })).toMatchObject({ resourceTarget: snapshot, terminalSessionId: "pty_1" });
    expect(resourceForRequest(state, { kind: "compact" }, "bound"))
      .toMatchObject({ resourceTarget: undefined, terminalSessionId: "bound" });
    state.messages.push({ ...old, id: "clear", type: "clear" });
    expect(resourceForRequest(state, { kind: "continue" }).resourceTarget).toBeUndefined();
  });
});

it("expires only terminal selections whose original shell is gone", () => {
  expect(expiredTerminalTarget(terminal, id => id === terminal.id ? terminal.sessionId : undefined)).toBe(false);
  expect(expiredTerminalTarget(terminal, () => undefined)).toBe(true);
  expect(expiredTerminalTarget({ ...terminal, once: true }, () => "replacement")).toBe(true);
  expect(expiredTerminalTarget({ ...terminal, sessionId: undefined }, () => undefined)).toBe(true);
  expect(expiredTerminalTarget(project, () => undefined)).toBe(false);
  expect(expiredTerminalTarget(host, () => undefined)).toBe(false);
});
