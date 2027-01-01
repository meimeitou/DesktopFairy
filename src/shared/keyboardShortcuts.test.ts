import { afterEach, describe, expect, it, vi } from "vitest";
import { shortcutLabel, windowsTerminalKey } from "./keyboardShortcuts";

afterEach(() => vi.unstubAllGlobals());

function press(key: string, modifiers = {}, selection = false) {
  return windowsTerminalKey({
    type: "keydown", ctrlKey: true, altKey: false, metaKey: false, shiftKey: false,
    isComposing: false, keyCode: 0, code: "Key" + key.toUpperCase(), key, ...modifiers,
  }, selection);
}

describe("Windows SSH keyboard routing", () => {
  it("leaves readline, job control and editor keystrokes in the remote shell", () => {
    for (const letter of "abcfhikrtwxz") expect(press(letter), letter).toBe("shell");
  });

  it("copies a selection, preserves SIGINT and handles paste just once", () => {
    expect(press("c", {}, true)).toBe("copy");
    expect(press("c")).toBe("shell");
    expect(press("C", { shiftKey: true })).toBe("copy");
    expect(press("v")).toBe("paste");
    expect(press("V", { shiftKey: true })).toBe("paste");
    expect(press("v", { type: "keyup" })).toBeUndefined();
  });

  it("reserves shifted UI shortcuts without swallowing AltGr, IME input or workspace restore", () => {
    expect(press("F", { shiftKey: true })).toBe("search");
    expect(press("H", { shiftKey: true })).toBe("history");
    expect(press("I", { shiftKey: true })).toBe("assist");
    expect(press("T", { shiftKey: true })).toBeUndefined();
    for (const state of [{ altKey: true }, { metaKey: true }, { ctrlKey: false }, { isComposing: true }, { keyCode: 229 }]) {
      expect(press("v", state)).toBeUndefined();
    }
  });

  it("keeps the Mac labels intact and displays the Windows shortcuts in their own context", () => {
    vi.stubGlobal("window", { electronAPI: { isWindows: false } });
    expect(shortcutLabel("⌘ F", "Ctrl+Shift+F")).toBe("⌘ F");
    expect(shortcutLabel("⇧⌘T")).toBe("⇧⌘T");
    vi.stubGlobal("window", { electronAPI: { isWindows: true } });
    expect(shortcutLabel("⇧⌘T")).toBe("Ctrl+Shift+T");
    expect(shortcutLabel("⌘⇧H")).toBe("Ctrl+Shift+H");
    expect(shortcutLabel("⌘S")).toBe("Ctrl+S");
    expect(shortcutLabel("⌘ F", "Ctrl+Shift+F")).toBe("Ctrl+Shift+F");
  });
});
