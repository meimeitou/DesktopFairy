import type { SshHost } from "./terminalSettings";
import type { SidebarGroup } from "../components/terminal/terminalSidebarGroups";

export interface HostRailGroup extends SidebarGroup {
  hostId?: string;
}

function sessionItems(group: SidebarGroup | undefined) {
  return (group?.items ?? []).filter((item) => item.kind !== "host-chat" && (item.tabId || item.boundTabId));
}

/** 左栏主机区合并已打开终端和可离线查看的绑定对话。 */
export function mergeHostRailGroups(groups: SidebarGroup[], sshHosts: SshHost[]): HostRailGroup[] {
  const byKey = new Map(groups.map((group) => [group.key, group]));
  const merged: HostRailGroup[] = [];
  const local = byKey.get("local");
  const localItems = sessionItems(local);
  if (localItems.length > 0) {
    merged.push({
      ...(local ?? {
        key: "local",
        kind: "local" as const,
        label: "本机",
        meta: "",
        lastAt: 0,
      }),
      items: localItems,
    });
  }
  for (const host of sshHosts) {
    const key = `host:${host.id}`;
    const existing = byKey.get(key);
    const items = sessionItems(existing);
    if (items.length === 0) continue;
    merged.push({
      ...(existing ?? {
        key,
        kind: "host" as const,
        hostId: host.id,
        label: host.name || host.host,
        meta: host.port === 22 ? `${host.user}@${host.host}` : `${host.user}@${host.host}:${host.port}`,
        lastAt: 0,
      }),
      items,
    });
    byKey.delete(key);
  }
  for (const group of groups) {
    if (group.kind === "quick" || (group.kind === "host" && !sshHosts.some((host) => `host:${host.id}` === group.key))) {
      const items = sessionItems(group);
      if (items.length === 0) continue;
      merged.push({ ...group, items });
    }
  }
  return merged;
}

export function railMatches(query: string, ...parts: Array<string | undefined>) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return parts.some((part) => (part || "").toLowerCase().includes(needle));
}

export function agentRailPreview(topics: Array<{ name?: string }>) {
  if (topics.length === 0) return "还没有对话";
  const named = topics.find((topic) => topic.name?.trim());
  return named?.name?.trim() || "新对话";
}
