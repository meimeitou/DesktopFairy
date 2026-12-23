const Database = require("better-sqlite3");
const { createStore, scope, search } = require("./terminalCommandStore.cjs");
const { assertSingleLine } = require("./terminalCommandText.cjs");

const vault = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (text) => Buffer.from(text).reverse(),
  decryptStringAsync: async (bytes) => ({ result: Buffer.from(bytes).reverse().toString() }),
};
const row = (command, extra = {}) => ({
  commandId: command,
  command,
  startedAt: 10,
  source: "user",
  status: "exited",
  commandCompleteness: "complete",
  exitCode: 0,
  output: "private",
  ...extra,
});
function session(host, rows = []) {
  return {
    sessionId: host ? "ssh_1" : "local",
    remoteHost: host,
    remoteUser: "yin",
    commandHistory: { snapshot: () => ({ recent: rows }), get: (id) => rows.find((r) => r.commandId === id) },
  };
}
let db, store;
beforeEach(() => {
  db = new Database(":memory:");
  store = createStore(db, vault);
});
afterEach(() => db.close());

it("keeps history off by default, deduplicates per host and only persists metadata", async () => {
  const a = session("one");
  await store.remember(a, row("pwd"));
  expect(await store.list()).toEqual([]);
  await store.configure(true);
  await store.remember(a, row("ls"));
  await store.remember(a, row("ls", { startedAt: 20, exitCode: 1, source: "agent" }));
  await store.remember(session("two"), row("ls"));
  await store.configure(false);
  await store.remember(a, row("echo after"));
  const reopened = createStore(db, vault);
  expect(reopened.enabled).toBe(false);
  const data = await reopened.list();
  expect(data).toHaveLength(2);
  expect(data[0]).toMatchObject({ command: "ls", count: 2, exitCode: 1, source: "agent", time: 20 });
  expect(data[0].output).toBeUndefined();
  expect(search(a, {}, data).total).toBe(1);
  expect(search(a, { all: true }, data).rows[1].foreign).toBe(true);
  expect(search(session(), {}, data).total).toBe(0);
  expect(scope({ ...a, remotePort: 2222 })).not.toEqual(scope(a));
});
it("retains just the last 500 distinct commands per host", async () => {
  const a = session("one");
  await store.configure(true);
  for (let i = 0; i < 501; i++) await store.remember(a, row("echo " + i));
  const data = await store.list();
  expect(data).toHaveLength(500);
  expect(data[0].command).toBe("echo 1");
  expect(search(a, { offset: 480 }, data).rows).toHaveLength(20);
});
it("isolates favorites, searches name and command together and expires old ids", async () => {
  const a = session("one");
  await store.favorite(a, { command: "docker ps", name: "容器" });
  const [item] = await store.list();
  expect(search(session("two"), { favorites: true }, [item]).total).toBe(0);
  expect(search(a, { query: "PS 容器", favorites: true }, [item]).total).toBe(1);
  await store.favorite(a, { command: "docker ps -a", id: item.id, name: "容器", global: true });
  expect(() => store.resolve(item.id)).toThrow();
  expect(search(session(), { favorites: true }, await store.list()).rows[0]).toMatchObject({
    global: true,
    foreign: false,
  });
  await expect(store.favorite(a, { command: "docker ps -a", global: true })).rejects.toThrow();
});
it("never falls back to plaintext", async () => {
  for (const storage of [
    { ...vault, isAsyncEncryptionAvailable: async () => false },
    { ...vault, getSelectedStorageBackend: () => "basic_text" },
    {
      ...vault,
      encryptStringAsync: async () => {
        throw Error("locked");
      },
    },
  ]) {
    const locked = createStore(db, storage);
    await expect(locked.configure(true)).rejects.toThrow();
    await expect(locked.favorite(session(), { command: "pwd" })).rejects.toThrow();
  }
  expect(await store.list()).toEqual([]);
});
it("excludes partial records, multiline, interrupted commands and credentials", async () => {
  const a = session();
  await store.configure(true);
  for (const command of [
    "echo api_key=secret",
    "echo foo\npwd",
    "mysql -psecret",
    "curl -u user:example http://localhost",
    "psql postgres://user:password@db",
    "sshpass -p example ssh host",
    "curl -H 'Authorization: Bearer example'",
    "echo \x1b[0m",
    "echo token=example",
  ]) {
    await store.remember(a, row(command));
    await expect(store.favorite(a, { command })).rejects.toThrow();
  }
  for (const commandCompleteness of ["first", "truncated", "missing"])
    await store.remember(a, row("pwd", { commandCompleteness }));
  await store.remember(a, row("ls", { status: "disconnected" }));
  expect(await store.list()).toEqual([]);
  for (const command of ["mkdir -p /tmp/a", "ssh -p 2222 dev"])
    expect(assertSingleLine(command)).toBe(command);
});
it("keeps the latest live block for the same command, never exposes raw sensitive arguments", () => {
  const a = session("a", [
    row("echo token=test_secret"),
    row("ls", { commandId: "new" }),
    row("ls", { commandId: "old" }),
  ]);
  const { rows } = search(a, {}, []);
  expect(rows).toHaveLength(2);
  expect(rows.find((r) => r.command === "ls").commandId).toBe("new");
  expect(JSON.stringify(rows.map((r) => r.command))).not.toContain("test_secret");
});
