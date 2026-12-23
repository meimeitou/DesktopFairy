const { EventEmitter } = require("node:events");
const { parse, sample, stop, command } = require("./sshResources.cjs");
const { prepare, claim } = require("./ai/terminalDiagnosis.cjs");

const source = `banner
DF_RESOURCES_1
host dev
arch aarch64
os "Fedora Linux"
cpu 100 0 50 100 20 0 0 0
cores 4
MemTotal: 10000
MemAvailable: 3000
disk 20000 10000 55%
load 0.2 0.3 0.4
uptime 100
net 1000 5000
DF_RESOURCES_END
`;
const later = source
  .replace("100 0 50 100 20", "120 0 60 160 30")
  .replace("uptime 100", "uptime 102")
  .replace("1000 5000", "3000 6000");
function channel() {
  return Object.assign(new EventEmitter(), { stderr: new EventEmitter(), close: vi.fn() });
}
afterEach(() => vi.useRealTimers());
it("uses MemAvailable, df percentage and monotonic deltas excluding idle and iowait", () => {
  const first = parse(source);
  expect(first.snapshot).toMatchObject({
    cpu: null,
    network: null,
    cores: 4,
    load: [0.2, 0.3, 0.4],
    os: "Fedora Linux",
    memory: { used: 7000, percent: 70 },
    disk: { used: 10000, percent: 55 },
  });
  expect(parse(later, first.counters).snapshot).toMatchObject({ cpu: 30, network: { down: 1000, up: 500 } });
  for (const text of [
    source,
    later.replace("102", "90"),
    later.replace("102", "150"),
    later.replace("120 ", "10 ").replace("3000 6000", "100 10"),
  ]) {
    expect(parse(text, first.counters).snapshot).toMatchObject({ cpu: null, network: null });
  }
});
it("rejects incomplete samples and keeps missing optional values unknown", () => {
  expect(parse("DF_RESOURCES_UNSUPPORTED\n")).toEqual({ unsupported: true });
  for (const text of [
    source.slice(0, -5),
    source.replace("uptime 100", "uptime "),
    source.replace("cpu 100", "cpu NaN"),
  ])
    expect(() => parse(text)).toThrow();
  expect(
    parse(source.replace("3000", "").replace("55%", "110%").replace("0.2", "-1")).snapshot,
  ).toMatchObject({ memory: null, disk: null, load: null });
});
it("shares one channel, supports split packets and releases session data on stop", async () => {
  const ch = channel();
  const session = { conn: { exec: vi.fn((_, cb) => cb(null, ch)) } };
  const result = sample(session);
  expect(sample(session)).toBe(result);
  expect(session.conn.exec).toHaveBeenCalledExactlyOnceWith(command, expect.any(Function));
  ch.emit("data", Buffer.from(source.slice(0, 100)));
  ch.emit("data", Buffer.from(source.slice(100)));
  ch.emit("close", 0);
  expect((await result).snapshot.hostname).toBe("dev");
  stop(session);
  expect(session.resources).toBeUndefined();
});
it("ignores late channels after timeout or cancellation", async () => {
  vi.useFakeTimers();
  for (const cancel of [true, false]) {
    const session = { conn: { exec: vi.fn() } };
    const result = sample(session);
    if (cancel) stop(session);
    else vi.advanceTimersByTime(5000);
    expect((await result).error).toMatch(cancel ? /暂停/ : /超时/);
    const ch = channel();
    session.conn.exec.mock.calls[0][1](null, ch);
    expect(ch.close).toHaveBeenCalledOnce();
    expect(session.resources?.snapshot).toBeUndefined();
  }
});
it("limits stdout and stderr, clears stale results and leaves SSH connected", async () => {
  for (const error of [false, true]) {
    const ch = channel();
    const session = { conn: { exec: (_, cb) => cb(null, ch) }, resources: parse(source) };
    const result = sample(session);
    (error ? ch.stderr : ch).emit("data", Buffer.alloc(8193));
    expect((await result).error).toBeTruthy();
    expect(ch.close).toHaveBeenCalledOnce();
    expect(session.resources.snapshot).toBeUndefined();
  }
});
it("freezes the trusted sample for the bound topic and rejects expired references", () => {
  const sampledAt = Date.now();
  const session = { resources: parse(source, undefined, sampledAt) };
  const draft = () =>
    prepare(session, { topicId: "t", source: { kind: "resources", sampledAt, text: "forged" } });
  const item = draft();
  session.resources = parse(
    later.replace("host dev", "host changed"),
    session.resources.counters,
    sampledAt + 1,
  );
  expect(draft).toThrow(/快照/);
  expect(() => claim(session, "other", item)).toThrow();
  const text = claim(session, "t", item);
  expect(text).toContain("dev");
  expect(text).not.toMatch(/forged|changed/);
  session.resources = parse(source, undefined, sampledAt);
  vi.useFakeTimers();
  vi.setSystemTime(sampledAt + 30001);
  expect(draft).toThrow(/快照/);
});
