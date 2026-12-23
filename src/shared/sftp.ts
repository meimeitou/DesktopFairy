export type PickFiles = { token: string; items: { dir?: boolean; name: string; size: number }[] };
export type Folder = {
  folder: string;
  host: string;
  entries: { mtime?: number; name: string; size: number; dir: boolean }[];
};
export type Job = {
  elevated?: boolean;
  folder?: boolean;
  noReplace?: boolean;
  scanning?: boolean;
  host: string;
  id: string;
  direction: "upload" | "download";
  remotePath: string;
  fileName: string;
  total: number;
  bytes: number;
  speed: number;
  existing?: number;
  status: "queued" | "running" | "conflict" | "publishing" | "completed" | "failed" | "cancelled";
  error?: string;
};

// Only tab ids are shared. Text stays inside the mounted SSH pane.
export const remoteDrafts = new Set<string>();
