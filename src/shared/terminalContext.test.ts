import { describe, expect, it } from "vitest";
import { Terminal } from "@xterm/xterm";
import { captureTerminalSnapshot } from "./terminalContext";

function write(terminal: Terminal, text: string) {
  return new Promise<void>((resolve) => terminal.write(text, resolve));
}

describe("terminal context", () => {
  it("joins soft wraps and keeps hard line breaks from a live xterm buffer", async () => {
    const terminal = new Terminal({ cols: 10, rows: 4 });
    try {
      await write(terminal, "1234567890123\r\nerror");
      expect(captureTerminalSnapshot(terminal)?.text).toBe("1234567890123\nerror");
    } finally {
      terminal.dispose();
    }
  });

  it("prefers selected text and caps its UTF-8 bytes without corrupting wide characters", () => {
    const terminal = new Terminal();
    try {
      const snapshot = captureTerminalSnapshot({
        buffer: terminal.buffer, rows: terminal.rows, getSelection: () => "诊断界".repeat(2000),
      });
      expect(snapshot).toMatchObject({ source: "selection", truncated: true });
      expect(new TextEncoder().encode(snapshot?.text).length).toBeLessThanOrEqual(8192);
      expect(snapshot?.text).not.toContain("\uFFFD");
      expect(snapshot?.text.endsWith("诊断界")).toBe(true);
    } finally {
      terminal.dispose();
    }
  });
});
