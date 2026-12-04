import { createRequire } from "module";
import { describe, it, expect } from "vitest";
import {
  buildAgentHistoryMessages,
  type ChatMsg,
} from "./chatMessages";

const require = createRequire(import.meta.url);
const { toPiMessages, toPiUserContent } = require("../../electron/ai/piMessages.cjs") as {
  toPiMessages: (messages: unknown[], model: { api: string; provider: string; id: string }) => unknown[];
  toPiUserContent: (content: unknown) => unknown;
};

const PNG_BASE64 = "AQID";
const model = { api: "openai-completions", provider: "fixture", id: "fixture" };

function msg(
  role: ChatMsg["role"],
  content: string,
  overrides: Partial<ChatMsg> = {},
): ChatMsg {
  return {
    id: `m_${Math.random().toString(36).slice(2)}`,
    role,
    content,
    ...overrides,
  };
}

describe("Pi message translation", () => {
  it("converts inline images directly to Pi's base64 message format", () => {
    const [message] = toPiMessages([{
      role: "user",
      content: [
        { type: "text", text: "what is this?" },
        { type: "image_url", image_url: { url: `data:image/png;base64,${PNG_BASE64}` } },
      ],
    }], model);
    expect(message).toMatchObject({
      role: "user",
      content: [
        { type: "text", text: "what is this?" },
        { type: "image", data: PNG_BASE64, mimeType: "image/png" },
      ],
    });
  });

  it("rejects remote URLs and malformed data URLs before an image is sent to Pi", () => {
    for (const url of ["https://example.com/a.png", "data:image/png;base64,"]) {
      expect(() => toPiUserContent([{ type: "image_url", image_url: { url } }])).toThrow();
    }
  });

  it("keeps plain string and byte-backed image content", () => {
    expect(toPiUserContent("hello")).toEqual([{ type: "text", text: "hello" }]);
    expect(toPiUserContent([{ type: "image", image: Buffer.from(PNG_BASE64, "base64"), mediaType: "image/jpeg" }]))
      .toEqual([{ type: "image", data: PNG_BASE64, mimeType: "image/jpeg" }]);
  });

  it("converts calls and linked tool results to native Pi roles and tool names", () => {
    const [assistant, result] = toPiMessages([
      {
        role: "assistant", content: "calling",
        tool_calls: [{ id: "call_1", type: "function", function: { name: "Glob", arguments: '{"pattern":"*.txt"}' } }],
      },
      { role: "tool", tool_call_id: "call_1", name: "Glob", content: '{"type":"error-json","value":{"ok":false}}' },
    ], model);
    expect(assistant).toMatchObject({
      role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason: "toolUse",
      content: [{ type: "text", text: "calling" }, { type: "toolCall", id: "call_1", name: "find", arguments: { pattern: "*.txt" } }],
    });
    expect(result).toMatchObject({
      role: "toolResult", toolCallId: "call_1", toolName: "find", isError: true,
      content: [{ type: "text", text: '{"ok":false}' }],
    });
  });

  it("keeps a plain-text tool result verbatim", () => {
    const [result] = toPiMessages([
      { role: "tool", tool_call_id: "c1", name: "read", content: "not-json" },
    ], model);
    expect(result).toMatchObject({
      role: "toolResult", toolCallId: "c1", toolName: "read", isError: false,
      content: [{ type: "text", text: "not-json" }],
    });
  });
});

describe("buildAgentHistoryMessages", () => {
  it("emits structured tool_calls + tool results", () => {
    const history = [
      msg("user", "list files"),
      msg("assistant", "sure"),
      msg("assistant", "", {
        type: "tool",
        toolCallId: "tc1",
        toolName: "bash",
        toolArgs: '{"command":"ls"}',
        toolStatus: "done",
        toolResultPreview: '{"stdout":"a.txt"}',
      }),
      msg("assistant", "done"),
    ];
    const api = buildAgentHistoryMessages(history);
    expect(api).toEqual([
      { role: "user", content: "list files" },
      {
        role: "assistant",
        content: "sure",
        tool_calls: [
          {
            id: "tc1",
            type: "function",
            function: { name: "bash", arguments: '{"command":"ls"}' },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "tc1",
        name: "bash",
        content: "[bash] (done) a.txt",
      },
      { role: "assistant", content: "done" },
    ]);
  });

  it("replays WebSearch as a short summary, not the full result JSON", () => {
    const preview = JSON.stringify({
      query: "国庆 火车票",
      results: [
        {
          title: "预售规则",
          url: "https://example.com/1",
          content: "x".repeat(8_000),
        },
      ],
    });
    const api = buildAgentHistoryMessages([
      msg("user", "何时购票"),
      msg("assistant", "", {
        type: "tool",
        toolCallId: "tc2",
        toolName: "WebSearch",
        toolArgs: '{"query":"国庆 火车票"}',
        toolStatus: "done",
        toolResultPreview: preview,
      }),
    ]);
    const tool = api.find((m) => m.role === "tool");
    expect(tool?.content).toContain("预售规则");
    expect(String(tool?.content).length).toBeLessThan(400);
    expect(tool?.content).not.toContain("xxxx");
  });

  it("skips in-flight tool messages", () => {
    const history = [
      msg("user", "go"),
      msg("assistant", "", {
        type: "tool",
        toolCallId: "tc1",
        toolName: "bash",
        toolStatus: "running",
      }),
    ];
    expect(buildAgentHistoryMessages(history)).toEqual([
      { role: "user", content: "go" },
    ]);
  });
});
