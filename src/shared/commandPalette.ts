export type CommandKind = "topic" | "terminal" | "settings" | "knowledge" | "view" | "browser";

export interface CommandItem {
  id: string;
  kind: CommandKind;
  title: string;
  detail?: string;
}

export function filterCommands(items: CommandItem[], query: string): CommandItem[] {
  const needle = query.trim().toLowerCase();
  const matched = needle
    ? items.filter((item) => `${item.title} ${item.detail || ""}`.toLowerCase().includes(needle))
    : items;
  return matched.slice(0, needle ? 20 : 24);
}
