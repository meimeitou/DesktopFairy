import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyAgentSessionState, applyDone } from "../../shared/agentSession";
import { changeResourceScope, resourceForRequest, resourceSelection } from "../../shared/agentResourceScope";
import type { ResourceTarget } from "../../shared/resources";
import type { AgentConfig } from "../../shared/agent";
import type { ChatAttachment } from "../../shared/chatAttachments";
import type { ChatMsg } from "../../shared/chatMessages";
import type { AgentStreamOpenPayload, AgentStreamOpenResult } from "./IpcChatTransport";
import { submitAgentRequest, type AgentRequestOptions } from "./submitAgentRequest";

const invoke = vi.hoisted(() => {
  const invoke = vi.fn<(channel: string, payload: AgentStreamOpenPayload) => Promise<AgentStreamOpenResult>>();
  vi.stubGlobal("window", { electronAPI: { invoke } });
  return invoke;
});

const attachment: ChatAttachment = { id: "a", name: "note.txt", path: "/note.txt", ext: ".txt", size: 4, kind: "text" };
const old: ChatMsg = { id: "old", role: "user", timestamp: 1, content: "old text" };
const clear: ChatMsg = { id: "epoch", type: "clear", role: "user", timestamp: 2, content: "" };
const draft = () => ({ ...emptyAgentSessionState(), input: "submitted text", messages: [old, clear], attachments: [attachment] });
type State = ReturnType<typeof draft>;

function fixture(topicId = "local") {
  let state: State | undefined = draft();
  const submitted = state;
  const release = vi.fn();
  const register = vi.fn(() => release);
  const options: AgentRequestOptions<State> = {
    request: {
      topicId,
      apiConfig: { apiHost: "http://example.test", modelName: "model" },
      agentConfig: { id: "assistant" } as AgentConfig,
    },
    input: { kind: "message", text: submitted.input, rawText: submitted.input, attachments: submitted.attachments, resend: false },
    submitted,
    read: () => state,
    patch: (patch) => { if (state) state = patch(state); },
  };
  return {
    options,
    register,
    release,
    state: () => state!,
    edit: (patch: Partial<State>) => { state = { ...state!, ...patch }; },
    remove: () => { state = undefined; },
    submit: () => submitAgentRequest(options, register),
  };
}

beforeEach(() => { invoke.mockReset(); });

