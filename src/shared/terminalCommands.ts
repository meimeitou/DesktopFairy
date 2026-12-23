export interface CommandItem {
  id?: string;
  commandId?: string;
  name?: string;
  command: string;
  source?: "user" | "agent";
  label: string;
  time: number;
  exitCode?: number;
  count?: number;
  favorite?: boolean;
  star?: string;
  foreign: boolean;
  global: boolean;
  blocked?: boolean;
}
export interface CommandPage {
  target: string;
  enabled: boolean;
  error?: string;
  epoch: number;
  rows: CommandItem[];
  total: number;
}
export type CommandOperation =
  | { action: "list"; query: string; all: boolean; favorites: boolean; offset: number }
  | { action: "favorite"; id?: string; name: string; command: string; global: boolean }
  | { action: "configure"; enabled: boolean }
  | { action: "remove"; id?: string; commandId?: string }
  | { action: "clear"; all: boolean };
