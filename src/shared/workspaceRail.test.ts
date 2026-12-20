import { describe, expect, it } from "vitest";
import { agentRailPreview, mergeHostRailGroups, railMatches } from "./workspaceRail";
import type { SshHost } from "./terminalSettings";

const host = (id: string, name: string): SshHost => ({
  id,
  name,
  host: `${id}.example`,
  port: 22,
  user: "yin",
  authMethod: "auto",
});

describe("mergeHostRailGroups", () => {
  it("hides the local machine and saved hosts until a session opens", () => {
    const groups = mergeHostRailGroups([], [host("a", "开发机")]);
    expect(groups).toEqual([]);
  });

  it("lists the local machine only after a live session exists", () => {
    const groups = mergeHostRailGroups([
      {
        key: "local",
        kind: "local",
        label: "本机",
        meta: "",
        items: [{ key: "tab:1", kind: "terminal", title: "本机", tabId: "1" }],
        lastAt: 2,
      },
    ], [host("a", "开发机")]);
    expect(groups.map((group) => group.key)).toEqual(["local"]);
    expect(groups[0]?.items).toHaveLength(1);
  });

  it("lists a saved host only after a live session exists", () => {
    const groups = mergeHostRailGroups([
      {
        key: "host:a",
        kind: "host",
        hostId: "a",
        label: "开发机",
        meta: "yin@a.example",
        items: [{ key: "tab:3", kind: "ssh", title: "开发机", tabId: "3" }],
        lastAt: 4,
      },
    ], [host("a", "开发机")]);
    expect(groups.map((group) => group.key)).toEqual(["host:a"]);
    expect(groups[0]?.items).toHaveLength(1);
  });

  it("keeps live sessions and quick connections", () => {
    const groups = mergeHostRailGroups([
      {
        key: "local",
        kind: "local",
        label: "本机",
        meta: "",
        items: [{ key: "tab:1", kind: "terminal", title: "zsh", tabId: "1" }],
        lastAt: 2,
      },
      {
        key: "quick:yin@box",
        kind: "quick",
        label: "yin@box",
        meta: "",
        items: [{ key: "tab:2", kind: "ssh", title: "yin@box", tabId: "2" }],
        lastAt: 3,
      },
    ], [host("a", "开发机")]);
    expect(groups[0]?.items).toHaveLength(1);
    expect(groups.some((group) => group.key === "quick:yin@box")).toBe(true);
  });
});

describe("railMatches", () => {
  it("matches any visible label", () => {
    expect(railMatches("开发", "开发机", "yin@dev")).toBe(true);
    expect(railMatches("笔记", "开发机")).toBe(false);
    expect(railMatches("  ")).toBe(true);
  });
});

describe("agentRailPreview", () => {
  it("uses a named topic and falls back when the latest title is empty", () => {
    expect(agentRailPreview([])).toBe("还没有对话");
    expect(agentRailPreview([{ name: "" }, { name: "远程桌面" }])).toBe("远程桌面");
    expect(agentRailPreview([{ name: "" }])).toBe("新对话");
  });
});
