// Keep the original Mac typography, including spacing in compact menus.
export function shortcutLabel(mac: string, windows?: string) {
  if (typeof window === "undefined" || !window.electronAPI?.isWindows) return mac;
  return windows ?? (mac.includes("⇧") ? "Ctrl+Shift+" : "Ctrl+") + mac.slice(-1);
}

type TerminalKey = Pick<KeyboardEvent, "type" | "key" | "code" | "ctrlKey" | "shiftKey" | "metaKey" | "altKey" | "isComposing" | "keyCode">;

// Ctrl+F, Ctrl+I and Ctrl+H are shell input. Only shifted chords operate on the terminal UI.
export function windowsTerminalKey(event: TerminalKey, hasSelection: boolean) {
  if (event.type !== "keydown" || !event.ctrlKey || event.metaKey || event.altKey ||
      event.isComposing || event.keyCode === 229) return;
  const key = event.key.toLowerCase();
  if (key === "v") return "paste";
  if (key === "c" && (event.shiftKey || hasSelection)) return "copy";
  if (event.shiftKey) {
    if (event.code === "KeyF") return "search";
    if (event.code === "KeyH") return "history";
    if (event.code === "KeyI") return "assist";
  } else if (/^[a-z]$/.test(key)) {
    // In particular Ctrl+W/R/K must reach readline without closing/renaming the tab or opening the palette.
    return "shell";
  }
}
