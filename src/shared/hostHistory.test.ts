import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSidebarGroups, offlineTab } from "../components/terminal/terminalSidebarGroups";
import { mergeHostRailGroups } from "./workspaceRail";
import type { ChatTopic } from "./chatSession";

const { registerChatSessionHandlers } = createRequire(import.meta.url)("../../electron/chatSessionService.cjs");
const host = { id: "saved", name: "alias", user: "ops", host: "box", port: 22, authMethod: "auto" as const };

function openStore(root: string) {
  type Handler = (event: object, value?: unknown) => Promise<unknown>;
  const handlers = new Map<string, Handler>();
  registerChatSessionHandlers({
    ipcMain: { handle: (name: string, handler: Handler) => handlers.set(name, handler) },
    sessionPath: () => join(root, "old.json"), topicsIndexPath: () => join(root, "topics.json"),
    sessionsDir: () => join(root, "views"), toolResultsDir: () => join(root, "results"),
    chatLogsDir: () => join(root, "logs"), getSshHosts: () => [host],
  });
  const invoke = async (name: string, value?: unknown) => handlers.get("chat:" + name)!({}, value);
  return {
    invoke,
    async create(terminalTabId: string, terminalTarget?: unknown) {
      const { topic } = await invoke("topics:create", { name: host.name, terminalTabId, terminalTarget }) as {topic: ChatTopic};
      return topic;
    },
    async list() {
      return (await invoke("topics:list") as {topics: ChatTopic[]}).topics;
    },
    save: (topicId: string, draftInput: string) => invoke("session:save", { topicId, session: { version: 2, messages: [], draftInput } }),
  };
}

describe("host conversation history", () => {
  it("distinguishes a missing catalog from a damaged catalog and preserves the original on disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "history-index-"));
    try {
      const store = openStore(dir);
      expect(await store.list()).toEqual([]);
      const index = join(dir, "topics.json");
      for (const data of ["{", "null", "{}", '{"topics": [null]}']) {
        writeFileSync(index, data);
        await expect(store.list()).rejects.toThrow();
        await expect(store.create("tab_123_x")).rejects.toThrow();
        expect(readFileSync(index, "utf8")).toBe(data);
      }
      writeFileSync(index, '{"topics": []}');
      expect(await store.list()).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("does not cache a failed view read as empty or discard an unreadable terminal draft", async () => {
    const dir = mkdtempSync(join(tmpdir(), "history-view-"));
    try {
      const store = openStore(dir);
      const topic = await store.create("tab_123_a");
      await store.save(topic.id, "draft");
      const view = join(dir, "views", topic.id + ".json");
      for (const data of ["{", "{}", '{"messages":null}']) {
        writeFileSync(view, data);
        expect((await store.list())[0].hasHistory).toBe(true);
        await expect(store.invoke("session:load", topic.id)).rejects.toThrow();
        expect(readFileSync(view, "utf8")).toBe(data);
      }
      await store.save(topic.id, "");
      expect((await store.list())[0].hasHistory).toBe(false);
      await store.save("terminal:shell", "draft");
      writeFileSync(join(dir, "views", "terminal", "shell.json"), "{");
      await expect(store.invoke("session:load", "terminal:shell")).rejects.toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("restores local and unidentified SSH histories without guessing by title or exposing empty tabs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "host-history-"));
    try {
      const store = openStore(dir);
      const a = await store.create("tab_123_a");
      const b = await store.create("ssh_123_b");
      await store.create("ssh_123_empty");
      await store.list();
      expect(await store.save(a.id, "local")).toMatchObject({ historyChanged: true });
      await store.save(b.id, "remote");
      const reopened = openStore(dir);
      const topics = await reopened.list();
      const rail = mergeHostRailGroups(buildSidebarGroups([], topics, [host], {}), [host]);
      expect(rail.map(g => g.key)).toEqual(["local", "unassigned"]);
      expect(rail[1].items).toHaveLength(1);
      expect(rail[1].items[0]).toMatchObject({ topicId: b.id, boundTabId: b.terminalTabId, offline: true });
      expect(rail[1].items[0].tabId).toBeUndefined();
      const target = { kind: "host", hostId: host.id };
      await expect(reopened.invoke("topics:bindTerminal", { topicId: b.id, tabId: a.terminalTabId, target })).rejects.toThrow();
      const payload = { topicId: b.id, tabId: b.terminalTabId, target };
      await expect(reopened.invoke("topics:bindTerminal", { ...payload, expectedFingerprint: "ops@other:22" })).rejects.toThrow();
      await reopened.invoke("topics:bindTerminal", { ...payload, expectedFingerprint: "ops@box:22" });
      const after = await openStore(dir).list();
      const tab = offlineTab(after.find(t => t.id === b.id)!);
      expect(buildSidebarGroups([tab], after, [host], {})[1].items).toHaveLength(1);
      expect(buildSidebarGroups([tab], after, [host], {})[1].key).toBe("host:saved");
      for (const hosts of [[], [{ ...host, port: 2222 }], [{ ...host, proxyJump: "other" }]]) {
        expect(buildSidebarGroups([], after, hosts, {})[1].key).toBe("unassigned");
      }
      expect(await reopened.invoke("session:load", b.id)).toMatchObject({ draftInput: "remote" });
    } finally { rmSync(dir, {recursive:true, force:true}); }
  });

  it("persists only the quick endpoint and never saves credentials or a shell launch command", async () => {
    const dir = mkdtempSync(join(tmpdir(), "quick-history-"));
    try {
      const store = openStore(dir);
      const topic = await store.create("ssh_1_q", { kind: "quick", host: {
        ...host, password: "secret", credentialId: "secret", privateKeyPath: "secret", launchCommand: "secret",
      } });
      await store.save(topic.id, "test");
      expect(readFileSync(join(dir, "topics.json"), "utf8")).not.toContain("secret");
      const topics = await openStore(dir).list();
      expect(topics[0].terminalBinding).toEqual({kind:"quick", user:"ops", host:"box", port:22});
      expect(buildSidebarGroups([], topics, [], {})[0].key).toBe("quick:ops@box");
      await expect(store.create("ssh_2_q", { kind:"quick", host:{ ...host, proxyJump:"jump" } })).rejects.toThrow();
      await store.save(topic.id, "");
      expect(buildSidebarGroups([], await store.list(), [], {})).toEqual([]);
    } finally { rmSync(dir, {recursive:true, force:true}); }
  });
});
