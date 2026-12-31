import { describe, expect, it } from "vitest";
import type { AppSettings } from "./settings";
import { terminalAssistant, boundTerminalHostInfo, boundTerminalLabel, formatBoundTerminalHost } from "./hostWorkspace";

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

describe("terminalAssistant", () => {
  const settings = {
    agents: ["default","host","project","chosen"].map(id => ({ id })),
    activeChatAgentId: "default",
    workspaceResources: {
      projects: [{ id: "p", hostId: "local" }],
      associations: { a: "p", b: "p", remote: "p" },
      bindings: { "project:p": ["gone","project"], "host:local": ["host"] },
      terminalAgents: { a: "chosen", b: "deleted" },
    },
  } as unknown as AppSettings;

  it("keeps explicit choices per shell and skips removed agents", () => {
    expect(terminalAssistant(settings,"a","local","host").id).toBe("chosen");
    expect(terminalAssistant(settings,"b","local").id).toBe("project");
    expect(terminalAssistant(settings,"other","local").id).toBe("host");
    expect(terminalAssistant(settings,"remote","ssh").id).toBe("default");
  });

  it("keeps a restored conversation ahead of inherited defaults", () => {
    expect(terminalAssistant(settings,"other","local","chosen").id).toBe("chosen");
  });
});
