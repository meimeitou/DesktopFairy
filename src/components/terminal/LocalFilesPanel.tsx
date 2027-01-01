import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  Link2,
  Link2Off,
  MessageSquare,
  Monitor,
  RefreshCw,
  Search,
} from "lucide-react";
import { warning } from "@cherrystudio/ui";
import { ensureBoundTopic } from "../../shared/hostWorkspace";
import { stageDiagnosis } from "../../shared/terminalDiagnosis";
import type { LocalEntry, LocalFolder } from "../../shared/terminalToolsSidebar";
import { useTerminalMenu } from "./useTerminalMenu";
import FileList, { FileGlyph } from "./TerminalFileList";
import FilePathInput from "./FilePathInput";

const api = window.electronAPI;
const message = (error: Error) => error.message.replace(/^Error invoking remote method .*?: (Error: )?/, "");

export default function LocalFilesPanel({
  tabId,
  sessionId,
  visible,
  directoryRevision,
  dir,
  browse,
  hidden,
  hide,
}: {
  tabId: string;
  sessionId: string;
  visible: boolean;
  directoryRevision: number;
  dir?: string;
  browse: (dir?: string) => void;
  hidden: boolean;
  hide: (hidden: boolean) => void;
}) {
  const [folder, setFolder] = useState<LocalFolder>();
  const [input, setInput] = useState<string>();
  const [refresh, reload] = useState(0);
  const [error, fail] = useState("");
  const [selected, select] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; entry: LocalEntry }>();
  const menuRef = useTerminalMenu(visible ? menu : undefined, () => setMenu(undefined));
  const listPath = useCallback(
    (dir?: string) => api.invoke("terminal:local-files:list", { tabId, sessionId, dir }),
    [tabId, sessionId],
  );
  const follow = dir === undefined;
  const revision = follow ? directoryRevision : 0;
  if (!visible && menu) setMenu(undefined);
  useEffect(() => {
    let disposed = false;
    if (!visible) return;
    const timer = setTimeout(() => {
      listPath(dir)
        .then((view) => {
          if (disposed) return;
          setMenu(undefined);
          setFolder(view);
          select("");
          fail("");
        })
        .catch((err) => {
          if (!disposed) {
            setMenu(undefined);
            setFolder(undefined);
            fail(message(err));
          }
        });
    }, 60);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [dir, revision, visible, listPath, refresh]);

  const rows = useMemo(
    () =>
      (folder?.entries ?? [])
        .filter((e) => hidden || !e.name.startsWith("."))
        .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name)),
    [folder, hidden],
  );
  const navigate = (next?: string) => {
    setInput(undefined);
    setMenu(undefined);
    select("");
    fail("");
    setFolder(undefined);
    browse(next);
    reload((v) => v + 1);
  };
  const openFile = (path: string) => void api.invoke("file:open_path", path).catch((err) => warning(message(err)));
  const visit = (entry: LocalEntry) => {
    if (entry.directory) navigate(entry.path);
    else openFile(entry.path);
  };
  async function reference(entry: LocalEntry) {
    const { topicId } = await ensureBoundTopic(tabId);
    await stageDiagnosis({
      tabId,
      sessionId,
      topicId,
      fileReference: true,
      question: "",
      label: (entry.directory ? "本机目录 " : "本机文件 ") + JSON.stringify(entry.path),
    });
  }
  const pathField = useRef<HTMLInputElement>(null);
  const typed = input ?? folder?.folder ?? dir ?? "";
  useLayoutEffect(() => {
    const field = pathField.current;
    if (field && document.activeElement !== field) field.scrollLeft = field.scrollWidth;
  }, [typed]);
  function submit() {
    if (input === undefined) navigate(dir);
    else if (typed) navigate(typed);
  }
  return (
    <section className="sf-panel local-files" aria-label="本机文件侧栏">
      <div className="sf-row">
        <Monitor size={15} />
        <strong>本机</strong>
        <span />
        <button
          aria-label="跟随终端目录"
          aria-pressed={follow}
          disabled={follow && !folder}
          title={follow ? "停止跟随终端目录" : "跟随终端目录"}
          onClick={() => navigate(follow ? folder?.folder : undefined)}
        >
          {follow ? <Link2 size={16} /> : <Link2Off size={16} />}
        </button>
        <button
          title={hidden ? "隐藏点文件" : "显示隐藏文件"}
          aria-pressed={hidden}
          onClick={() => hide(!hidden)}
        >
          {hidden ? <Eye size={15} /> : <EyeOff size={15} />}
        </button>
      </div>
      <div className="sf-row sf-directory">
        <button
          title="上级目录"
          disabled={!folder || folder.parent === folder.folder}
          onClick={() => navigate(folder?.parent)}
        >
          <ArrowUp size={15} />
        </button>
        <FilePathInput
          local
          ref={pathField}
          value={typed}
          current={folder}
          list={listPath}
          hidden={hidden}
          change={setInput}
          cancel={() => setInput(undefined)}
          submit={submit}
          navigate={navigate}
          openFile={openFile}
        />
        <button title="打开或刷新目录" onClick={submit}>
          <RefreshCw size={14} />
        </button>
      </div>
      {error ? (
        <div role="alert" className="sf-error">
          {error}
          <button onClick={() => navigate("~")}>回到主目录</button>
        </div>
      ) : !folder ? (
        <div role="status">正在读取本机目录…</div>
      ) : (
        <FileList
          key={folder.folder}
          count={rows.length}
          render={(i) => {
            const entry = rows[i];
            return (
              <button
                className="sf-row sf-entry sf-name"
                data-selected={selected === entry.path}
                key={entry.path}
                title={entry.name}
                onClick={() => select(entry.path)}
                onDoubleClick={() => visit(entry)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    visit(entry);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  select(entry.path);
                  setMenu({ x: e.clientX, y: e.clientY, entry });
                }}
              >
                <FileGlyph name={entry.name} folder={entry.directory} link={entry.link} />
                <span>{entry.name}</span>
              </button>
            );
          }}
        />
      )}
      {folder && (
        <div className="sf-row tt-count">
          <span>{rows.length} 项</span>
          {follow ? "跟随终端" : "手动浏览"}
        </div>
      )}
      {menu &&
        visible &&
        createPortal(
          <div
            role="menu"
            className="workspace-tab-menu sf-context"
            ref={menuRef}
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            onClick={() => setMenu(undefined)}
          >
            <button role="menuitem" className="workspace-tab-menu-item" onClick={() => visit(menu.entry)}>
              <FolderOpen size={15} />
              打开
            </button>
            <button
              role="menuitem"
              className="workspace-tab-menu-item"
              onClick={() =>
                void api
                  .invoke("terminal:local-files:reveal", { tabId, sessionId, path: menu.entry.path })
                  .catch((err) => warning(message(err)))
              }
            >
              <Search size={15} />{api.isWindows ? "在文件资源管理器中显示" : "在 Finder 中显示"}
            </button>
            <button
              role="menuitem"
              className="workspace-tab-menu-item"
              onClick={() =>
                void navigator.clipboard.writeText(menu.entry.path).catch((err) => warning(message(err)))
              }
            >
              <Copy size={15} />
              复制路径
            </button>
            <button
              role="menuitem"
              className="workspace-tab-menu-item"
              onClick={() => void reference(menu.entry).catch((err) => warning(message(err)))}
            >
              <MessageSquare size={15} />
              引用到聊天
            </button>
          </div>,
          document.body,
        )}
    </section>
  );
}
