import { describe, expect, it, vi } from "vitest";
import {
  getTerminalTools,
  registerTerminalTools,
  sidebarLayout,
  subscribeTerminalTools,
} from "./terminalToolsSidebar";

describe("terminal tools", () => {
  it("keeps the current session's controller when the previous one unmounts", () => {
    const changed = vi.fn();
    const off = subscribeTerminalTools(changed);
    const old = registerTerminalTools("a", { open: false, toggle: vi.fn() });
    const toggle = vi.fn();
    const latest = registerTerminalTools("a", { open: true, toggle });
    const other = registerTerminalTools("b", { open: false, toggle: vi.fn() });
    old();
    expect(changed).toHaveBeenCalledTimes(3);
    expect(getTerminalTools("a")?.open).toBe(true);
    getTerminalTools("a")?.toggle();
    expect(toggle).toHaveBeenCalledOnce();
    expect(getTerminalTools("b")?.open).toBe(false);
    off();
    other();
    latest();
    expect(getTerminalTools("a")).toBeUndefined();
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it.each([
    [190, 320, false, 190],
    [609, 320, false, 320],
    [610, 320, true, 270],
    [720, 480, true, 380],
    [990, 900, true, 480],
    [990, 100, true, 260],
  ] as const)("reserves shell space at %i px with requested width %i", (space, preferred, docked, width) => {
    expect(sidebarLayout(space, preferred)).toEqual({ docked, width });
  });
});
