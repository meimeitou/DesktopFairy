import { describe, expect, it } from "vitest";
import {
  clampSidebarWidth,
  RAIL_WIDTH,
  readSidebarWidth,
  SETTINGS_SIDEBAR_WIDTH,
  writeSidebarWidth,
} from "./sidebarWidth";

describe("sidebarWidth", () => {
  it("clamps rail and settings widths into their ranges", () => {
    expect(clampSidebarWidth(120, RAIL_WIDTH.min, RAIL_WIDTH.max, RAIL_WIDTH.default)).toBe(200);
    expect(clampSidebarWidth(500, RAIL_WIDTH.min, RAIL_WIDTH.max, RAIL_WIDTH.default)).toBe(420);
    expect(clampSidebarWidth(263.6, SETTINGS_SIDEBAR_WIDTH.min, SETTINGS_SIDEBAR_WIDTH.max, SETTINGS_SIDEBAR_WIDTH.default)).toBe(264);
    expect(clampSidebarWidth(Number.NaN, RAIL_WIDTH.min, RAIL_WIDTH.max, RAIL_WIDTH.default)).toBe(RAIL_WIDTH.default);
  });

  it("reads a stored width and falls back to the default", () => {
    const store = new Map<string, string>();
    const original = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
      },
    });
    try {
      expect(readSidebarWidth("df.rail.width", RAIL_WIDTH)).toBe(248);
      writeSidebarWidth("df.rail.width", 312);
      expect(readSidebarWidth("df.rail.width", RAIL_WIDTH)).toBe(312);
      writeSidebarWidth("df.rail.width", 90);
      expect(readSidebarWidth("df.rail.width", RAIL_WIDTH)).toBe(200);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: original });
    }
  });
});
