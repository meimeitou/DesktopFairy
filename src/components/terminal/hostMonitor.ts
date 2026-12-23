import type { ResourceResult } from "../../shared/sshResources";

// One timer per visible SSH pane. A change of interval never overlaps a read.
export function monitorHost(
  read: () => Promise<ResourceResult>,
  publish: (data: ResourceResult | undefined, loading: boolean) => void,
) {
  let expanded = false;
  let pending = false;
  let stopped = false;
  let failures = 0;
  let warmup = false;
  let last: ResourceResult | undefined;
  let lastRead = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    clearTimeout(timer);
    if (stopped || pending || !last || ("unsupported" in last && last.unsupported)) return;
    const interval = failures ? Math.min(60000, 15000 * 2 ** (failures - 1)) : expanded ? 3000 : 10000;
    timer = setTimeout(refresh, Math.max(0, lastRead + (warmup ? 1000 : interval) - Date.now()));
  }
  async function refresh() {
    if (stopped || pending) return;
    clearTimeout(timer);
    pending = true;
    warmup = !last || "error" in last;
    publish(last, true);
    try {
      last = await read();
    } catch {
      last = { error: "主机资源暂不可用" };
    }
    lastRead = Date.now();
    pending = false;
    if (stopped) return;
    warmup = warmup && "snapshot" in last && last.snapshot.cpu === null;
    failures = "error" in last ? failures + 1 : 0;
    publish(last, false);
    schedule();
  }
  return {
    refresh,
    expand(value: boolean) {
      expanded = value;
      schedule();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
