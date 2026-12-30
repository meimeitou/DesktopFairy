export const SPLIT_PANE_MIN_PX = 240;
export const HOST_TERMINAL_SHARE = 2 / 3;
export const EVEN_SPLIT_SHARE = 0.5;

export type WorkspaceSplitPaneKind = "chat" | "terminal" | "browser" | "pi" | "host" | "project";

export function splitLayoutKey(
  leftKind: WorkspaceSplitPaneKind,
  rightKind: WorkspaceSplitPaneKind,
): string {
  return `${leftKind}|${rightKind}`;
}

export function defaultSplitLeftFraction(
  leftKind: WorkspaceSplitPaneKind,
  rightKind: WorkspaceSplitPaneKind,
): number {
  if (rightKind === "terminal" && leftKind !== "terminal") return 1 - HOST_TERMINAL_SHARE;
  if (leftKind === "terminal" && rightKind !== "terminal") return HOST_TERMINAL_SHARE;
  return EVEN_SPLIT_SHARE;
}

export function clampSplitLeftFraction(
  fraction: number,
  containerWidth: number,
  minPx = SPLIT_PANE_MIN_PX,
): number {
  if (!Number.isFinite(fraction)) return EVEN_SPLIT_SHARE;
  if (!Number.isFinite(containerWidth) || containerWidth <= minPx * 2) {
    return Math.min(0.85, Math.max(0.15, fraction));
  }
  const minFraction = minPx / containerWidth;
  return Math.min(1 - minFraction, Math.max(minFraction, fraction));
}

function storageKey(layoutKey: string) {
  return `df.workspace.split.${layoutKey}`;
}

export function readSplitLeftFraction(layoutKey: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(storageKey(layoutKey));
    if (raw == null || raw === "") return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value)) return fallback;
    return Math.min(0.85, Math.max(0.15, value));
  } catch {
    return fallback;
  }
}

export function writeSplitLeftFraction(layoutKey: string, fraction: number) {
  try {
    localStorage.setItem(storageKey(layoutKey), String(fraction));
  } catch {
    /* localStorage unavailable */
  }
}

export function clearSplitLeftFraction(layoutKey: string) {
  try {
    localStorage.removeItem(storageKey(layoutKey));
  } catch {
    /* localStorage unavailable */
  }
}
