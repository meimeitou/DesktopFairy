import { afterEach, describe, expect, it, vi } from "vitest";
import { getWorkspaceNav, type ChatRailTopic } from "./workspaceNav";
import {
  listRecent, readHistory, recentTime, rememberVisit, tabRecent, topicRecent,
  workbenchGreeting, workbenchUrl, writeHistory, type Recent,
} from "./workbench";

const host = { id: "dev", name: "开发服务器", host: "example.test", user: "deploy", port: 22, authMethod: "auto" as const };
const catalog = { agents: [], sshHosts: [host] };
const topic: ChatRailTopic = { id: "a", agentId: "assistant", name: "日志排查", updatedAt: 10, orderKey: 1 };
const terminal = { id: "terminal:t", kind: "terminal" as const, refId: "t" };
const browser = { tabs: [], activeTabId: null, paused: [] };

afterEach(() => vi.unstubAllGlobals());

describe("workbench", () => {
  it("keeps chat history and SSH shortcuts on Windows without reopening a local shell", () => {
    vi.stubGlobal("window", { electronAPI: { isWindows: true } });
    const local = { ...topic, terminalTabId: "t", terminalBinding: { kind: "local" as const } };
    const shortcut = { kind: "term" as const, key: "terminal:local", at: 1, title: "本机", detail: "" };
    const remote = { ...shortcut, kind: "ssh" as const, key: "host:dev", hostId: host.id };
    const recent = listRecent({ ...readHistory(), shortcuts: [shortcut, remote] }, [local], catalog);
    expect(recent.map(i => i.kind)).toEqual(["chat", "ssh"]);
    expect(recent[0].topicId).toBe(topic.id);
    expect(recent[0].tabId).toBeUndefined();
    expect(recent[1].hostId).toBe(host.id);
  });

  it("recognizes complete web addresses and leaves prose, files and credentials out of the browser history", () => {
    expect(workbenchUrl(" example.test/guide ")).toBe("https://example.test/guide");
    expect(workbenchUrl("http://localhost:5173")).toBe("http://localhost:5173/");
    for (const text of ["请解释 example.test", "https://me:password@example.test/", "file:///tmp/log", "javascript:void(0)", "/var/tmp"]) {
      expect(workbenchUrl(text)).toBeUndefined();
    }
  });

  it("derives greetings and relative times from the user's local clock", () => {
    expect([1, 6, 12, 16, 22].map(workbenchGreeting)).toEqual(["夜深了", "早上好", "中午好", "下午好", "晚上好"]);
    const now = new Date(2026, 11, 29, 15, 0).getTime();
    expect(recentTime(now - 800, now)).toBe("刚刚");
    expect(recentTime(now - 3 * 60_000, now)).toBe("3 分钟前");
    expect(recentTime(now - 3 * 3_600_000, now)).toBe("3 小时前");
    expect(recentTime(now - 24 * 3_600_000, now)).toBe("昨天");
  });

  it("uses live chat titles, ranks pinned items first and unhides an explicitly opened item", () => {
    const other = { ...topic, id: "b", updatedAt: 30 };
    const index = { ...readHistory(), pinned: ["chat:a"], hidden: ["chat:b"] };
    expect(listRecent(index, [topic, other], catalog).map(i => i.key)).toEqual(["chat:a"]);
    const next = rememberVisit(index, topicRecent(other, catalog));
    expect(listRecent(next, [{ ...topic, name: "新标题" }, other], catalog).map(i => i.title)).toEqual(["新标题", "日志排查"]);
    expect(listRecent(next, [], catalog)).toEqual([]);
    expect(next.shortcuts).toEqual([]);
  });

  it("represents a bound chat and its terminal once, even with multiple chat branches", () => {
    const a = { ...topic, terminalTabId: "t", terminalBinding: { kind: "local" as const } };
    const b = { ...a, id: "b" };
    const nav = getWorkspaceNav();
    const current = { ...nav, chat: { ...nav.chat, topics: [a, b], activeTopicId: "b" } };
    expect(tabRecent(terminal, current, browser, catalog)).toMatchObject({ key: "chat:b", tabId: "t", kind: "term" });
    const splits = [{ leftTabId: "chat:a", rightTabId: "terminal:t", focus: "right" as const }];
    expect(tabRecent(terminal, current, browser, catalog, splits)).toMatchObject({ key: "chat:a", tabId: "t" });
    const start = rememberVisit(readHistory(), { key: "terminal:local", kind: "term", title: "本机", detail: "", at: 15, tabId: "t" });
    const next = rememberVisit(start, topicRecent(b, catalog));
    expect(listRecent(next, [b], catalog)).toHaveLength(1);
    expect(next.shortcuts).toEqual([]);
  });

  it("keeps the terminal in a manual split instead of recording its unrelated bound chat", () => {
    const nav = getWorkspaceNav();
    const bound = { ...topic, terminalTabId: "t", terminalBinding: { kind: "local" as const } };
    const current = {
      ...nav,
      chat: { ...nav.chat, topics: [bound], activeTopicId: bound.id },
      terminal: { ...nav.terminal, groups: [{
        key: "local", kind: "local" as const, label: "本机", meta: "", lastAt: 1,
        items: [{ key: "tab:t", kind: "terminal" as const, title: "本机", tabId: "t" }],
      }] },
    };
    const splits = [{ leftTabId: "chat:pinned", rightTabId: "terminal:t", focus: "left" as const }];
    const item = tabRecent(terminal, current, browser, catalog, splits);
    expect(item).toMatchObject({ key: "terminal:local", tabId: "t", kind: "term" });
    expect(item.topicId).toBeUndefined();
  });

  it("persists host page visits without creating or resurfacing an SSH shortcut", () => {
    let disk = "";
    vi.stubGlobal("localStorage", { getItem: () => disk, setItem: (_key: string, value: string) => { disk = value; } });
    const index = { ...readHistory(), hidden: ["host:dev"] };
    writeHistory(rememberVisit(index, { kind: "host", key: "page:host:dev", at: 42 }));
    const restored = readHistory();
    expect(restored.visits["page:host:dev"]).toBe(42);
    expect(restored.hidden).toEqual(["host:dev"]);
    expect(restored.shortcuts).toEqual([]);
  });

  it("keeps query strings, SSH addresses and message text out of the stored index", () => {
    let disk = "";
    vi.stubGlobal("localStorage", { getItem: () => disk, setItem: (_key: string, value: string) => { disk = value; } });
    const url = "https://example.test/?secret=1";
    const web: Recent = { key: "web:" + url, url, kind: "web", title: "测试", detail: "", at: 5 };
    const ssh: Recent = { key: "host:dev", hostId: "dev", kind: "ssh", title: "开发服务器", detail: "deploy@example.test", at: 4 };
    const index = [ssh, web, topicRecent(topic, catalog)].reduce(rememberVisit, readHistory());
    writeHistory({ ...index, hidden: [web.key], pinned: [web.key] });
    expect(disk).not.toMatch(/secret|deploy|日志排查/);
    expect(readHistory().shortcuts).toHaveLength(1);
    expect(listRecent(readHistory(), [], catalog)[0]).toMatchObject({ detail: "deploy@example.test" });
    expect(listRecent(readHistory(), [], { ...catalog, sshHosts: [] })).toEqual([]);
  });
});
