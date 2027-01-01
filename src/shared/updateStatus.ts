export type UpdatePhase = "idle" | "available" | "downloading" | "installing" | "error";

export interface UpdateStatus {
  available: boolean;
  phase: UpdatePhase;
  currentVersion: string;
  version?: string;
  progress?: number;
  error?: string;
  packaged: boolean;
  manual?: boolean;
}
