import { useSyncExternalStore } from "react";
import { warning } from "@cherrystudio/ui";

export type Scope = "global" | "agent" | "project" | "host";
export type Target = { id: string; name: string };
export type MemoryDraft = { text: string; scope: Scope; target: string; label: string };
export type MemoryRequest = MemoryDraft & { host?: Target; agentId: string; topicId?: string };
export type Memory = MemoryDraft & { id: string; updated: number; from: string; author?: Target; removed: boolean };
export type MemoryData = {
  enabled: boolean;
  items: Memory[];
  agents: Target[];
  projects: Target[];
  hosts: Target[];
  bindings: { topicId: string; projectId: string }[];
  policy: { allowGlobal: boolean; confirm: boolean; localDefault: "agent" | "global"; hostDefault: "agent" | "global" | "host" };
};

let data: MemoryData | undefined;
let sequence = 0;
const subscribers = new Set<() => void>();
let disconnect: (() => void) | undefined;

export async function memoryAction(action: "read" | "save" | "delete" | "restore" | "policy" | "project" | "bind", value?: object) {
  const revision = ++sequence;
  try {
    const result = await window.electronAPI.invoke("pi:memory", action, value) as MemoryData;
    if (revision === sequence) {
      data = result;
      subscribers.forEach(fn => fn());
    }
    return result;
  } catch (error) {
    warning(String(error));
  }
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1 && window.electronAPI?.invoke) {
    const refresh = () => { void memoryAction("read"); };
    const stopMemory = window.electronAPI.onPiMemoryUpdated?.(refresh);
    const stopSettings = window.electronAPI.onSettingsUpdated?.(refresh);
    disconnect = () => { stopMemory?.(); stopSettings?.(); };
    refresh();
  }
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) disconnect?.();
  };
}

const snapshot = () => data;
const inactive = () => () => {};
export function useMemory(active = true) {
  return useSyncExternalStore(active ? subscribe : inactive, snapshot, snapshot);
}

export function matchesScope(item: Memory, agent: string, host: string, project: string, allowGlobal: boolean) {
  if (item.removed) return false;
  return item.scope === "global" ? !host || allowGlobal : !!item.target && item.target === { agent, host, project }[item.scope];
}

type Reference = { topicId?: string; agentId?: string; hostId?: string; host?: string | Target };

// Older references only carry a host name. They still obey the global-read
// switch, but a display name can never grant access to a specific host.
export function visibleReferences(data: MemoryData | undefined, ids: string[], ref: Reference) {
  if (!data?.enabled || !Array.isArray(ids) || !ids.length) return [];
  const project = data.bindings.find(b => b.topicId === ref.topicId)?.projectId;
  const hostId = ref.hostId ?? (typeof ref.host === "object" ? ref.host?.id : undefined);
  const host = hostId && data.hosts.some(h => h.id === hostId) ? hostId
    : hostId || ref.host != null ? "unknown" : "";
  return data.items.filter(item => ids.includes(item.id) &&
    matchesScope(item, ref.agentId ?? "", host, project ?? "", data.policy.allowGlobal));
}
