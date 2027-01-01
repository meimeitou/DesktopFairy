import { shortcutLabel } from "../../shared/keyboardShortcuts";
import { useEffect, useRef, useState } from "react";
import { warning } from "@cherrystudio/ui";
import { ChevronRight, History, KeyRound, Search, Star, Stethoscope, Terminal } from "lucide-react";
import type { CommandItem, CommandPage } from "../../shared/terminalCommands";

import { useTerminalMenu } from "./useTerminalMenu";
import type { SshCredential } from "../../shared/settings";

interface Props {
  x: number;
  y: number;
  tabId: string;
  sessionId?: string;
  onHistory: () => void;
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
  tabId,
  sessionId,
  onHistory,
  credentials,
  onDiagnose,
  onSearch,
  onFillPassword,
  onClose,
  focusTerminal,
}: Props) {
  const menuRef = useTerminalMenu({ x, y }, onClose, focusTerminal);
  const fillable = credentials.filter((c) => c.password);
  const [quick, setQuick] = useState(false);
  const inserting = useRef(false);

  async function fill(row: CommandItem, epoch: number) {
    if (!sessionId || inserting.current) return;
    inserting.current = true;
    try {
      await window.electronAPI.invoke("terminal:command:insert", {
        tabId, sessionId, epoch,
        ...(row.commandId ? { commandId: row.commandId } : { storedId: row.id }),
      });
    } catch (error) {
      if (menuRef.current) warning(message(error));
    } finally {
      inserting.current = false;
      if (menuRef.current) {
        onClose();
        focusTerminal();
      }
    }
  }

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
        <span>搜索</span><kbd>{shortcutLabel("⌘ F", "Ctrl+Shift+F")}</kbd>
      </button>
      {sessionId && (
        <div
          className="terminal-quick"
          onMouseEnter={event => {
            event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
            setQuick(true);
          }}
          onMouseLeave={() => setQuick(false)}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setQuick(false);
          }}
          onKeyDown={event => {
            if (event.key === "ArrowRight") setQuick(true);
            if (event.key === "ArrowLeft") {
              setQuick(false);
              event.currentTarget.querySelector("button")?.focus();
            }
          }}
        >
          <button type="button" className="terminal-context-menu-item" aria-expanded={quick}
            onClick={() => setQuick(true)}>
            <Terminal size={13} />
            快捷命令
            <ChevronRight className="terminal-context-menu-arrow" size={14} aria-hidden />
          </button>
          <div data-submenu className="terminal-context-submenu terminal-quick-list" aria-label="快捷命令" role="group">
            {quick && <QuickCommands tabId={tabId} sessionId={sessionId} fill={fill}
              history={() => { onClose(); onHistory(); }} />}
          </div>
        </div>
      )}
      {!!fillable.length && (
        <>
          <div className="terminal-context-menu-divider" />
          <div className="terminal-context-menu-item terminal-context-menu-item--has-sub">
            <KeyRound size={14} />
            <span>密码凭证</span>
            <ChevronRight className="terminal-context-menu-arrow" size={14} aria-hidden />
            <div data-submenu className="terminal-context-submenu">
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

function message(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method .*?: Error: /, "") : String(error);
}

function QuickCommands({ tabId, sessionId, fill, history }: {
  tabId: string;
  sessionId: string;
  fill: (row: CommandItem, epoch: number) => void;
  history: () => void;
}) {
  const [pages, setPages] = useState<CommandPage[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const list = (favorites: boolean) => window.electronAPI.invoke("terminal:command:library", {
      tabId, sessionId, action: "list", favorites, all: false, query: "", offset: 0,
    });
    Promise.all([list(true), list(false)]).then(result => {
      if (active) setPages(result);
    }).catch(reason => {
      if (active) setError(message(reason));
    });
    return () => { active = false; };
  }, [tabId, sessionId]);

  if (!pages) return <p>{error || "正在读取命令…"}</p>;
  const items = new Map<string, { row: CommandItem; epoch: number }>();
  function add(page: CommandPage, limit: number) {
    for (const row of page.rows) {
      if (row.blocked || row.foreign || items.has(row.command)) continue;
      items.set(row.command, { row, epoch: page.epoch });
      if (--limit === 0) break;
    }
  }
  const [favorites, recent] = pages;
  add(favorites, 8);
  add(recent, 5);
  return (
    <>
      <p>{items.size ? "仅填入，回车执行" : "暂无可用命令，可在收藏中添加"}</p>
      {Array.from(items.values(), ({ row, epoch }) => (
        <button key={row.command} type="button" className="terminal-context-menu-item"
          title={row.command} onClick={() => fill(row, epoch)}>
          {row.favorite ? <Star size={13} /> : <History size={13} />}
          <span>{row.name || row.command}{row.name && <small>{row.command}</small>}</span>
        </button>
      ))}
      {favorites.error && <p>{favorites.error}</p>}
      <div className="terminal-context-menu-divider" />
      <button type="button" className="terminal-context-menu-item" onClick={history}>
        命令历史与收藏 <kbd>{shortcutLabel("⌘⇧H")}</kbd>
      </button>
    </>
  );
}
