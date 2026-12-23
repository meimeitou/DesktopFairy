import { describe, expect, it, vi } from "vitest";
import { writeFrame } from "./terminalBlocks";
import { findBlock, registerBlock, type BlockLink } from "../../shared/terminalBlockNavigation";
import type { CommandBoundary, CommandSummary } from "../../shared/terminalDiagnosis";

vi.mock("@cherrystudio/ui", () => ({ warning: vi.fn() }));

const row: CommandSummary = {
  commandId: "cmd", commandSource: "shell", source: "user",
  status: "running", startedAt: 1, exitCode: null,
};

describe("xterm command boundaries", () => {
  it("reads positions only after the preceding writes, including empty writes and adjacent anchors", () => {
    const queue: (() => void)[] = [];
    const positions: [string, string][] = [];
    let screen = "";
    const term = {
      write(data: string | Uint8Array, callback?: () => void) {
        queue.push(() => { screen += data; callback?.(); });
      },
    };
    const accept = (event: CommandBoundary) => positions.push([event.kind, screen]);
    writeFrame(term, { sessionId: "s", data: "log" }, accept);
    writeFrame(term, { sessionId: "s", data: "🙂id42$ ", boundaries: [
      { at: 0, kind: "prompt" }, { at: 4, kind: "start", row },
      { at: 6, kind: "end", row }, { at: 6, kind: "prompt" },
    ] }, accept);
    expect(positions).toEqual([]);
    queue.forEach(run => run());
    expect(positions).toEqual([["prompt", "log"], ["start", "log🙂id"], ["end", "log🙂id42"], ["prompt", "log🙂id42"]]);
    expect(screen).toBe("log🙂id42$ ");
  });

  it.each([[3, 1], [0, 4], [-1, 0], [1, 1.5]])("ignores invalid offsets %s and %s without dropping text", (a, b) => {
    const write = vi.fn();
    const accept = vi.fn();
    writeFrame({ write }, { sessionId: "s", data: "abc", boundaries: [
      { at: a, kind: "prompt" }, { at: b, kind: "start", row },
    ] }, accept);
    expect(write.mock.calls).toEqual([["abc"]]);
    expect(accept).not.toHaveBeenCalled();
  });
});

it("only links unambiguous live invocations in the original conversation and request", () => {
  const tool = { topicId: "a:b", requestId: "c", toolCallId: "same" };
  const block: BlockLink = {
    tool, tabId: "tab", sessionId: "s", commandId: "cmd", outputOnly: false, reveal: () => true,
  };
  const remove = registerBlock(block);
  expect(findBlock({ ...tool })).toBe(block);
  expect(findBlock({ ...tool, topicId: "fork" })).toBeUndefined();
  expect(findBlock({ ...tool, requestId: "retry" })).toBeUndefined();
  expect(findBlock({ ...tool, topicId: "a", requestId: "b:c" })).toBeUndefined();
  const removeDuplicate = registerBlock({ ...block, commandId: "other" });
  expect(findBlock(tool)).toBeUndefined();
  removeDuplicate();
  expect(findBlock(tool)).toBe(block);
  remove();
  expect(findBlock(tool)).toBeUndefined();
});
