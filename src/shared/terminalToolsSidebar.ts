export type ToolsPage = "files" | "history" | "forward";
export type LocalEntry = { name: string; path: string; directory: boolean; link: boolean };
export type LocalFolder = { folder: string; parent: string; entries: LocalEntry[] };

// A mounted command bar owns its session. The title bar only sees its toggle.
type Controller = { show?: (page: ToolsPage) => void; open: boolean; toggle: () => void };
const tools = new Map<string, Controller>();
const listeners = new Set<() => void>();
export const getTerminalTools = (tabId?: string) => (tabId ? tools.get(tabId) : undefined);
export function subscribeTerminalTools(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function registerTerminalTools(tabId: string, controller: Controller) {
  tools.set(tabId, controller);
  listeners.forEach((fn) => fn());
  return () => {
    if (tools.get(tabId) !== controller) return;
    tools.delete(tabId);
    listeners.forEach((fn) => fn());
  };
}

export function sidebarLayout(space: number, width: number) {
  const docked = space >= 610;
  return { docked, width: Math.min(Math.max(260, width), 480, docked ? space - 340 : space) };
}
