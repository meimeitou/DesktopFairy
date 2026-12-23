import type { Terminal } from "@xterm/xterm";

export interface TerminalSnapshot {
  source: "selection" | "recent" | "screen";
  text: string;
  truncated: boolean;
}

export interface TerminalContext extends TerminalSnapshot {
  sessionId: string;
}

const MAX_ROWS = 80;
const MAX_BYTES = 8192;

export function boundedSnapshot(source: TerminalSnapshot["source"], text: string, truncated = false): TerminalSnapshot | undefined {
  if (!text.trim()) return;
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= MAX_BYTES) return { source, text, truncated };
  let offset = bytes.length - MAX_BYTES;
  while ((bytes[offset] & 0xc0) === 0x80) offset++;
  return { source, text: new TextDecoder().decode(bytes.subarray(offset)), truncated: true };
}

export function captureTerminalSnapshot(
  terminal: Pick<Terminal, "buffer" | "getSelection" | "rows">,
  mode: "auto" | "recent" | "screen" = "auto",
): TerminalSnapshot | undefined {
  if (mode === "auto") {
    const selection = boundedSnapshot("selection", terminal.getSelection());
    if (selection) return selection;
  }
  const buffer = terminal.buffer.active;
  const end = mode === "screen"
    ? Math.min(buffer.length, buffer.viewportY + terminal.rows)
    : Math.min(buffer.length, buffer.baseY + terminal.rows);
  const floor = mode === "screen" ? buffer.viewportY : 0;
  const start = Math.max(floor, end - MAX_ROWS);
  const lines: string[] = [];
  for (let index = start; index < end; index++) {
    const line = buffer.getLine(index);
    if (!line) continue;
    const next = index + 1 < end ? buffer.getLine(index + 1) : undefined;
    const text = line.translateToString(!next?.isWrapped);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return boundedSnapshot(mode === "screen" ? "screen" : "recent", lines.join("\n").trimEnd(),
    start > floor || Boolean(buffer.getLine(start)?.isWrapped));
}
