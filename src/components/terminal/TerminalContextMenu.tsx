import { Search, Share2, Stethoscope } from "lucide-react";

import { useTerminalMenu } from "./useTerminalMenu";
import type { SshCredential } from "../../shared/settings";

interface Props {
  x: number;
  y: number;
  credentials: SshCredential[];
  onDiagnose: () => void;
  onSearch: () => void;
  onFillPassword: (cred: SshCredential) => void;
  onClose: () => void;
  focusTerminal: () => void;
}

export default function TerminalContextMenu({
  x,
  y,
  credentials,
  onDiagnose,
  onSearch,
  onFillPassword,
  onClose,
  focusTerminal,
}: Props) {
  const menuRef = useTerminalMenu({ x, y }, onClose, focusTerminal);
  const fillable = credentials.filter((c) => c.password);

  return (
    <div ref={menuRef} className="terminal-context-menu">
      <button
        type="button"
        className="terminal-context-menu-item"
        onClick={() => {
          onDiagnose();
          onClose();
        }}
      >
        <Stethoscope size={13} />
        排查当前屏幕
      </button>
      <button
        type="button"
        className="terminal-context-menu-item"
        onClick={() => {
          onSearch();
          onClose();
        }}
      >
        <Search size={13} />
        <span>搜索</span>
      </button>
      {!!fillable.length && (
        <>
          <div className="terminal-context-menu-divider" />
          <div className="terminal-context-menu-item terminal-context-menu-item--has-sub">
            <Share2 size={13} />
            <span>密码凭证</span>
            <span className="terminal-context-menu-arrow">▸</span>
            <div className="terminal-context-submenu">
              {fillable.map((cred) => (
                <button
                  key={cred.id}
                  type="button"
                  className="terminal-context-menu-item"
                  title={cred.note || cred.name}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onFillPassword(cred);
                    onClose();
                  }}
                >
                  <span className="terminal-context-menu-cred-name">{cred.name}</span>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
