import { describe, it, expect, vi } from "vitest";
import {
  DEFAULT_TERMINAL_FONT_FAMILY,
  DEFAULT_TERMINAL_SETTINGS,
  buildSshConnectionParams,
  migrateInlineCredentials,
  newWindowsSshHosts,
  normalizeTerminalSettings,
  resolveSshRecentTarget,
  type SshHost,
  type SshRecentEntry,
} from "./terminalSettings";

function host(partial: Partial<SshHost> & Pick<SshHost, "id" | "host">): SshHost {
  return {
    name: partial.name ?? partial.host,
    port: 22,
    user: "root",
    authMethod: "auto",
    ...partial,
  };
}

function entry(h: SshHost): SshRecentEntry {
  return { host: h, connectedAt: 1 };
}

it("deduplicates Windows imports within a batch and reuses private key credentials without editing saved hosts", () => {
  const old = host({ id: "old", host: "HOST", credentialId: "old-login" });
  const via = host({ id: "via", host: "host", privateKeyPath: "D:\\app",
    proxyJump: "user@jump:22", proxyJumpPrivateKeyPath: "D:\\jump" });
  const added = newWindowsSshHosts([old], [
    host({ id: "duplicate", host: "host" }), via, { ...via, id: "alias" },
    host({ id: "another", host: "second", privateKeyPath: "D:\\app" }),
  ]);
  expect(added.map(h => h.id)).toEqual(["via", "another"]);
  const { sshHosts, sshCredentials } = migrateInlineCredentials(added, [], [
    { id: "jump", name: "Jump", privateKeyPath: "D:\\jump" },
  ]);
  expect(sshCredentials).toHaveLength(2);
  expect(sshHosts[0].credentialId).toBe(sshHosts[1].credentialId);
  expect(sshHosts[0].proxyJumpCredentialId).toBe("jump");
  expect(sshHosts[0].privateKeyPath).toBeUndefined();
  expect(old.credentialId).toBe("old-login");
  expect(newWindowsSshHosts([old, ...sshHosts], added)).toEqual([]);
});

describe("normalizeTerminalSettings", () => {
  it("uses a CJK and emoji font fallback stack by default", () => {
    expect(DEFAULT_TERMINAL_FONT_FAMILY).toContain("PingFang SC");
    expect(DEFAULT_TERMINAL_FONT_FAMILY).toContain("Apple Color Emoji");
    expect(DEFAULT_TERMINAL_SETTINGS.fontFamily).toBe(DEFAULT_TERMINAL_FONT_FAMILY);
  });

  it("uses Windows fonts for new and existing defaults while keeping custom fonts", async () => {
    vi.stubGlobal("window", { electronAPI: { isWindows: true } });
    vi.resetModules();
    try {
      const win = await import("./terminalSettings");
      const font = win.DEFAULT_TERMINAL_SETTINGS.fontFamily;
      expect(font).toMatch(/^Consolas, /);
      expect(font).toContain("Microsoft YaHei");
      expect(font).toContain("Segoe UI Emoji");
      expect(win.TERMINAL_FONT_PRESETS.map(p => p.label)).toEqual(["Consolas", "Courier New"]);
      expect(win.normalizeTerminalSettings({ fontFamily: DEFAULT_TERMINAL_FONT_FAMILY }).fontFamily).toBe(font);
      const custom = "JetBrains Mono, monospace";
      expect(win.normalizeTerminalSettings({ fontFamily: custom }).fontFamily).toBe(custom);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("migrates the legacy latin-only font stack", () => {
    const settings = normalizeTerminalSettings({
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
    });
    expect(settings.fontFamily).toBe(DEFAULT_TERMINAL_FONT_FAMILY);
  });

  it("keeps a custom font family", () => {
    const settings = normalizeTerminalSettings({
      fontFamily: "JetBrains Mono, monospace",
    });
    expect(settings.fontFamily).toBe("JetBrains Mono, monospace");
  });

  it("falls back to default when font family is empty", () => {
    expect(normalizeTerminalSettings({ fontFamily: "  " }).fontFamily).toBe(
      DEFAULT_TERMINAL_FONT_FAMILY,
    );
  });
});

describe("resolveSshRecentTarget", () => {
  it("uses the saved host when ids match", () => {
    const saved = host({ id: "h1", host: "a.example", user: "deploy", port: 2222 });
    const snap = host({ id: "h1", host: "a.example", user: "root", port: 22 });
    expect(resolveSshRecentTarget(entry(snap), [saved])).toEqual({
      type: "saved",
      id: "h1",
    });
  });

  it("falls back to user@host:port when the saved id changed", () => {
    const saved = host({ id: "new", host: "a.example", user: "root", port: 22 });
    const snap = host({ id: "old", host: "a.example", user: "root", port: 22 });
    expect(resolveSshRecentTarget(entry(snap), [saved])).toEqual({
      type: "saved",
      id: "new",
    });
  });

  it("uses the snapshot when the host is no longer saved", () => {
    const snap = host({ id: "gone", host: "b.example", user: "root", port: 22 });
    expect(resolveSshRecentTarget(entry(snap), [])).toEqual({
      type: "snapshot",
      host: snap,
    });
  });
});

describe("buildSshConnectionParams", () => {
  it("supplies the address, login and updated target and jump credentials to older Electron processes", () => {
    const saved = host({
      id: "h1", host: "server.example", port: 2222, user: "deploy", authMethod: "password",
      credentialId: "target", password: "previous", proxyJump: "ops@jump.example",
      proxyJumpAuthMethod: "privateKey", proxyJumpCredentialId: "jump",
    });
    expect(buildSshConnectionParams(saved, [
      { id: "target", name: "Target", password: "updated" },
      { id: "jump", name: "Jump", privateKeyPath: "/fixture/current-key" },
    ])).toMatchObject({
      host: "server.example", port: 2222, user: "deploy", authMethod: "password", password: "updated",
      proxyJump: "ops@jump.example", proxyJumpAuthMethod: "privateKey", proxyJumpPrivateKeyPath: "/fixture/current-key",
    });
  });

  it("preserves an inline credential on an unbound quick connection", () => {
    const quick = host({ id: "quick", host: "server.example", authMethod: "password", password: "inline" });
    expect(buildSshConnectionParams(quick, [])).toMatchObject({ password: "inline" });
  });
});

it("keeps automatic model completion opt-in during settings migration", () => {
  expect(normalizeTerminalSettings({}).assist).toEqual({
    slash: true, history: true, correction: true, natural: true, analysis: true, ai: false,
  });
  expect(normalizeTerminalSettings({ assist: { ai: "true", history: false } }).assist)
    .toMatchObject({ ai: false, history: false, slash: true });
  expect(normalizeTerminalSettings({ assist: { ai: true } }).assist?.ai).toBe(true);
});
