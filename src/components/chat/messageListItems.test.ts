import { describe, expect, it } from "vitest";
import {
  assistantAvatarMessageIds,
  resourceRepliesWithoutTools,
  buildMessageListItems,
  messageListStickKey,
  reuseStableMessageListItems,
} from "./messageListItems";
import type { ChatMsg } from "../../shared/chatMessages";

describe("buildMessageListItems", () => {
  it("marks only completed resource replies without tool activity, ignoring automatic memory recall", () => {
    const user: ChatMsg = { id: "u", role: "user", content: "pwd", timestamp: 1,
      resourceTarget: { kind: "host", id: "local", hostId: "local", name: "本机" } };
    const answer: ChatMsg = { id: "a", role: "assistant", content: "answer", timestamp: 2 };
    const memory: ChatMsg = { ...answer, id:"m", type:"tool", toolCallId:"df-memory-recall-1" };
    const tool: ChatMsg = { ...memory, id:"tool", toolName:"bash", toolCallId:"run" };
    expect(resourceRepliesWithoutTools([user, answer], true).size).toBe(0);
    expect(resourceRepliesWithoutTools([user, memory, answer], false)).toEqual(new Set(["a"]));
    expect(resourceRepliesWithoutTools([user, answer, tool, {...answer, id:"end"}], false).size).toBe(0);
    expect(resourceRepliesWithoutTools([user, answer, {...user, id:"plain", resourceTarget:undefined},
      {...answer,id:"next"}], false)).toEqual(new Set(["a"]));
  });
  it("groups a memory reference only with the immediately following reply", () => {
    const recall: ChatMsg = { id: "r", role: "assistant", type: "tool", toolCallId: "df-memory-recall-1", content: "", timestamp: 1 };
    const reply: ChatMsg = { id: "a", role: "assistant", content: "ok", timestamp: 2 };
    const rows = buildMessageListItems([recall, reply]);
    expect(rows).toEqual([{ kind: "message", id: "a", msg: reply, recall }]);
    expect(buildMessageListItems([recall, { ...reply, role: "user" }])).toHaveLength(2);
    expect(reuseStableMessageListItems(buildMessageListItems([reply]), rows)[0]).not.toHaveProperty("recall");
  });

  it("keeps consecutive tool calls independent and ordered", () => {
    const messages: ChatMsg[] = [
      { id: "u1", role: "user", content: "hi", timestamp: 1 },
      {
        id: "t1",
        role: "assistant",
        type: "tool",
        content: "",
        toolName: "Bash",
        timestamp: 2,
      },
      {
        id: "t2",
        role: "assistant",
        type: "tool",
        content: "",
        toolName: "Read",
        timestamp: 3,
      },
      { id: "a1", role: "assistant", content: "done", timestamp: 4 },
    ];
    const items = buildMessageListItems(messages);
    expect(items).toHaveLength(4);
    expect(items[0]).toMatchObject({ kind: "message", id: "u1" });
    expect(items[1]).toMatchObject({ kind: "tool", id: "t1" });
    expect(items[2]).toMatchObject({ kind: "tool", id: "t2" });
    expect(items[3]).toMatchObject({ kind: "message", id: "a1" });
  });

  it("keeps interactive questions independent from adjacent tools", () => {
    const ask: ChatMsg = {
      id: "t0",
      role: "assistant",
      type: "tool",
      content: "",
      toolName: "AskUserQuestion",
      timestamp: 1,
    };
    const bash: ChatMsg = {
      id: "t1",
      role: "assistant",
      type: "tool",
      content: "",
      toolName: "Bash",
      timestamp: 2,
    };
    const items = buildMessageListItems([ask, bash]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: "tool", id: "t0" });
    expect(items[1]).toMatchObject({ kind: "tool", id: "t1" });
  });

  it("builds a stable stick key from last message", () => {
    const messages: ChatMsg[] = [
      { id: "a1", role: "assistant", content: "hello", timestamp: 1 },
    ];
    expect(messageListStickKey(messages)).toBe("a1:5:0:1:a1:5:0:");
    expect(messageListStickKey([])).toBe("empty");
  });

  it("changes stick key when an earlier assistant reply grows", () => {
    const messages: ChatMsg[] = [
      { id: "a1", role: "assistant", content: "hi", timestamp: 1 },
      {
        id: "t1",
        role: "assistant",
        type: "tool",
        content: "",
        toolName: "Bash",
        toolStatus: "done",
        timestamp: 2,
      },
    ];
    const before = messageListStickKey(messages);
    messages[0] = { ...messages[0], content: "hello" };
    expect(messageListStickKey(messages)).not.toBe(before);
  });

  it("includes recent tool statuses in the stick key", () => {
    const messages: ChatMsg[] = [
      {
        id: "t1",
        role: "assistant",
        type: "tool",
        content: "",
        toolName: "Bash",
        toolStatus: "running",
        timestamp: 1,
      },
      { id: "a1", role: "assistant", content: "", timestamp: 2 },
    ];
    expect(messageListStickKey(messages)).toBe("a1:0:0:2:a1:0:0:t1:running;");
    messages[0] = { ...messages[0], toolStatus: "done" };
    expect(messageListStickKey(messages)).toBe("a1:0:0:2:a1:0:0:t1:done;");
  });
});

