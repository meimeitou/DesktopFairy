export const RAIL_WIDTH = {
  min: 200,
  max: 420,
  default: 248,
} as const;

export const SETTINGS_SIDEBAR_WIDTH = {
  min: 200,
  max: 400,
  default: 288,
} as const;

export const RAIL_WIDTH_KEY = "df.rail.width";
export const SETTINGS_SIDEBAR_WIDTH_KEY = "df.settings.sidebar.width";

export function clampSidebarWidth(
  value: number,
  min: number,
  max: number,
  fallback = min,
): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function readSidebarWidth(
  key: string,
  spec: { min: number; max: number; default: number },
): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null || raw === "") return spec.default;
    return clampSidebarWidth(Number(raw), spec.min, spec.max, spec.default);
  } catch {
    return spec.default;
  }
}

export function writeSidebarWidth(key: string, width: number) {
  try {
    localStorage.setItem(key, String(width));
  } catch {
    /* localStorage unavailable */
  }
}
