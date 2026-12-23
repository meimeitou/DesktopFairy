const sessions = new Map<string, string>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function setTerminalSession(tabId: string, sessionId: string | null, expectedSessionId?: string) {
  if (expectedSessionId && sessions.get(tabId) !== expectedSessionId) return;
  if (!tabId) return;
  if (!sessionId) {
    if (!sessions.has(tabId)) return;
    sessions.delete(tabId);
    emit();
    return;
  }
  if (sessions.get(tabId) === sessionId) return;
  sessions.set(tabId, sessionId);
  emit();
}

export function getTerminalSessionId(tabId: string | undefined) {
  if (!tabId) return undefined;
  return sessions.get(tabId);
}

export function subscribeTerminalSessions(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function waitForTerminalSession(tabId: string, timeoutMs = 12000) {
  const current = getTerminalSessionId(tabId);
  if (current) return Promise.resolve(current);
  return new Promise<string | undefined>((resolve) => {
    const timer = setTimeout(() => {
      stop();
      resolve(getTerminalSessionId(tabId));
    }, timeoutMs);
    const stop = subscribeTerminalSessions(() => {
      const sessionId = getTerminalSessionId(tabId);
      if (!sessionId) return;
      clearTimeout(timer);
      stop();
      resolve(sessionId);
    });
  });
}

export function resetTerminalSessions() {
  if (sessions.size === 0) return;
  sessions.clear();
  emit();
}