describe("reuseStableMessageListItems", () => {
  it("reuses tools item when ChatMsg refs are unchanged", () => {
    const t1: ChatMsg = {
      id: "t1",
      role: "assistant",
      type: "tool",
      content: "",
      toolName: "Bash",
      timestamp: 1,
    };
    const t2: ChatMsg = {
      id: "t2",
      role: "assistant",
      type: "tool",
      content: "",
      toolName: "Read",
      timestamp: 2,
    };
    const a1: ChatMsg = {
      id: "a1",
      role: "assistant",
      content: "hi",
      timestamp: 3,
    };
    const prev = buildMessageListItems([t1, t2, a1]);
    const nextBuilt = buildMessageListItems([
      t1,
      t2,
      { ...a1, content: "hi!" },
    ]);
    const stable = reuseStableMessageListItems(nextBuilt, prev);
    expect(stable[0]).toBe(prev[0]);
    expect(stable[1]).toBe(prev[1]);
    expect(stable[2]).not.toBe(prev[2]);
  });
});

it("updates only the changed invocation even for repeated tool names", () => {
  const first: ChatMsg = { id: "t1", role: "assistant", type: "tool", content: "", toolName: "bash", toolStatus: "running", timestamp: 1 };
  const second: ChatMsg = { ...first, id: "t2", timestamp: 2 };
  const prev = buildMessageListItems([first, second]);
  const next = reuseStableMessageListItems(buildMessageListItems([{ ...first, toolStatus: "done" }, second]), prev);
  expect(next.map((item) => item.id)).toEqual(["t1", "t2"]);
  expect(next[0]).not.toBe(prev[0]);
  expect(next[1]).toBe(prev[1]);
});

describe("assistantAvatarMessageIds", () => {
  it("keeps one avatar for assistant replies in the same turn", () => {
    const ids = assistantAvatarMessageIds([
      { id: "u1", role: "user", content: "查新闻", timestamp: 1 },
      { id: "a1", role: "assistant", content: "", reasoning: "想一下", timestamp: 2 },
      { id: "t1", role: "assistant", type: "tool", content: "", toolName: "WebSearch", timestamp: 3 },
      { id: "a2", role: "assistant", content: "缺少 Key", timestamp: 4 },
      { id: "t2", role: "assistant", type: "tool", content: "", toolName: "WebFetch", timestamp: 5 },
      { id: "a3", role: "assistant", content: "结果", timestamp: 6 },
    ]);
    expect([...ids]).toEqual(["a1"]);
  });

  it("shows the avatar again after the next user message", () => {
    const ids = assistantAvatarMessageIds([
      { id: "u1", role: "user", content: "一", timestamp: 1 },
      { id: "a1", role: "assistant", content: "答一", timestamp: 2 },
      { id: "u2", role: "user", content: "二", timestamp: 3 },
      { id: "a2", role: "assistant", content: "答二", timestamp: 4 },
    ]);
    expect([...ids]).toEqual(["a1", "a2"]);
  });

  it("shows the first assistant avatar when a turn starts with a tool call", () => {
    const ids = assistantAvatarMessageIds([
      { id: "u1", role: "user", content: "打开网页", timestamp: 1 },
      { id: "t1", role: "assistant", type: "tool", content: "", toolName: "WebFetch", timestamp: 2 },
      { id: "a1", role: "assistant", content: "打开了", timestamp: 3 },
    ]);
    expect([...ids]).toEqual(["a1"]);
  });
});
