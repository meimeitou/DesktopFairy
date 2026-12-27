import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  MAX_LEGACY_EVENTS,
  pushLegacyEvent,
  markLegacyCursor,
  unseenLegacyEvents,
} = require("../../electron/ai/streamManager/legacyReplay.cjs") as {
  MAX_LEGACY_EVENTS: number;
  pushLegacyEvent: (entry: Record<string, unknown>, event: unknown) => void;
  markLegacyCursor: (
    entry: Record<string, unknown>,
    webContents: object,
  ) => void;
  unseenLegacyEvents: (
    entry: Record<string, unknown>,
    webContents: object,
  ) => unknown[];
};

describe("legacyReplay cursor", () => {
  it("keeps the latest argument snapshot across a cursor without repeating earlier events", () => {
    const entry = { status: "streaming" };
    const wc = {};
    const args = (toolArgs: string) => ({
      channel: "agent:stream:tool",
      data: { toolCallId: "t", toolName: "Terminal", status: "streaming", toolArgs },
    });
    pushLegacyEvent(entry, { channel: "chat:stream:chunk", data: { reasoning: "first" } });
    pushLegacyEvent(entry, args("a"));
    markLegacyCursor(entry, wc);
    for (let i = 2; i <= 500; i++) pushLegacyEvent(entry, args("a".repeat(i)));
    expect(unseenLegacyEvents(entry, wc)).toEqual([{
      channel: "agent:stream:tool", data: { ...args("a".repeat(500)).data, restoredActive: true },
    }]);
    expect(unseenLegacyEvents(entry, {})).toHaveLength(2);
  });

  it("returns the full buffer to a window that has never received events", () => {
    const entry: Record<string, unknown> = {};
    pushLegacyEvent(entry, { channel: "chat:stream:chunk", data: { n: 1 } });
    pushLegacyEvent(entry, { channel: "chat:stream:chunk", data: { n: 2 } });
    const wc = {};
    expect(unseenLegacyEvents(entry, wc)).toHaveLength(2);
  });

  it("skips events already marked as delivered (topic switch re-attach)", () => {
    const entry: Record<string, unknown> = {};
    const wc = {};
    pushLegacyEvent(entry, { channel: "chat:stream:chunk", data: { n: 1 } });
    markLegacyCursor(entry, wc);
    pushLegacyEvent(entry, { channel: "chat:stream:chunk", data: { n: 2 } });
    markLegacyCursor(entry, wc);

    expect(unseenLegacyEvents(entry, wc)).toEqual([]);

    pushLegacyEvent(entry, { channel: "chat:stream:chunk", data: { n: 3 } });
    const unseen = unseenLegacyEvents(entry, wc);
    expect(unseen).toHaveLength(1);
    expect(unseen[0]).toEqual({
      channel: "chat:stream:chunk",
      data: { n: 3 },
    });
  });

  it("keeps a new window at the buffer start after another window was marked", () => {
    const entry: Record<string, unknown> = {};
    const live = {};
    pushLegacyEvent(entry, { channel: "a", data: 1 });
    markLegacyCursor(entry, live);
    const fresh = {};
    expect(unseenLegacyEvents(entry, fresh)).toHaveLength(1);
  });

  it("restores pending approval when a new document reuses the delivered webContents", () => {
    const entry = { status: "streaming" };
    const wc = {};
    const approval = {
      channel: "agent:stream:tool",
      data: { toolCallId: "tool", status: "awaiting_approval", approvalId: "approval" },
    };
    pushLegacyEvent(entry, approval);
    markLegacyCursor(entry, wc);
    const restored = { ...approval, data: { ...approval.data, restoredActive: true } };
    expect(unseenLegacyEvents(entry, wc)).toEqual([restored]);
    expect(unseenLegacyEvents(entry, {})).toEqual([restored]);

    const settled = { channel: "agent:stream:tool", data: { toolCallId: "tool", status: "done" } };
    pushLegacyEvent(entry, settled);
    expect(unseenLegacyEvents(entry, wc)).toEqual([settled]);
    markLegacyCursor(entry, wc);
    expect(unseenLegacyEvents(entry, wc)).toEqual([]);
  });

  it.each(["awaiting_approval", "awaiting_input"])("keeps %s available after late argument chunks", (status) => {
    const entry = { status: "streaming" };
    const wc = {};
    const card = { channel: "agent:stream:tool", data: { toolCallId: "t", status, approvalId: "r::t" } };
    pushLegacyEvent(entry, card);
    pushLegacyEvent(entry, { channel: card.channel, data: { toolCallId: "t", status: "streaming" } });
    markLegacyCursor(entry, wc);
    expect(unseenLegacyEvents(entry, wc)).toEqual([{ ...card, data: { ...card.data, restoredActive: true } }]);
  });

  it("adjusts the base when the buffer is capped", () => {
    const entry: Record<string, unknown> = {};
    const wc = {};
    for (let i = 0; i < MAX_LEGACY_EVENTS + 3; i += 1) {
      pushLegacyEvent(entry, { i });
    }
    const unseen = unseenLegacyEvents(entry, wc);
    expect(unseen).toHaveLength(MAX_LEGACY_EVENTS);
    expect((unseen[0] as { i: number }).i).toBe(3);
  });

  it("replays one absolute text snapshot across the webContents delivery cursor", () => {
    const entry = { status: "streaming" };
    const wc = {};
    const text = (delta: string) => ({
      channel: "chat:stream:chunk",
      data: { requestId: "request", partId: "part", delta },
    });
    pushLegacyEvent(entry, text("earlier "));
    markLegacyCursor(entry, wc);
    pushLegacyEvent(entry, text("later"));
    const complete = { ...text("earlier later"), data: { ...text("earlier later").data, snapshot: true } };
    expect(unseenLegacyEvents(entry, wc)).toEqual([complete]);
    expect(unseenLegacyEvents(entry, {})).toEqual([complete]);
  });
});
