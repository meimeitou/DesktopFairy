export const TERMINAL_SIDEBAR_WIDTH = 240;
export const TERMINAL_SIDEBAR_COLLAPSED_WIDTH = 52;
export const TERMINAL_MIN_XTERM_WIDTH = 240;
export const TERMINAL_DRAWER_WIDTH = 372;

export function terminalDrawerShouldOverlay({
  pageWidth,
  sidebarCollapsed,
  drawerOpen,
  sidebarWidth,
}: {
  pageWidth: number;
  sidebarCollapsed: boolean;
  drawerOpen: boolean;
  sidebarWidth?: number;
}): boolean {
  if (!drawerOpen || pageWidth <= 0) return false;
  const sidebar = sidebarWidth ?? (sidebarCollapsed
    ? TERMINAL_SIDEBAR_COLLAPSED_WIDTH
    : TERMINAL_SIDEBAR_WIDTH);
  return pageWidth - sidebar - TERMINAL_DRAWER_WIDTH < TERMINAL_MIN_XTERM_WIDTH;
}

export function chatWindowWidthForLayout({
  split,
}: {
  split: boolean;
}): number {
  if (split) return 1480;
  return 0;
}
