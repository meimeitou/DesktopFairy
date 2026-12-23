export interface ForwardRule {
  name: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
}
export interface ForwardRow extends ForwardRule {
  id: string;
  saved?: boolean;
  listening: boolean;
  error: string;
}
export interface ForwardSnapshot {
  tabId: string;
  sessionId: string;
  host: string;
  revision: number;
  rules: ForwardRow[];
}
export type ForwardRequest = { tabId: string; sessionId: string } & (
  | { action: "list" }
  | { action: "start"; rule: ForwardRule; save: boolean }
  | { action: "start" | "stop" | "remove" | "open"; id: string }
);