describe("submitAgentRequest through the Electron transport", () => {
  const pin: ResourceTarget = { kind: "project", id: "p", name: "A", hostId: "local", path: "/a" };
  const target: ResourceTarget = { kind: "terminal", id: "t", name: "B", hostId: "local", sessionId: "pty_1" };

  function temporaryRequest() {
    const run = fixture();
    run.edit(changeResourceScope(undefined, { kind: "pick", target }, "local"));
    run.options.submitted = run.state();
    const { resourceTarget, terminalSessionId } = resourceForRequest(run.state(), { kind: "message", pin });
    Object.assign(run.options.request, { resourceTarget, terminalSessionId });
    return run;
  }

  it("keeps @ on rejection and on the accepted turn, then restores the pin for the next message", async () => {
    const run = temporaryRequest();
    invoke.mockResolvedValueOnce({ mode: "blocked", requestId: "other" });
    expect((await run.submit()).status).toBe("rejected");
    expect(resourceSelection(run.state(), pin)).toMatchObject({ target, once: true });
    expect(run.state().messages).toEqual([old, clear]);

    invoke.mockImplementation(async (_, { requestId }) => ({ mode: "started", requestId }));
    expect((await run.submit()).status).toBe("accepted");
    const payload = invoke.mock.calls[1][1];
    const snapshot = { ...target, once: true };
    expect(payload).toMatchObject({ terminalSessionId: "pty_1", resourceTarget: snapshot, userMessage: { resourceTarget: snapshot } });
    expect(resourceSelection(run.state(), pin)).toMatchObject({ target: snapshot, once: true });
    run.edit(applyDone(run.state(), { requestId: payload.requestId }).state);
    expect(resourceSelection(run.state(), pin)).toMatchObject({ target: pin, once: false });
    expect(resourceForRequest(run.state(), { kind: "continue" }).resourceTarget).toEqual(snapshot);
    expect(resourceForRequest(run.state(), { kind: "message", pin }).resourceTarget).toEqual(pin);
  });

  it("preserves a fresh selection of the same object during an in-flight request", async () => {
    const run = temporaryRequest();
    invoke.mockImplementation(async (_, { requestId }) => {
      run.edit(changeResourceScope(run.state().resourceDraft, { kind: "pick", target }, "local"));
      return { mode: "started", requestId };
    });
    expect((await run.submit()).status).toBe("accepted");
    expect(resourceSelection(run.state(), pin).selected).toMatchObject(target);
    expect(run.state().attachments).toEqual([]);
  });

  it("consumes @ on a quick action even if the stream finishes first, preserving the typed draft", async () => {
    const run = temporaryRequest();
    run.options.input = { kind: "message", text: "pwd", rawText: "pwd", resend: true };
    invoke.mockImplementation(async (_, { requestId }) => {
      run.edit(applyDone(run.state(), { requestId }).state);
      return { mode: "started", requestId };
    });
    expect((await run.submit()).status).toBe("accepted");
    expect(resourceSelection(run.state(), pin).target).toEqual(pin);
    expect(run.state()).toMatchObject({ input: "submitted text", attachments: [attachment] });
  });

  it("resends a historical turn without consuming the current @ draft", async () => {
    const run = temporaryRequest();
    run.edit({ messages: [{ ...old, resourceTarget: pin }] });
    run.options.submitted = run.state();
    const { resourceTarget, terminalSessionId } = resourceForRequest(run.state(), { kind: "message", rewindMessageId: old.id });
    Object.assign(run.options.request, { resourceTarget, terminalSessionId });
    run.options.input = { kind: "message", text: "again", rawText: "again", resend: true, rewindMessageId: old.id };
    invoke.mockImplementation(async (_, { requestId }) => ({ mode: "started", requestId }));
    expect((await run.submit()).status).toBe("accepted");
    expect(invoke.mock.calls[0][1].userMessage?.resourceTarget).toEqual(pin);
    expect(resourceSelection(run.state(), pin)).toMatchObject({ selected: target, target: pin, once: false });
  });

  it.each([false, true])("keeps a single reference separate from editable text on resend=%s", async (resend) => {
    const run = fixture("host-topic");
    const reference = { title: "主机", text: "原始记录", warnings: [],
      source: { kind: "message", surface: "desktop", topicId: "private-topic", agentId: "private-agent", messageId: "private-id" } } as const;
    run.options.input = { kind: "message", text: "继续分析", rawText: "继续分析", resend,
      rewindMessageId: resend ? "old" : undefined, reference: { ...reference, warnings: [] } };
    invoke.mockImplementation(async (_channel, payload) => ({ mode: "started", requestId: payload.requestId }));
    expect((await run.submit()).status).toBe("accepted");
    const payload = invoke.mock.calls[0][1];
    expect(payload.userMessage).toMatchObject({ content: "继续分析", reference });
    expect(JSON.stringify(payload.messages).match(/原始记录/g)).toHaveLength(1);
    expect(JSON.stringify(payload.messages)).not.toContain("private-");
    expect(run.state().messages.at(-2)?.referenceTurn?.requestId).toBe(payload.requestId);
  });

  it.each(["local", "terminal:tab", "host-topic"])("registers before opening from %s and uses the exact optimistic user message", async (topicId) => {
    const run = fixture(topicId);
    if (topicId.startsWith("terminal:")) {
      run.options.key = "tab";
      run.options.request.terminalSessionId = "ssh-session";
    }
    invoke.mockImplementation(async (channel, payload) => {
      expect(channel).toBe("ai:stream_open");
      expect(run.register).toHaveBeenCalledWith(run.options.key ?? topicId, payload.requestId, false);
      expect(run.state().requestId).toBe(payload.requestId);
      expect(payload.terminalSessionId).toBe(run.options.request.terminalSessionId);
      expect(payload).toMatchObject({
        topicId, contextEpoch: "epoch",
        messages: [{ role: "user", content: "submitted text" }],
        userMessage: run.state().messages.at(-2),
      });
      return { mode: "started", requestId: payload.requestId };
    });
    expect(await run.submit()).toEqual({ status: "accepted" });
    expect(run.state()).toMatchObject({ input: "", attachments: [], streaming: true });
    expect(run.release).not.toHaveBeenCalled();
  });

  it.each(["started", "blocked", "invalid_hosts", "invalid_skills", "throw"])("keeps newer draft edits after %s", async (mode) => {
    const run = fixture();
    const newAttachments = [{ ...attachment, id: "b" }];
    const hostErrors = mode === "invalid_hosts" ? { target: "主机不可用" } : undefined;
    const skillErrors = mode === "invalid_skills" ? { review: "技能不可用" } : undefined;
    invoke.mockImplementation(async (_channel, { requestId }) => {
      run.edit({ input: "new draft", selectedSkillIds: ["review"], attachments: newAttachments });
      if (mode === "throw") throw new Error("connection lost");
      return { mode, requestId, hostErrors, skillErrors };
    });
    expect((await run.submit()).status).toBe(mode === "started" ? "accepted" : "rejected");
    expect(run.state()).toMatchObject({ input: "new draft", selectedSkillIds: ["review"], attachments: newAttachments });
    if (mode !== "started") {
      expect(run.state()).toMatchObject({ messages: [old, clear], hostErrors, skillErrors, streaming: false, requestId: null });
      expect(run.release).toHaveBeenCalledOnce();
    }
  });

  it("preserves host error history and the submitted attachment on a rejected open", async () => {
    const run = fixture("host-topic");
    run.options.failure = "record";
    invoke.mockResolvedValue({ mode: "blocked", requestId: "other" });

    expect(await run.submit()).toMatchObject({ status: "rejected", recorded: true });
    expect(run.state().messages.at(-1)).toMatchObject({ error: true, role: "assistant" });
    expect(run.state()).toMatchObject({ input: "submitted text", attachments: [attachment], streaming: false, requestId: null });
  });

  it("keeps the composer draft on a resend and rewinds the Pi history", async () => {
    const run = fixture();
    run.options.input = { kind: "message", text: "replacement", rawText: "replacement", resend: true, rewindMessageId: "old" };
    invoke.mockResolvedValue({ mode: "started", requestId: "unused" });
    await run.submit();

    expect(invoke).toHaveBeenCalledWith("ai:stream_open", expect.objectContaining({
      contextEpoch: undefined, rewindMessageId: "old", messages: [{ role: "user", content: "replacement" }],
    }));
    expect(run.state().messages).toHaveLength(2);
    expect(run.state()).toMatchObject({ input: "submitted text", attachments: [attachment] });
  });

  it.each(["compact", "continue", "pending"] as const)("submits %s without adding a user message or clearing the draft", async (kind) => {
    const run = fixture();
    run.options.input = { kind };
    invoke.mockResolvedValue({ mode: "started", requestId: "unused" });
    await run.submit();

    expect(invoke).toHaveBeenCalledWith("ai:stream_open", expect.objectContaining({
      compact: kind === "compact", continue: kind === "continue" || undefined,
      contextEpoch: "epoch", messages: [], userMessage: undefined,
    }));
    expect(run.register).toHaveBeenCalledWith("local", run.state().requestId, kind === "compact");
    expect(run.state().messages).toHaveLength(3);
    expect(run.state()).toMatchObject({ input: "submitted text", attachments: [attachment] });
  });

  it("applies a successful acknowledgement after the stream has already finished", async () => {
    const run = fixture();
    invoke.mockImplementation(async (_channel, { requestId }) => {
      run.edit(applyDone(run.state(), { requestId }).state);
      return { mode: "started", requestId };
    });
    expect((await run.submit()).status).toBe("accepted");
    expect(run.state()).toMatchObject({ streaming: false, requestId: null, input: "", attachments: [] });
  });

  it.each(["removed", "replaced"])("ignores a rejected acknowledgement after the session was %s", async (change) => {
    const run = fixture();
    invoke.mockImplementation(async () => {
      if (change === "removed") run.remove();
      else run.edit({ requestId: "new", messages: [old] });
      return { mode: "blocked", requestId: "other" };
    });
    expect((await run.submit()).status).toBe("stale");
    expect(run.release).toHaveBeenCalledOnce();
    if (change === "replaced") expect(run.state()).toMatchObject({ requestId: "new", messages: [old] });
  });
});

