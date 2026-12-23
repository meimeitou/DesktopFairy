import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { monitorHost } from "./hostMonitor";
import type { ResourceResult } from "../../shared/sshResources";

const ok: ResourceResult = {
  snapshot: {
    sampledAt: 1,
    os: "Linux",
    uptime: 1,
    cores: 4,
    cpu: null,
    load: null,
    network: null,
    memory: null,
    disk: null,
  },
};
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
it("warms up once, reschedules on expand and collapse and stops", async () => {
  const read = vi.fn(async () => ok);
  const monitor = monitorHost(read, vi.fn());
  await monitor.refresh();
  await vi.advanceTimersByTimeAsync(10999);
  expect(read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  monitor.expand(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(read).toHaveBeenCalledTimes(4);
  monitor.expand(false);
  await vi.advanceTimersByTimeAsync(9999);
  expect(read).toHaveBeenCalledTimes(4);
  monitor.stop();
  expect(vi.getTimerCount()).toBe(0);
});
it("never overlaps slow reads or publishes a cancelled result", async () => {
  let finish: (result: ResourceResult) => void;
  const read = vi.fn(
    () =>
      new Promise<ResourceResult>((resolve) => {
        finish = resolve;
      }),
  );
  const publish = vi.fn();
  const monitor = monitorHost(read, publish);
  const pending = monitor.refresh();
  monitor.expand(true);
  await vi.advanceTimersByTimeAsync(15000);
  await monitor.refresh();
  expect(read).toHaveBeenCalledOnce();
  monitor.stop();
  finish(ok);
  await pending;
  expect(publish).toHaveBeenCalledExactlyOnceWith(undefined, true);
  expect(vi.getTimerCount()).toBe(0);
});
it("backs off, stops on unsupported hosts and permits manual recovery", async () => {
  const read = vi
    .fn<() => Promise<ResourceResult>>()
    .mockRejectedValueOnce(Error())
    .mockResolvedValue({ error: "offline" });
  const monitor = monitorHost(read, vi.fn());
  await monitor.refresh();
  for (const delay of [15000, 30000, 60000, 60000]) {
    const calls = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(read).toHaveBeenCalledTimes(calls);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(calls + 1);
  }
  read.mockResolvedValueOnce({ error: "unsupported", unsupported: true });
  await monitor.refresh();
  monitor.expand(true);
  expect(vi.getTimerCount()).toBe(0);
  read.mockResolvedValue(ok);
  await monitor.refresh();
  expect(vi.getTimerCount()).toBe(1);
  monitor.stop();
});
