import { canOpenTerminal } from "../../shared/terminalSupport";
import { Button } from "@cherrystudio/ui";
import { SquareTerminal } from "lucide-react";

import type { SshRecentEntry } from "../../shared/terminalSettings";

function describeHost(h: { user: string; host: string; port: number }): string {
  return h.port === 22 ? `${h.user}@${h.host}` : `${h.user}@${h.host}:${h.port}`;
}

export default function TerminalEmptyState({
  recent,
  onOpenLocal,
  onOpenSsh,
  onOpenRecent,
}: {
  recent: SshRecentEntry[];
  onOpenLocal: () => void;
  onOpenSsh: (anchor: HTMLElement) => void;
  onOpenRecent: (entry: SshRecentEntry) => void;
}) {
  return (
    <div className="terminal-empty">
      <div className="terminal-empty-inner">
        <div className="terminal-empty-hero">
          <SquareTerminal size={52} className={"terminal-empty-mark"} />
          <Button variant="ghost" className="terminal-empty-local" autoFocus onClick={event => canOpenTerminal() ? onOpenLocal() : onOpenSsh(event.currentTarget)}>
            <span className="terminal-empty-cursor" aria-hidden="true" />
            {canOpenTerminal() ? "打开本地终端" : "连接 SSH 主机"}
          </Button>
        </div>
        {recent.length > 0 && (
          <div className="terminal-empty-recent">
            <div className="terminal-empty-recent-label">最近连接</div>
            {recent.map((entry) => (
              <Button variant="ghost" key={`${entry.host.id}-${entry.connectedAt}`} className="terminal-empty-recent-item" onClick={() => onOpenRecent(entry)}>
                <span className="terminal-empty-recent-name">{entry.host.name}</span>
                <span className="terminal-empty-recent-detail">
                  {describeHost(entry.host)}
                </span>
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