it("preserves input and attachments during targeted diagnosis without submitting the draft", async () => {
  const test = fixture("bound");
  test.options.request.terminalSessionId = "ssh_1";
  test.options.request.diagnosis = { evidenceId: "one" };
  test.options.input = { kind: "message", text: "排查当前屏幕", rawText: "排查当前屏幕", resend: false };
  invoke.mockResolvedValueOnce({ mode: "started", requestId: "id" });
  expect((await test.submit()).status).toBe("accepted");
  expect(test.state().input).toBe("submitted text");
  expect(test.state().attachments).toEqual([attachment]);
  expect(test.state().messages.at(-2)?.diagnosisTarget?.sessionId).toBe("ssh_1");
  expect(test.state().messages.at(-2)?.attachments).toBeUndefined();
});

it("keeps one verification id across a blocked start and rejects a double submit", async () => {
  const run = fixture("terminal:tab");
  Object.assign(run.options.request, {terminalSessionId:"ssh", verificationId:"v",
    diagnosisFollowUp:{requestId:"root",sessionId:"ssh"}});
  invoke.mockResolvedValueOnce({mode:"blocked",requestId:"other"});
  expect((await run.submit()).status).toBe("rejected");
  expect(run.state().messages).toEqual([old,clear]);
  invoke.mockImplementation(async (_,payload) => ({mode:"started",requestId:payload.requestId}));
  const [first,second] = await Promise.all([run.submit(),run.submit()]);
  expect([first.status,second.status]).toEqual(["accepted","stale"]);
  expect(invoke.mock.calls.map(([,payload])=>payload.verificationId)).toEqual(["v","v"]);
  expect(run.state().messages.at(-2)?.diagnosisTurn).toMatchObject({phase:"verify",rootRequestId:"root",verificationId:"v"});
});
