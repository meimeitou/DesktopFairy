import { describe, expect, it } from "vitest";
import { boundTerminalHostInfo, boundTerminalLabel, formatBoundTerminalHost } from "./hostWorkspace";

describe("boundTerminalLabel", () => {
  it("returns 本机 for a local terminal group", () => {
    expect(boundTerminalLabel("tab-1", [
      { kind: "local", label: "本机", items: [{ tabId: "tab-1" }] },
    ])).toBe("本机");
  });

  it("returns the host label for a remote terminal group", () => {
    expect(boundTerminalLabel("tab-2", [
      { kind: "local", label: "本机", items: [{ tabId: "tab-1" }] },
      { kind: "host", label: "prod", items: [{ tabId: "tab-2" }] },
    ])).toBe("prod");
  });

  it("returns null when the tab is missing", () => {
    expect(boundTerminalLabel("missing", [
      { kind: "local", label: "本机", items: [{ tabId: "tab-1" }] },
    ])).toBeNull();
    expect(boundTerminalLabel(undefined, [])).toBeNull();
  });
});

describe("formatBoundTerminalHost", () => {
  it("shows 本机 without extra detail for a local terminal", () => {
    expect(formatBoundTerminalHost(boundTerminalHostInfo("tab-1", [
      { kind: "local", label: "本机", meta: "", items: [{ tabId: "tab-1" }] },
    ]))).toBe("本机");
  });

  it("shows host name and address for a remote terminal", () => {
    expect(formatBoundTerminalHost(boundTerminalHostInfo("tab-2", [
      { kind: "host", label: "prod", meta: "root@10.0.0.8", items: [{ tabId: "tab-2" }] },
    ]))).toBe("prod · root@10.0.0.8");
  });

  it("falls back to the host label when address is missing", () => {
    expect(formatBoundTerminalHost(boundTerminalHostInfo("tab-3", [
      { kind: "quick", label: "yin@example:2222", meta: "", items: [{ tabId: "tab-3" }] },
    ]))).toBe("yin@example:2222");
  });
});
