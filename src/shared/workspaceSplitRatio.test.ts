import { describe, expect, it } from "vitest";
import {
  clampSplitLeftFraction,
  defaultSplitLeftFraction,
  readSplitLeftFraction,
  splitLayoutKey,
  writeSplitLeftFraction,
} from "./workspaceSplitRatio";

describe("workspaceSplitRatio", () => {
  it("gives the terminal two thirds of a host split", () => {
    expect(defaultSplitLeftFraction("chat", "terminal")).toBeCloseTo(1 / 3);
    expect(defaultSplitLeftFraction("terminal", "chat")).toBeCloseTo(2 / 3);
    expect(defaultSplitLeftFraction("chat", "browser")).toBe(0.5);
    expect(defaultSplitLeftFraction("terminal", "terminal")).toBe(0.5);
  });

  it("keeps both panes at least the minimum width", () => {
    expect(clampSplitLeftFraction(0.1, 900)).toBeCloseTo(240 / 900);
    expect(clampSplitLeftFraction(0.95, 900)).toBeCloseTo(1 - 240 / 900);
    expect(clampSplitLeftFraction(1 / 3, 900)).toBeCloseTo(1 / 3);
  });

  it("reads a stored fraction and falls back when missing", () => {
    const store = new Map<string, string>();
    const original = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
        removeItem: (key: string) => { store.delete(key); },
      },
    });
    try {
      const key = splitLayoutKey("chat", "terminal");
      expect(readSplitLeftFraction(key, 1 / 3)).toBeCloseTo(1 / 3);
      writeSplitLeftFraction(key, 0.4);
      expect(readSplitLeftFraction(key, 1 / 3)).toBe(0.4);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: original });
    }
  });
});
