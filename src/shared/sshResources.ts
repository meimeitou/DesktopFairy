export type ResourceUsage = { total: number; used: number; percent: number }; // KiB
export type ResourceSnapshot = {
  sampledAt: number;
  hostname?: string;
  os: string;
  arch?: string;
  uptime: number;
  cores: number | null;
  cpu: number | null;
  load: number[] | null;
  memory: ResourceUsage | null;
  disk: ResourceUsage | null;
  network: { down: number; up: number } | null;
};
export type ResourceResult = { snapshot: ResourceSnapshot } | { error: string; unsupported?: boolean };
