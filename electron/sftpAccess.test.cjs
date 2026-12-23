const { EventEmitter } = require("node:events");
const { change, acquire, requireGrant } = require("./sftpAccess.cjs");
const { active, dispose } = require("./sftpTransferService.cjs");

const version = Buffer.from([0, 0, 0, 5, 2, 0, 0, 0, 3]);
function session() {
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() });
  const channels = [];
  const conn = {
    exec: vi.fn((cmd, cb) => {
      const ch = Object.assign(new EventEmitter(), {
        cmd,
        stderr: new EventEmitter(),
        close: vi.fn(),
        write: vi.fn(),
      });
      channels.push(ch);
      cb(null, ch);
    }),
  };
  const s = { sender, conn, sessionId: "test", files: { picks: new Map(), jobs: [] } };
  const act = (action, extra = {}, confirm = async () => true) =>
    change(s, { action, ...extra }, confirm, active);
  const open = async () => {
    const result = act("start");
    await Promise.resolve();
    channels.at(-1).emit("data", version);
    return (await result).grant;
  };
  return { s, channels, act, open };
}
afterEach(() => vi.useRealTimers());

it("does not execute anything on cancel, disconnect while confirming or during a transfer", async () => {
  const { s, act } = session();
  await act("start", {}, async () => false);
  s.files.jobs.push({ info: { status: "conflict" } });
  await expect(act("start")).rejects.toThrow("操作");
  s.files.jobs = [];
  await expect(
    act("start", {}, async () => {
      dispose(s);
      return true;
    }),
  ).rejects.toThrow("失效");
  expect(s.conn.exec).not.toHaveBeenCalled();
});

it("only accepts the exact live grant, leaves unprivileged calls alone and never revives it", async () => {
  const { s, channels, act, open } = session();
  const grant = await open();
  expect(acquire(s, undefined)).toBeUndefined();
  expect(() => acquire(session().s, grant)).toThrow("已结束");
  expect(() => acquire(s, grant + "x")).toThrow("已结束");
  const lease = acquire(s, grant);
  await expect(act("stop", { grant })).rejects.toThrow("完成");
  lease.release();
  await act("stop", { grant });
  expect(channels[0].close).toHaveBeenCalledOnce();
  const next = await open();
  expect(next).not.toEqual(grant);
  await act("stop", { grant });
  expect(() => acquire(s, grant)).toThrow("已结束");
  expect(requireGrant(s, next)).toBeTruthy();
  dispose(s);
  expect(channels[1].close).toHaveBeenCalledOnce();
  expect(s.sender.listenerCount("did-navigate")).toBe(0);
});

it("waits for a split, unique sudo prompt and never places the password or a path in the command", async () => {
  const { s, channels, act } = session();
  const result = act("start", { path: "/tmp/injected" });
  await Promise.resolve();
  const first = channels[0];
  expect(first.cmd).toContain("sudo -k -n -u root");
  expect(first.cmd).not.toContain("injected");
  first.stderr.emit("data", "sudo: a password is required");
  first.emit("close", 1);
  const grant = (await result).challenge;
  expect(() => acquire(s, grant)).toThrow();
  await expect(act("password", { password: "secret", grant: "wrong" })).rejects.toThrow("失效");
  const login = act("password", { password: "secret", grant });
  const ch = channels[1];
  expect(ch.cmd).not.toContain("secret");
  const prompt = ch.cmd.match(/-p (DF_SFTP_[a-f0-9-]+)/)[1];
  ch.stderr.emit("data", prompt.slice(0, 10));
  expect(ch.write).not.toHaveBeenCalled();
  ch.stderr.emit("data", prompt.slice(10));
  expect(ch.write.mock.calls[0][0]).toBe("secret\n");
  ch.stderr.emit("data", prompt);
  await expect(login).rejects.toThrow("密码错误");
  expect(ch.write.mock.calls.filter(([data]) => typeof data === "string")).toHaveLength(1);
  expect(s.files.access).toBeUndefined();
  expect(s.sender.send).not.toHaveBeenCalled();
});

it("does not keep waiting for a password forever", async () => {
  vi.useFakeTimers();
  const { s, channels, act } = session();
  const result = act("start");
  await Promise.resolve();
  channels[0].stderr.emit("data", "sudo: a password is required");
  channels[0].emit("close", 1);
  const grant = (await result).challenge;
  vi.advanceTimersByTime(61000);
  await expect(act("password", { grant, password: "late" })).rejects.toThrow("失效");
  expect(s.sender.send).toHaveBeenCalledWith("sftp:revoked", expect.objectContaining({ grant }));
  expect(channels).toHaveLength(1);
});

it("expires after five idle minutes but not during an in-flight operation", async () => {
  vi.useFakeTimers();
  const { s, open, channels } = session();
  const grant = await open();
  const a = acquire(s, grant),
    b = acquire(s, grant);
  a.release();
  vi.advanceTimersByTime(320000);
  expect(requireGrant(s, grant)).toBeTruthy();
  b.release();
  vi.advanceTimersByTime(299999);
  expect(requireGrant(s, grant)).toBeTruthy();
  vi.advanceTimersByTime(1);
  expect(() => acquire(s, grant)).toThrow("已结束");
  expect(channels[0].close).toHaveBeenCalledOnce();
});

it.each(["did-navigate", "render-process-gone", "destroyed", "close"])(
  "revokes on %s and discards privileged retries",
  async (event) => {
    const { s, open, channels } = session();
    const grant = await open();
    const abort = new AbortController();
    s.files.jobs.push(
      { grant, abort, info: { status: "running" } },
      { grant, info: { status: "conflict" } },
      { info: { status: "failed" } },
    );
    if (event === "close") channels[0].emit("close", 1);
    else s.sender.emit(event);
    expect(abort.signal.aborted).toBe(true);
    expect(() => acquire(s, grant)).toThrow();
    expect(dispose(s)).toHaveLength(1);
  },
);

it("fails closed on invalid SFTP data without echoing remote output or falling back", async () => {
  const { s, channels, act } = session();
  const login = act("start");
  await Promise.resolve();
  channels[0].emit("data", Buffer.from("not an SFTP server"));
  await expect(login).rejects.toThrow("无法建立管理员 SFTP");
  expect(s.files.access).toBeUndefined();
  expect(channels[0].close).toHaveBeenCalledOnce();
});
