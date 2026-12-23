import { useTerminalMenu } from "./useTerminalMenu";
import { useVirtualizer } from "@tanstack/react-virtual";
import { createPortal } from "react-dom";
import "../WorkspaceTabContextMenu.css";
import { Link2, Link2Off, Trash2 } from "lucide-react";
import { useLayoutEffect, useMemo, useState, useRef, useEffect, useCallback } from "react";
import {
  Shield,
  FolderOpen,
  Folder as Directory,
  File,
  ArrowUp,
  RefreshCw,
  X,
  Upload,
  Download,
  Copy,
  MessageSquare,
  ArrowUpDown,
} from "lucide-react";
import { warning } from "@cherrystudio/ui";
import { ensureBoundTopic } from "../../shared/hostWorkspace";
import { stageDiagnosis } from "../../shared/terminalDiagnosis";
import type { Folder, PickFiles, Job } from "../../shared/sftp";
import "./Sftp.css";

const api = window.electronAPI;
const size = (n: number) =>
  n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB";
const fail = (e: Error) => warning(e.message.replace(/^.*Error: /, ""));
const labels = {
  queued: "等待中",
  running: "传输中",
  conflict: "文件已存在",
  completed: "已完成",
  cancelled: "已取消",
  failed: "失败",
  publishing: "正在保存",
};
// Keep the selection and its anchor in the complete directory. Only the DOM
// window changes while scrolling, including during a Shift selection.
function FileList({ count, render }: { count: number; render: (index: number) => React.ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const large = count > 100;
  const virtual = useVirtualizer({
    count,
    enabled: large,
    getScrollElement: () => list.current,
    estimateSize: () => 28,
    overscan: 6,
  });
  return (
    <div className="sf-list" ref={list}>
      {!count && <p>空目录</p>}
      {large ? (
        <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
          {virtual.getVirtualItems().map(({ index, start, size }) => (
            <div key={index} style={{ position: "absolute", top: start, width: "100%", height: size }}>
              {render(index)}
            </div>
          ))}
        </div>
      ) : (
        Array.from({ length: count }, (_, index) => render(index))
      )}
    </div>
  );
}

export default function SftpPanel({
  tabId,
  sessionId,
  visible,
  directoryRevision,
  expanded,
  expand,
  obscured,
}: {
  expanded: boolean;
  expand: (value: boolean) => void;
  obscured: boolean;
  tabId: string;
  sessionId: string;
  visible: boolean;
  directoryRevision: number;
}) {
  const [grant, setGrant] = useState<string>();
  const [challenge, setChallenge] = useState<string>();
  const [accessError, setAccessError] = useState("");
  const [switching, setSwitching] = useState(false);
  const [open, show] = useState(false);
  const [view, setView] = useState<Folder>();
  const [pick, setPick] = useState<PickFiles>();
  const [dir, setDir] = useState("");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [hidden, hide] = useState(false);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; paths: string[] }>();
  const pathInput = useRef<HTMLInputElement>(null);
  const menuRef = useTerminalMenu(
    visible && open ? menu : undefined,
    () => setMenu(undefined),
    () => {
      pathInput.current?.focus({ preventScroll: true });
    },
  );
  useEffect(() => {
    if (!visible) setMenu(undefined);
  }, [visible]);
  const [selection, setSelection] = useState<string[]>([]);
  const anchor = useRef("");
  const [follow, setFollow] = useState(true);
  const seen = useRef(0);
  const button = useRef<HTMLButtonElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(() => Number(localStorage.getItem("sf.width")) || 316);
  useLayoutEffect(() => {
    if (!open || !host) return;
    const resize = () => {
      const space = host.clientWidth;
      const docked = space >= 610;
      const panel = Math.min(Math.max(254, width), docked ? space - 340 : space);
      host.style.setProperty("--sf-width", panel + "px");
      // React owns the terminal's className and replaces it when pane focus changes.
      host.toggleAttribute("data-sf-docked", docked);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host, { box: "border-box" });
    return () => {
      observer.disconnect();
      host.style.removeProperty("--sf-width");
      host.removeAttribute("data-sf-docked");
    };
  }, [host, open, width]);
  useLayoutEffect(() => {
    const el = pathInput.current;
    if (el && document.activeElement !== el) el.scrollLeft = el.scrollWidth;
  }, [view, open, width]);
  const request = useRef(0);
  const invoke = useCallback(
    (op: string, data = {}) => api.invoke("sftp:" + op, { sessionId, tabId, grant, ...data }),
    [sessionId, tabId, grant],
  );
  const load = useCallback(
    async (folder?: string, fromShell = false, mode: string | null = grant ?? null) => {
      const id = ++request.current;
      const value = (await invoke("list", { dir: folder, fromShell, grant: mode ?? undefined }).catch(
        (err) => {
          if (id === request.current) throw err;
        },
      )) as Folder | undefined;
      if (!value || id !== request.current) return;
      setMenu(undefined);
      setSelection([]);
      anchor.current = "";
      setHost(button.current?.closest<HTMLElement>(".terminal-instance") ?? null);
      setAccessError("");
      setView(value);
      setDir(value.folder);
      return value;
    },
    [invoke, grant],
  );
  const editing = !!challenge || switching || !!pick || !!selection.length || !!menu || dir !== view?.folder;
  useEffect(() => {
    if (
      !visible ||
      !open ||
      !follow ||
      grant ||
      editing ||
      !directoryRevision ||
      seen.current === directoryRevision
    )
      return;
    const timer = setTimeout(() => {
      seen.current = directoryRevision;
      void load(undefined, true).catch(fail);
    }, 70);
    return () => clearTimeout(timer);
  }, [visible, open, follow, grant, editing, directoryRevision, load]);
  const select = useCallback(
    async (files?: File[], folder?: string) => {
      const picked = await api.selectSftpFiles({ sessionId, tabId, grant }, files);
      if (!picked) return;
      setPick(undefined);
      if (await load(folder ?? (grant ? view?.folder : undefined))) {
        show(true);
        setPick(picked);
      }
    },
    [load, sessionId, tabId, grant, view?.folder],
  );
  useEffect(() => {
    const drop = (e: Event) => {
      const data = (e as CustomEvent).detail;
      if (data.sessionId === sessionId) void select(data.files).catch(fail);
    };
    window.addEventListener("sftp:drop", drop);
    return () => window.removeEventListener("sftp:drop", drop);
  }, [sessionId, select]);
  useEffect(() => {
    let received = false;
    const off = api.onSftpProgress((event) => {
      if (event.sessionId !== sessionId) return;
      received = true;
      hide(false);
      setJobs(event.jobs);
    }, sessionId);
    void api
      .invoke("sftp:transfers", { sessionId, tabId })
      .then((data) => {
        if (!received) setJobs(data as Job[]);
      })
      .catch(() => {});
    return () => {
      received = true;
      off();
    };
  }, [sessionId, tabId]);
  const conflict = jobs.find((j) => j.status === "conflict");
  const active = jobs.find((j) => ["running", "publishing", "queued"].includes(j.status));
  const failed = jobs.find((j) => j.status === "failed");
  const current = conflict || active || failed || jobs.at(-1);
  const finished = jobs.filter((j) => j.status === "completed").length;
  const folder = view?.folder;
  // Refresh once per upload batch without replacing an edit or selection.
  function editFile(file: string) {
    setMenu(undefined);
    window.dispatchEvent(new CustomEvent("sftp:edit", { detail: { tabId, sessionId, file, grant } }));
  }
  useEffect(() => {
    const refresh = (event: CustomEvent) => {
      if (event.detail === sessionId && open && folder) void load(folder).catch(fail);
    };
    window.addEventListener("sftp:refresh", refresh);
    return () => window.removeEventListener("sftp:refresh", refresh);
  }, [sessionId, open, folder, load]);
  const lastUpload = jobs.findLast((j) => j.direction === "upload" && j.status === "completed");
  const refreshed = useRef("");
  useEffect(() => {
    if (!lastUpload || !open || !folder || editing || active || refreshed.current === lastUpload.id) return;
    refreshed.current = lastUpload.id;
    if (
      lastUpload.remotePath.slice(0, lastUpload.remotePath.lastIndexOf("/")) ===
      (folder === "/" ? "" : folder)
    )
      void load(folder).catch(fail);
  }, [lastUpload, open, folder, editing, active, load]);
  useEffect(() => {
    if (!current || active || failed || conflict || expanded) return;
    const timer = setTimeout(() => hide(true), 5500);
    return () => clearTimeout(timer);
  }, [current, active, failed, conflict, expanded]);
  const resetAccess = useCallback((reason?: string) => {
    request.current++;
    setGrant(undefined);
    setJobs((prev) => prev.filter((job) => !job.elevated));
    setChallenge(undefined);
    setPick(undefined);
    setSelection([]);
    setMenu(undefined);
    setAccessError(reason || "");
  }, []);
  useEffect(
    () =>
      api.onSftpRevoked((event) => {
        if (event.sessionId !== sessionId || (event.grant !== grant && event.grant !== challenge)) return;
        resetAccess(event.reason);
        if (event.reason && grant) warning(event.reason);
        if (grant) {
          setView((old) => old && { ...old, entries: [], folder: "" });
          setDir("");
          void load(undefined, false, null).catch(() =>
            setAccessError("普通 SFTP 目录不可用，请重新选择目录"),
          );
        }
      }, sessionId),
    [sessionId, grant, challenge, load, resetAccess],
  );

  async function changeAccess(action: "start" | "password" | "stop", password?: string) {
    if (switching) return;
    setSwitching(true);
    setAccessError("");
    request.current++;
    try {
      const result = await api.invoke("sftp:access", {
        sessionId,
        tabId,
        action,
        grant: grant || challenge,
        password,
      });
      if (result.error) throw Error(result.error);
      // The revoke event resets the grant and starts a fresh ordinary listing.
      if (action === "stop") return true;
      setChallenge(result.challenge);
      if (result.grant) {
        setGrant(result.grant);
        setPick(undefined);
        setSelection([]);
        setMenu(undefined);
        setView((old) => old && { ...old, folder: "", entries: [] });
        await load(dir || view?.folder, false, result.grant);
      }
    } catch (error) {
      setChallenge(undefined);
      setAccessError((error as Error).message.replace(/^.*Error: /, ""));
    } finally {
      setSwitching(false);
    }
  }
  async function close() {
    if (switching || ((grant || challenge) && !(await changeAccess("stop")))) return;
    show(false);
    setPick(undefined);
    setMenu(undefined);
    request.current++;
  }
  async function upload() {
    if (!pick || busy) return;
    setBusy(true);
    try {
      const result = (await invoke("upload", { dir, token: pick.token })) as
        { cancelled?: boolean } | undefined;
      if (result?.cancelled) return;
      setAll(false);
      setPick(undefined);
    } finally {
      setBusy(false);
    }
  }
  async function reference(path: string, bytes?: number) {
    const { topicId } = await ensureBoundTopic(tabId);
    await stageDiagnosis({
      topicId,
      tabId,
      sessionId,
      remoteFile: true,
      question: "",
      label:
        (bytes === undefined ? "远程目录 " : "远程文件 ") +
        (view?.host || current?.host || "") +
        " · " +
        JSON.stringify(path) +
        (bytes === undefined ? "" : " · " + size(bytes)),
    });
    setMenu(undefined);
    setSelection([]);
    if (expanded) expand(false);
  }
  function actions(path: string, bytes?: number) {
    return (
      <>
        <button title="复制远程路径" onClick={() => navigator.clipboard.writeText(path).catch(fail)}>
          <Copy size={14} />
        </button>
        <button title="引用到聊天" onClick={() => reference(path, bytes).catch(fail)}>
          <MessageSquare size={14} />
          引用到聊天
        </button>
      </>
    );
  }
  function task(j: Job) {
    return (
      <div className="sf-job" key={j.id}>
        <div className="sf-row">
          <b aria-label={j.direction === "upload" ? "上传" : "下载"}>
            {j.direction === "upload" ? "↑" : "↓"}{" "}
            {!expanded && jobs.length > 1 ? finished + "/" + jobs.length : ""}
          </b>
          {j.elevated && <b className="sf-root">root</b>}
          <span title={j.remotePath}>
            {j.direction === "download" ? j.fileName : j.remotePath.split("/").at(-1)}
          </span>
          {j.scanning && j.status === "running" ? (
            "扫描目录…"
          ) : j.status === "running" ? (
            <>
              <progress max={j.total || 1} value={j.bytes} />
              {Math.floor((j.bytes * 100) / (j.total || 1))}% · {size(j.speed)}/s
            </>
          ) : (
            labels[j.status]
          )}
          {j.status === "failed" && (
            <button onClick={() => invoke("retry", { id: j.id }).catch(fail)}>重试</button>
          )}
          {["running", "queued"].includes(j.status) && (
            <button title="取消传输" onClick={() => invoke("cancel", { id: j.id }).catch(fail)}>
              <X size={14} />
            </button>
          )}
          {j.status === "completed" && actions(j.remotePath, j.folder ? undefined : j.total)}
        </div>
        {j.status === "failed" && <p className="tc-failure">{j.error}</p>}
        {j.status === "conflict" && (
          <>
            <p>
              {j.remotePath} ·{" "}
              {j.noReplace ? "同名项目已存在" : "远程 " + size(j.existing || 0) + " / 本地 " + size(j.total)}
            </p>
            <div className="sf-row">
              <label>
                <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
                应用到本批
              </label>
              {Object.entries({
                skip: "跳过",
                keep: "保留两者",
                ...(!j.noReplace && { replace: "覆盖" }),
              }).map(([choice, title]) => (
                <button
                  key={choice}
                  onClick={() => {
                    setAll(false);
                    void invoke("resolve", { id: j.id, choice, all }).catch(fail);
                  }}
                >
                  {title}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    );
  }
  const rows = useMemo(
    () =>
      view
        ? [...view.entries]
            .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
            .map((item) => ({ ...item, path: (view.folder === "/" ? "" : view.folder) + "/" + item.name }))
        : [],
    [view],
  );
  const selectedPaths = useMemo(() => new Set(selection), [selection]);
  function toggle(path: string, range = false) {
    request.current++;
    const start = range ? rows.findIndex((item) => item.path === anchor.current) : -1;
    if (start >= 0) {
      const end = rows.findIndex((item) => item.path === path);
      setSelection(rows.slice(Math.min(start, end), Math.max(start, end) + 1).map((item) => item.path));
    } else {
      anchor.current = path;
      setSelection((old) => (old.includes(path) ? old.filter((p) => p !== path) : [...old, path]));
    }
    setMenu(undefined);
  }
  function download(paths: string[]) {
    if (paths.length > 100) return warning("一次最多下载 100 项");
    void invoke("download", { paths })
      .then(() => {
        setMenu(undefined);
        setSelection([]);
      })
      .catch(fail);
  }
  async function removeSelected(paths: string[]) {
    if (!view || busy) return;
    if (paths.length > 100) return warning("一次最多删除 100 项");
    const items = rows.filter((item) => paths.includes(item.path));
    setBusy(true);
    try {
      const result = (await invoke("delete", { folder: view.folder, items })) as
        { failed: string[] } | undefined;
      if (!result) return;
      if (result.failed.length) warning(result.failed.length + " 项未删除。" + result.failed[0]);
      await load(view.folder);
    } finally {
      setBusy(false);
    }
  }
  async function referenceSelected(paths: string[]) {
    if (paths.length > 100) return warning("一次最多引用 100 项");
    if (paths.length === 1) {
      const item = rows.find((row) => row.path === paths[0]);
      if (item) await reference(item.path, item.dir ? undefined : item.size);
      return;
    }
    const { topicId } = await ensureBoundTopic(tabId);
    await stageDiagnosis({
      topicId,
      tabId,
      sessionId,
      remoteFile: true,
      question: "",
      label: "远程文件与目录 " + view?.host + " · " + JSON.stringify(paths),
    });
    setSelection([]);
  }
  const progress = current && (!hidden || expanded) && (
    <div className={open ? "sf-progress" : "tc-popover sf-progress"}>
      {expanded ? <>{jobs.map(task)}</> : task(current)}
      {failed && !active && !conflict && (
        <button onClick={() => {
          if (expanded) expand(false);
          hide(true);
        }}>收起</button>
      )}
    </div>
  );
  return (
    <>
      {menu &&
        visible &&
        open &&
        createPortal(
          <div
            className="workspace-tab-menu sf-context"
            ref={menuRef}
            role="menu"
            aria-label="远程文件操作"
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="sf-context-title" title={menu.paths[0]}>
              {menu.paths.length > 1 ? "已选 " + menu.paths.length + " 项" : menu.paths[0].split("/").at(-1)}
            </div>
            {menu.paths.length === 1 && rows.some((row) => row.path === menu.paths[0] && !row.dir) && (
              <button
                role="menuitem"
                className="workspace-tab-menu-item"
                onClick={() => editFile(menu.paths[0])}
              >
                <File size={14} />
                打开编辑
              </button>
            )}
            <button
              role="menuitem"
              className="workspace-tab-menu-item"
              onClick={() => {
                setMenu(undefined);
                download(menu.paths);
              }}
            >
              <Download size={15} />
              下载
            </button>
            <button
              role="menuitem"
              className="workspace-tab-menu-item"
              onClick={() => {
                setMenu(undefined);
                void navigator.clipboard.writeText(menu.paths.join("\n")).catch(fail);
              }}
            >
              <Copy size={15} />
              复制路径
            </button>
            <button
              role="menuitem"
              className="workspace-tab-menu-item"
              onClick={() => {
                setMenu(undefined);
                void referenceSelected(menu.paths).catch(fail);
              }}
            >
              <MessageSquare size={15} />
              引用到聊天
            </button>
            <div className="workspace-tab-menu-sep" />
            <button
              role="menuitem"
              className="workspace-tab-menu-item sf-danger"
              disabled={busy || !!pick}
              onClick={() => {
                setMenu(undefined);
                void removeSelected(menu.paths).catch(fail);
              }}
            >
              <Trash2 size={15} />
              删除…
            </button>
          </div>,
          document.body,
        )}
      {jobs.length > 0 && (
        <button
          className="sf-transfer-toggle"
          aria-label="文件传输"
          aria-expanded={expanded}
          title={expanded ? "收起传输列表" : "展开传输列表"}
          onClick={() => {
            expand(!expanded);
            hide(false);
          }}
        >
          <ArrowUpDown size={14} />
        </button>
      )}
      <button
        ref={button}
        aria-label="远程文件"
        title={grant ? "远程文件 · root" : "远程文件 · SFTP"}
        aria-expanded={open}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          expand(false);
          seen.current = directoryRevision;
          void load()
            .then((v) => {
              if (v) show(true);
            })
            .catch((error) => {
              setHost(button.current?.closest<HTMLElement>(".terminal-instance") ?? null);
              setView({ host: "", folder: "", entries: [] });
              setDir("");
              setAccessError(error.message.replace(/^.*Error: /, ""));
              show(true);
            });
        }}
      >
        <FolderOpen size={15} />
        {grant && <b className="sf-root">root</b>}
      </button>
      {open && view && host
        ? createPortal(
            <aside
              aria-label="SFTP 文件侧栏"
              className="sf-panel"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!busy && e.dataTransfer.files.length)
                  void select(Array.from(e.dataTransfer.files), view.folder).catch(fail);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                  if (challenge) void changeAccess("stop");
                  else void close();
                }
              }}
            >
              <div
                className="sf-resize"
                role="separator"
                aria-orientation="vertical"
                aria-label="调整侧栏宽度"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId))
                    setWidth(
                      Math.max(
                        254,
                        Math.min(host.clientWidth - 340, host.getBoundingClientRect().right - e.clientX),
                      ),
                    );
                }}
                onPointerUp={() => localStorage.setItem("sf.width", String(width))}
              />
              <div className="sf-row">
                <strong>{pick ? "上传到" : "远程文件"}</strong>
                <span title={view.host}>{view.host}</span>
                <button
                  className={grant ? "sf-root" : ""}
                  aria-label={grant ? "退出提权" : "SFTP 提权"}
                  title={grant ? "退出提权" : "使用 sudo 临时访问远程文件"}
                  disabled={switching || !!challenge || busy || !!pick}
                  onClick={() => void changeAccess(grant ? "stop" : "start")}
                >
                  <Shield size={15} />
                  {grant && "root"}
                </button>
                <button
                  aria-pressed={follow && !grant}
                  aria-label="跟随终端目录"
                  title={
                    grant ? "管理员模式已暂停跟随终端目录" : follow ? "停止跟随终端目录" : "跟随终端目录"
                  }
                  onClick={() => {
                    request.current++;
                    if (!follow) {
                      seen.current = -1;
                      setMenu(undefined);
                      setSelection([]);
                      setDir(view.folder);
                    }
                    setFollow(!follow);
                  }}
                  disabled={!!pick || !!grant || switching || !!challenge}
                >
                  {follow && !grant ? <Link2 size={16} /> : <Link2Off size={16} />}
                </button>
                <button title="关闭" onClick={close}>
                  <X size={15} />
                </button>
              </div>
              {challenge && (
                <form
                  className="sf-row sf-password"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const field = e.currentTarget.elements.namedItem("sudo") as HTMLInputElement;
                    const password = field.value;
                    field.value = "";
                    void changeAccess("password", password);
                  }}
                >
                  <input
                    name="sudo"
                    type="password"
                    placeholder="sudo 密码（仅本次）"
                    aria-label="sudo 密码"
                    autoComplete="off"
                    maxLength={1024}
                    required
                    autoFocus
                    disabled={switching}
                  />
                  <button type="button" disabled={switching} onClick={() => void changeAccess("stop")}>
                    取消
                  </button>
                  <button type="submit" className="tc-cta" disabled={switching}>
                    确认
                  </button>
                </form>
              )}
              {switching && <div role="status">正在切换 SFTP 权限…</div>}
              {grant && <div className="sf-root">管理员模式 · 空闲 5 分钟或关闭侧栏后退出</div>}
              {accessError && (
                <div role="alert" className="sf-error">
                  {accessError}
                </div>
              )}
              <div className="sf-row">
                <button
                  title="上级目录"
                  onClick={() => load(view.folder.slice(0, view.folder.lastIndexOf("/")) || "/").catch(fail)}
                >
                  <ArrowUp size={15} />
                </button>
                <input
                  ref={pathInput}
                  aria-label="远程目录"
                  title={dir}
                  value={dir}
                  onChange={(e) => {
                    request.current++;
                    setDir(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) void load(dir).catch(fail);
                  }}
                />
                <button title="打开或刷新目录" onClick={() => load(dir).catch(fail)}>
                  <RefreshCw size={14} />
                </button>
              </div>
              {pick && dir.length > 30 && <div className="sf-path">{dir}</div>}
              <div className="sf-row sf-heading">
                <input
                  type="checkbox"
                  aria-label="全选"
                  disabled={!rows.length}
                  checked={!!rows.length && selection.length === rows.length}
                  onChange={(e) => {
                    request.current++;
                    setMenu(undefined);
                    setSelection(e.target.checked ? rows.map((item) => item.path) : []);
                  }}
                />
                <span>{selection.length ? "已选 " + selection.length + " 项" : rows.length + " 项"}</span>
                {selection.length > 0 && (
                  <button onClick={() => download(selection)}>
                    <Download size={14} />
                    下载所选
                  </button>
                )}
              </div>
              {view.folder && (
                <FileList
                  key={view.folder}
                  count={rows.length}
                  render={(index) => {
                    const { name, path, dir: isDir, size: bytes } = rows[index];
                    const Icon = isDir ? Directory : File;
                    const selected = selectedPaths.has(path);
                    return (
                      <div
                        key={path}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          request.current++;
                          if (!selected) {
                            anchor.current = path;
                            setSelection([path]);
                          }
                          setMenu({ x: e.clientX, y: e.clientY, paths: selected ? selection : [path] });
                        }}
                      >
                        <div className="sf-row sf-entry" data-selected={selected}>
                          <input
                            type="checkbox"
                            aria-label={"选择 " + name}
                            checked={selected}
                            onChange={(e) => toggle(path, (e.nativeEvent as MouseEvent).shiftKey)}
                          />
                          <button
                            className="sf-name"
                            onDoubleClick={(e) => {
                              if (!isDir && !e.metaKey && !e.shiftKey && !e.ctrlKey) editFile(path);
                            }}
                            title={name}
                            onClick={(e) => {
                              request.current++;
                              if (e.shiftKey || e.metaKey || e.ctrlKey) toggle(path, e.shiftKey);
                              else if (isDir) void load(path).catch(fail);
                              else {
                                anchor.current = path;
                                setSelection(selected && selection.length === 1 ? [] : [path]);
                              }
                            }}
                          >
                            <Icon size={15} />
                            <span>{name}</span>
                          </button>
                          {!isDir && size(bytes)}
                        </div>
                      </div>
                    );
                  }}
                />
              )}
              {pick ? (
                <>
                  <div className="sf-picked">
                    {pick.items.map((item, i) => (
                      <div className="sf-row" key={i}>
                        <span>{item.name}</span>
                        {item.dir ? "文件夹" : size(item.size)}
                      </div>
                    ))}
                  </div>
                  <div className="sf-row">
                    <span>
                      {pick.items.length} 项
                      {pick.items.some((i) => i.dir)
                        ? " · 含子目录"
                        : " · " + size(pick.items.reduce((n, i) => n + i.size, 0))}
                    </span>
                    <button disabled={busy} onClick={() => setPick(undefined)}>
                      取消
                    </button>
                    <button
                      className="tc-cta"
                      disabled={busy || !dir.startsWith("/")}
                      onClick={() => upload().catch(fail)}
                    >
                      上传
                    </button>
                  </div>
                </>
              ) : (
                <button
                  className="tc-cta"
                  disabled={!view.folder || switching}
                  onClick={() => select(undefined, view.folder).catch(fail)}
                >
                  <Upload size={14} />
                  上传文件或文件夹
                </button>
              )}
              {progress}
            </aside>,
            host,
          )
        : !obscured && progress}
    </>
  );
}
