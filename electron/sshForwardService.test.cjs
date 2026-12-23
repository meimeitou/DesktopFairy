const { once } = require("node:events");
const { PassThrough } = require("node:stream");
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createService, createRuleStore, validate } = require("./sshForwardService.cjs");

let dir, file, service, session, peers;
const ip = "127.0.0.1";
const rule = { name: "demo", remoteHost: "db.internal", localPort: 18765, remotePort: 5432 };
function peer(identity = "same endpoint + verified host key") {
  const s = {
    sessionId: String(peers.length),
    tabId: "tab" + peers.length,
    editorIdentity: identity,
    savedHostId: "host1",
    remoteHost: "example",
    remoteUser: "user",
    remotePort: 22,
    conn: { forwardOut: vi.fn() },
    sender: { isDestroyed: () => false, send: vi.fn() },
  };
  peers.push(s);
  return s;
}
function serviceForFile() {
  const rules = createRuleStore(file);
  return createService(() => rules);
}
async function port(number = 0) {
  const srv = net.createServer();
  srv.listen(number, ip);
  await once(srv, "listening");
  const free = srv.address().port;
  await new Promise((resolve) => srv.close(resolve));
  return free;
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "df-forward-"));
  file = path.join(dir, "rules.json");
  service = serviceForFile();
  peers = [];
  session = peer();
});
afterEach(() => {
  for (const s of peers) service.dispose(s);
  fs.rmSync(dir, { recursive: true, force: true });
});
it("accepts hostnames and IPv6 but never accepts a bind override", () => {
  expect(validate({ ...rule, bind: "0.0.0.0", password: "secret" })).toEqual(rule);
  expect(validate({ ...rule, remoteHost: "::1" }).remoteHost).toBe("::1");
  for (const remoteHost of ["https://test", "a:22", "a\nb", "-abc", "127.0.0.256", "a b", ""])
    expect(() => validate({ ...rule, remoteHost })).toThrow();
  for (const value of [0, -1, 65536, 12.5, "2222", NaN]) {
    expect(() => validate({ ...rule, remotePort: value })).toThrow();
    expect(() => validate({ ...rule, localPort: value })).toThrow();
  }
});
it("restores saved rules stopped and isolates changed endpoint identities", async () => {
  const sibling = peer();
  const list = (s) => service.perform(s, { action: "list" });
  await list(sibling);
  const localPort = await port();
  const {
    rules: [r],
  } = await service.perform(session, { action: "start", save: true, rule: { ...rule, localPort } });
  expect(r.listening).toBe(true);
  expect(sibling.sender.send).toHaveBeenCalledWith(
    "ssh:forward:changed",
    expect.objectContaining({ sessionId: sibling.sessionId }),
  );
  expect((await list(sibling)).rules[0].listening).toBe(false);
  expect((await list(peer("different key"))).rules).toEqual([]);
  await expect(service.perform(sibling, { action: "remove", id: r.id })).rejects.toThrow("先停止");
  await expect(service.perform(sibling, { action: "start", id: r.id })).rejects.toThrow("占用");
  expect(service.activeCount(session)).toBe(1);
  expect(service.activeCount(sibling)).toBe(0);
  service.dispose(session);
  service = serviceForFile();
  expect((await list(sibling)).rules[0]).toMatchObject({ saved: true, listening: false, id: r.id });
  await port(localPort);
});
it("cancels a pending bind and releases the port without saving", async () => {
  const localPort = await port();
  const pending = service.perform(session, { action: "start", save: true, rule: { ...rule, localPort } });
  service.dispose(session);
  await expect(pending).rejects.toThrow();
  await new Promise((resolve) => setImmediate(resolve));
  await port(localPort);
  expect(fs.existsSync(file)).toBe(false);
});
it("releases the listener when persistence fails", async () => {
  fs.mkdirSync(file);
  const localPort = await port();
  await expect(
    service.perform(session, { action: "start", save: true, rule: { ...rule, localPort } }),
  ).rejects.toThrow("保存失败");
  expect(service.activeCount(session)).toBe(0);
  await port(localPort);
});
it("rejects stale channels even after the same rule restarts", async () => {
  const localPort = await port();
  const {
    rules: [r],
  } = await service.perform(session, { action: "start", rule: { ...rule, localPort } });
  const client = net.connect(localPort, ip);
  client.on("error", () => {});
  await once(client, "connect");
  await vi.waitFor(() => expect(session.conn.forwardOut).toHaveBeenCalledTimes(1));
  const [src, srcPort, dst, dstPort, ready] = session.conn.forwardOut.mock.calls[0];
  expect([src, srcPort, dst, dstPort]).toEqual([ip, client.localPort, rule.remoteHost, rule.remotePort]);
  await service.perform(session, { action: "stop", id: r.id });
  await service.perform(session, { action: "start", id: r.id });
  const late = new PassThrough();
  ready(null, late);
  expect(late.destroyed).toBe(true);
  expect(service.activeCount(session)).toBe(1);
  client.destroy();
  const next = peer();
  next.forwardDrafts = service.dispose(session);
  expect((await service.perform(next, { action: "list" })).rules).toEqual([
    expect.objectContaining({ listening: false, id: r.id }),
  ]);
  expect(fs.existsSync(file)).toBe(false);
  await port(localPort);
});
it("fails closed on unreadable rule storage", () => {
  fs.writeFileSync(file, "{");
  expect(() => createRuleStore(file)).toThrow("读取");
  expect(fs.readFileSync(file, "utf8")).toBe("{");
});
