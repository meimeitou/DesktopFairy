import { afterEach, expect, it, vi } from "vitest";
import { observeReactMeasures } from "./reactMeasures";

afterEach(() => vi.unstubAllGlobals());

it("drains accumulated React measures across renders without clearing app timings", () => {
  const clearMeasures = vi.fn();
  const disconnect = vi.fn();
  const observe = vi.fn();
  let deliver: (entries: unknown[]) => void;
  vi.stubGlobal("performance", { clearMeasures });
  vi.stubGlobal("PerformanceObserver", class {
    constructor(callback: (list: { getEntries: () => unknown[] }) => void) {
      deliver = (entries) => callback({ getEntries: () => entries });
    }
    observe = observe;
    disconnect = disconnect;
  });
  const stop = observeReactMeasures();
  expect(observe).toHaveBeenCalledWith({ type: "measure", buffered: true });
  const render = { name: "MessageList", detail: { devtools: { track: "Components ⚛" } } };
  const update = { name: "Update", detail: { devtools: { trackGroup: "Scheduler ⚛" } } };
  deliver!([{ name: "load" }, ...Array(511).fill(render)]);
  expect(clearMeasures).not.toHaveBeenCalled();
  deliver!([update]);
  expect(clearMeasures.mock.calls).toEqual([["MessageList"], ["Update"]]);
  stop();
  expect(disconnect).toHaveBeenCalledOnce();
});
