export interface WorkspaceStatus {
  modelName: string;
  contextLabel: string;
  runningTools: number;
  terminalCount: number;
  character: "idle" | "listening" | "thinking" | "done";
}

const listeners = new Set<(status: WorkspaceStatus) => void>();

let current: WorkspaceStatus = {
  modelName: "",
  contextLabel: "",
  runningTools: 0,
  terminalCount: 0,
  character: "idle",
};

export function getWorkspaceStatus(): WorkspaceStatus {
  return current;
}

export function publishWorkspaceStatus(patch: Partial<WorkspaceStatus>) {
  current = { ...current, ...patch };
  for (const listener of listeners) listener(current);
}

export function subscribeWorkspaceStatus(listener: (status: WorkspaceStatus) => void) {
  listeners.add(listener);
  listener(current);
  return () => {
    listeners.delete(listener);
  };
}
