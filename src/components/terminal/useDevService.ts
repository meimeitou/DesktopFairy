import { useState, useEffect } from "react";
import type { DevService } from "../../shared/terminalDiagnosis";
import type { TerminalBlocks } from "./terminalBlocks";

const api = window.electronAPI;

export function useDevService(blocks: TerminalBlocks, enabled: boolean) {
  const { tabId, sessionId, state } = blocks;
  const [service, setService] = useState<DevService>();
  const current = state?.current;
  const running = !!current;
  const id = enabled && !state?.incident?.muted && !blocks.selected && (
    state?.activity === "running" && current?.source === "user" ? current.commandId :
    state?.activity === "ready" && (state.incident?.category === "端口占用" || state.latest?.exitCode === 0)
      ? state.latest?.commandId : undefined);
  useEffect(() => {
    if (!id) return;
    let alive = true, retries = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const info = await api.invoke("terminal:command:service", { tabId, sessionId, commandId: id, action: "inspect" });
        if (!alive) return;
        if (info?.kind === "starting" && ++retries < 20) timer = setTimeout(load, 1000);
        else setService(info);
      } catch { /* The session may have disconnected. */ }
    }
    timer = setTimeout(load, running ? 600 : 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [tabId, sessionId, id, running]);
  return service && service.commandId === id && service.kind !== "starting" ? service : undefined;
}
