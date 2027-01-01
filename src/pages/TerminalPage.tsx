import { canOpenTerminal } from "../shared/terminalSupport";
import { updateResources } from "../components/resources/actions";
import { createPortal } from "react-dom";
import { forgetTerminalAgent } from "../shared/terminalAgentRecovery";
import { windowsTerminalKey } from "../shared/keyboardShortcuts";
import { createTerminalRecovery } from "../shared/terminalRecovery";
import { Button, warning } from "@cherrystudio/ui";

import { useEffect, useEffectEvent, useRef, useState, useCallback, useMemo, useSyncExternalStore } from "react";
import { Terminal } from "@xterm/xterm";
import type { Terminal as TerminalType } from "@xterm/xterm";
import { useConfirm } from "../hooks/useConfirm";
import { TerminalFit } from "../components/terminal/terminalFit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import "@xterm/xterm/css/xterm.css";
import "./TerminalPage.css";
import { publishWorkspaceStatus } from "../shared/workspaceStatus";
import { getWorkspaceNav, subscribeWorkspaceNav, openWorkspaceSettings, publishTerminalRail } from "../shared/workspaceNav";
import { activateWorkspaceTab, getWorkspaceTabs, registerTerminalCloseHandler } from "../shared/workspaceTabs";
import {
  connectHostWorkspace, insertTerminalSelection, openBoundHostSession, publicTerminalTarget,
  workspaceTerminalTopic, terminalAssistant, type HostConnectTarget,
} from "../shared/hostWorkspace";
import { chooseReferenceTarget } from "../shared/conversationReference";
import { setTerminalSession } from "../shared/terminalSessionRegistry";
import AgentSettingsModal from "../components/agents/AgentSettingsModal";
import WorkspaceSplitResize from "../components/WorkspaceSplitResize";
import { useWorkspaceSplitRatio } from "../hooks/useWorkspaceSplitRatio";
import {
  defaultSplitLeftFraction,
  splitLayoutKey,
  type WorkspaceSplitPaneKind,
} from "../shared/workspaceSplitRatio";
import { remoteDrafts } from "../shared/sftp";
import { RemoteFileEditor } from "../components/terminal/RemoteFileEditor";
import { discardDiagnosisText, hasReportDraft } from '../shared/terminalDiagnosis';
import { SshKeyForm, type KeyPrompt, type KeyUnlock } from "../components/terminal/SshKeyForm";
import { SshReconnect, archiveScreen, type SshState, type SshArchive } from "../components/terminal/sshReconnect";
import { TerminalBlocks } from "../components/terminal/terminalBlocks";
import TerminalCommandBar from "../components/terminal/TerminalCommandBar";
import TerminalAssist from "../components/terminal/TerminalAssist";
import { DEFAULT_TERMINAL_ASSIST } from "../shared/terminalSettings";
import type { AgentConfig } from "../shared/agent";
import TerminalSelectionTooltip from "../components/terminal/TerminalSelectionTooltip";
import TerminalContextMenu from "../components/terminal/TerminalContextMenu";
import TerminalSearchBar from "../components/terminal/TerminalSearchBar";
import TerminalSettingsTab, {
  type Section as TerminalSettingsSection,
} from "../components/terminal/TerminalSettingsTab";
import HostChatPanel from "../components/terminal/HostChatPanel";
import TerminalSidebar from "../components/terminal/TerminalSidebar";
import TerminalHostPicker from "../components/terminal/TerminalHostPicker";
import {
  buildSidebarGroups, hostFingerprint, matchingHost, offlineTab, quickHost,
  type SidebarGroup,
  type SidebarItem,
  type Tab,
} from "../components/terminal/terminalSidebarGroups";
import {
  type AppSettings,
  type SshHost,
  type SshCredential,
  type TerminalSettings,
  getDefaultAssistant,
} from "../shared/settings";
import {
  flushSettingsSave,
  flushSavedSshSettings,
  getSettingsSnapshot,
  setSettings as commitAppSettings,
  useSettings,
} from "../shared/settingsStore";
import {
  appendSshRecent,
  buildSshConnectionParams,
  resolveSshRecentTarget,
  type SshRecentEntry,
} from "../shared/terminalSettings";
import type { CursorStyle } from "../shared/terminalSettings";
import TerminalEmptyState from "../components/terminal/TerminalEmptyState";
import type { ChatTopic, TerminalBinding } from "../shared/chatSession";
import { takeTerminalCommands } from "../shared/panelHandoff";
import { abortTopicStream } from "../services/aiTransport/IpcChatTransport";
import { pasteTerminalText } from "../shared/terminalPaste";
import { captureTerminalSnapshot } from "../shared/terminalContext";

const api = window.electronAPI;

/** Map our CursorStyle to xterm.js option values (`beam` → `bar`). */
function toXtermCursorStyle(
  style: CursorStyle,
): "block" | "underline" | "bar" {
  return style === "beam" ? "bar" : style;
}

function quoteForUnix(p: string): string {
  return `'${p.replace(/'/g, "'\\''")}'`;
}

/** xterm 在隐藏或尚未完成 open 时，fit/scroll/refresh 会读到空的 dimensions。 */
function fitOpenedTerminal(xterm: TerminalType | null, fitAddon: TerminalFit | null) {
  if (!xterm || !fitAddon) return false;
  const host = xterm.element?.parentElement;
  if (!host || host.clientWidth < 2 || host.clientHeight < 2) return false;
  try {
    fitAddon.fit();
    return true;
  } catch {
    return false;
  }
}

function refreshOpenedTerminal(xterm: TerminalType | null, focus = false) {
  if (!xterm || xterm.rows < 1) return;
  try {
    xterm.refresh(0, xterm.rows - 1);
    if (focus) xterm.focus();
  } catch {
    /* renderer dimensions are not ready */
  }
}

function TerminalInstance({
  sessionLabel,
  onSearch,
  isActive,
  visible = isActive,
  tabId,
  cwd,
  launchCommand,
  sshHost,
  expectedFingerprint,
  savedHostId,
  terminalSettings,
  agent,
  topicId,
  onSessionReady,
  onConnectionPhase,
  onSessionEnd,
  onSessionExit,
  onSelectionChange,
  onTitleChange,
  onSearchAddonReady,
  onSearchAddonDispose,
  onContextMenu,
  requestPasteConfirm,
  fitKey,
  paneOrder,
  children,
  onMouseDown,
}: {
  sessionLabel: string;
  onSearch: () => void;
  isActive: boolean;
  visible?: boolean;
  tabId: string;
  paneOrder?: number;
  children?: React.ReactNode;
  onMouseDown?: () => void;
  cwd?: string;
  launchCommand?: string;
  sshHost?: SshHost;
  expectedFingerprint?: string;
  savedHostId?: string;
  terminalSettings: TerminalSettings;
  agent?: AgentConfig;
  topicId?: string;
  onSessionReady?: (tabId: string, sessionId: string, kind: "terminal" | "ssh") => void;
  onConnectionPhase: (id: string, phase: SshState["phase"]) => void;
  onSessionEnd?: (tabId: string, sessionId: string) => void;
  onSessionExit?: (tabId: string) => void;
  onSelectionChange?: (tabId: string, text: string, x: number, y: number) => void;
  onTitleChange?: (tabId: string, title: string) => void;
  onSearchAddonReady?: (tabId: string, xterm: TerminalType, searchAddon: SearchAddon) => void;
  onSearchAddonDispose?: (tabId: string) => void;
  onContextMenu?: (tabId: string, x: number, y: number) => void;
  requestPasteConfirm: (signal: AbortSignal) => Promise<boolean>;
  fitKey?: string;
}) {
  const terminalRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<TerminalFit | null>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const blocksRef = useRef<TerminalBlocks | null>(null);
  const [blocks, setBlocks] = useState<TerminalBlocks | null>(null);
  const sessionIdRef = useRef<string>("");
  const reconnect = useRef<SshReconnect | null>(null);
  const [connection, setConnection] = useState<SshState>();
  const [login, setLogin] = useState<{ target: string; submit: (password: string) => void }>();
  const passwordInput = useRef<HTMLInputElement>(null);
  const [keyLogin, setKeyLogin] = useState<{ prompt: KeyPrompt; submit: (answer: KeyUnlock) => void }>();
  useEffect(() => {
    if (connection?.phase !== "offline" || connection.blocked) return;
    const restart = (event: Event) => {
      const { action, id } = (event as CustomEvent).detail;
      if (action === "reconnect" && id === tabId) reconnect.current?.start("manual");
    };
    window.addEventListener("terminal:manage", restart);
    return () => window.removeEventListener("terminal:manage", restart);
  }, [tabId, connection?.phase, connection?.blocked]);
  const [archive, setArchive] = useState<SshArchive>();
  const [reading, setReading] = useState(false);
  const readingRef = useRef(false);
  const showHistory = (open: boolean) => {
    readingRef.current = open;
    setReading(open);
  };
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const searchFromKeyboard = useEffectEvent(onSearch);
  // Use a ref for settings so the main useEffect (terminal creation) doesn't
  // re-run on every settings change. Live updates are applied in a separate
  // useEffect below.
  const settingsRef = useRef(terminalSettings);
  settingsRef.current = terminalSettings;

  useEffect(() => {
    if (!terminalRef.current) return;

    const isSsh = Boolean(savedHostId || sshHost);
    const inputChannel = isSsh ? "ssh:input" : "pty:input";
    const resizeChannel = isSsh ? "ssh:resize" : "pty:resize";
    let isMounted = true;
    let sentSize: { cols: number; rows: number };
    const sizeForCreate = () => {
      const { cols, rows } = xtermRef.current!;
      sentSize = { cols, rows };
      return sentSize;
    };
    const syncSize = ({ cols, rows }: { cols: number; rows: number }) => {
      const sessionId = sessionIdRef.current;
      if (!sessionId || (sentSize.cols === cols && sentSize.rows === rows)) return;
      sentSize = { cols, rows };
      void api.invoke(resizeChannel, { sessionId, cols, rows });
    };
    const mountView = () => {
      let viewActive = true;
      const ts = settingsRef.current;

      const background = getComputedStyle(terminalRef.current).getPropertyValue("--terminal-bg").trim();
      const xterm = new Terminal({
        cursorBlink: true,
        fontSize: ts.fontSize,
        fontFamily: ts.fontFamily,
        scrollback: ts.scrollback,
        cursorStyle: toXtermCursorStyle(ts.cursorStyle),
        allowProposedApi: true, // SearchAddon decorations + unicode.activeVersion
        // Ambiguous-width glyphs (roman numerals, some CJK punctuation) need
        // horizontal rescale for GB18030-style column alignment.
        rescaleOverlappingGlyphs: true,
        lineHeight: 1.35,
        theme: {
          background,
          foreground: "#d7dcf1",
          cursor: "#cabaff",
          cursorAccent: background,
          selectionBackground: "rgba(171, 190, 222, 0.28)",
          selectionInactiveBackground: "rgba(171, 190, 222, 0.16)",
          black: "#373951", red: "#f78fa4", green: "#79ddbb", yellow: "#f4cb83",
          blue: "#89beff", magenta: "#b7a6ff", cyan: "#80d7db", white: "#d6d9ea",
          brightBlack: "#99a2bc", brightRed: "#ff858f", brightGreen: "#b0db8f", brightYellow: "#f6d597",
          brightBlue: "#85c8ff", brightMagenta: "#dc98f1", brightCyan: "#7bd6df", brightWhite: "#ffffff",
        },
      });

      const fitAddon = new TerminalFit(xterm);
      xterm.loadAddon(fitAddon);
      // Unicode 11 East-Asian Width: CJK, emoji, and newer wide chars occupy
      // 2 cells. Default Unicode 6 under-counts them and overlaps columns.
      const unicode11 = new Unicode11Addon();
      xterm.loadAddon(unicode11);
      xterm.unicode.activeVersion = "11";
      // WebLinksAddon: http/https URLs become clickable, opened via shell.openExternal.
      // Reuses the existing `selection:open_url` IPC channel rather than adding a
      // new `shell:openExternal` channel — same underlying handler, less surface.
      xterm.loadAddon(new WebLinksAddon((_event, uri) => {
        void api.invoke("selection:open_url", uri);
      }));
      // SearchAddon: Cmd+F 搜索终端缓冲区（含 scrollback）。装饰高亮所有匹配，
      // 柿色标当前匹配。registry 由父组件持有，搜索弹框通过它访问活跃 tab 的 addon。
      const searchAddon = new SearchAddon();
      xterm.loadAddon(searchAddon);
      onSearchAddonReady?.(tabId, xterm, searchAddon);
      xterm.open(terminalRef.current);
      fitOpenedTerminal(xterm, fitAddon);

      xtermRef.current = xterm;
      fitAddonRef.current = fitAddon;

      // Visual bell — CSS shake animation on the terminal element.
      xterm.onBell(() => {
        const bellEl = shellRef.current;
        if (!bellEl) return;
        bellEl.classList.remove("terminal-bell-shake");
        void bellEl.offsetWidth; // force reflow to restart animation
        bellEl.classList.add("terminal-bell-shake");
      });

      // Tab title from OSC 0/2 escape sequences (shell sets terminal title).
      xterm.onTitleChange((title) => {
        const trimmed = title?.trim();
        if (trimmed) {
          onTitleChange?.(tabId, trimmed.slice(0, 30));
        }
      });

      // OSC 52 remote clipboard sync (write-only, refuse read for safety).
      xterm.parser.registerOscHandler(52, (data) => {
        if (!viewActive || !sessionIdRef.current || data.startsWith("?")) return false; // reject read requests
        const b64 = data.includes(";") ? data.split(";").pop() ?? "" : data;
        if (!b64) return false;
        try {
          // atob returns raw bytes, not the UTF-8 text sent by the terminal.
          const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          void navigator.clipboard.writeText(text);
        } catch { /* ignore malformed base64 or invalid UTF-8 */ }
        return false;
      });

      const inputData = xterm.onData((data) => {
        if (viewActive && sessionIdRef.current && !readingRef.current) {
          const forwarded = blocksRef.current?.assist?.data(data) ?? data;
          if (forwarded) api.invoke(inputChannel, { sessionId: sessionIdRef.current, data: forwarded });
        }
      });

      const pasteFromClipboard = async () => {
        const original = sessionIdRef.current;
        if (!original || readingRef.current) return;
        const text = await navigator.clipboard.readText();
        if (!viewActive || sessionIdRef.current !== original) return;
        if (viewActive && sessionIdRef.current && !readingRef.current) {
          const pasted = await pasteTerminalText(xterm, text, async () =>
            await requestPasteConfirm(paste.signal) && viewActive && sessionIdRef.current === original && !readingRef.current);
          if (pasted && viewActive && sessionIdRef.current === original && isActiveRef.current) xterm.focus();
        }
      };

      xterm.attachCustomKeyEventHandler((event) => {
        if (viewActive && !readingRef.current && blocksRef.current?.assist?.key(event)) {
          event.preventDefault();
          event.stopPropagation();
          return false;
        }
        if (api.isWindows) {
          const action = windowsTerminalKey(event, xterm.hasSelection());
          if (!action) return true;
          event.stopPropagation();
          if (action === "shell") return true;
          event.preventDefault();
          if (event.repeat) return false;
          if (action === "copy") {
            const selection = xterm.getSelection();
            if (selection) void navigator.clipboard.writeText(selection);
          } else if (action === "paste") void pasteFromClipboard();
          else if (action === "search") searchFromKeyboard();
          else shellRef.current?.querySelector<HTMLButtonElement>(
            action === "history" ? ".tc-history-toggle" : ".tc-compose-toggle",
          )?.click();
          return false;
        }
        if (event.metaKey && event.type === "keydown") {
          if (event.code === "KeyH" && event.shiftKey && !event.altKey && !event.ctrlKey && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) shellRef.current?.querySelector<HTMLButtonElement>(".tc-history-toggle")?.click();
            return false;
          }
          if (event.key.toLowerCase() === "i" && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) shellRef.current?.querySelector<HTMLButtonElement>(".tc-compose-toggle")?.click();
            return false;
          }
          if (event.key === "c") {
            const selection = xterm.getSelection();
            if (selection) {
              navigator.clipboard.writeText(selection);
              return false;
            }
          }
          if (event.key === "v") {
            // 必须显式 preventDefault：attachCustomKeyEventHandler 返回 false
            // 只阻止 xterm 自身的键盘处理，不会阻止浏览器原生 paste 事件。
            // 否则浏览器仍会触发 paste → xterm onData → 再次写入 PTY，导致粘贴双份。
            event.preventDefault();
            void pasteFromClipboard();
            return false;
          }
          if (event.key === "k") {
            event.preventDefault();
            event.stopPropagation(); // Do not also open the workspace palette.
            if (!sessionIdRef.current) return false;
            blocksRef.current?.clear();
            xterm.clear();
            return false;
          }
        }
        return true;
      });

      const el = shellRef.current;
      const handleMouseUp = (e: MouseEvent) => {
        if (!(e.target instanceof Element) || !e.target.closest(".xterm")) return;
        const selection = xterm.getSelection();
        if (selection?.trim() && el) {
          // copyOnSelect — write to clipboard immediately on selection.
          navigator.clipboard.writeText(selection);
          const viewport = terminalRef.current?.parentElement;
          if (!viewport) return;
          const rect = viewport.getBoundingClientRect();
          if (sessionIdRef.current) onSelectionChange?.(tabId, selection, e.clientX - rect.left, e.clientY - rect.top);
        }
      };
      const handleMouseDown = (e: MouseEvent) => {
        if (e.target instanceof Element && e.target.closest(".terminal-selection-tooltip")) return;
        onSelectionChange?.(tabId, "", 0, 0);
      };
      // Middle-click paste.
      const handleAuxClick = (e: MouseEvent) => {
        if (e.button === 1 && e.target instanceof Element && e.target.closest(".xterm")) {
          e.preventDefault();
          void pasteFromClipboard();
        }
      };
      // Only local terminals accept literal paths. SSH drops open a transfer draft.
      const handleDrop = (e: DragEvent) => {
        clearDrag();
        if (e.target instanceof Element && e.target.closest(".terminal-tools, .remote-editor")) return;
        e.preventDefault();
        const files = e.dataTransfer?.files;
        if (!files?.length) return;
        if (isSsh) {
          if (!sessionIdRef.current || readingRef.current) {
            warning("请先连接 SSH 并返回当前终端");
            return;
          }
          window.dispatchEvent(new CustomEvent("sftp:drop", {
            detail: { sessionId: sessionIdRef.current, files: Array.from(files) },
          }));
          return;
        }
        const paths: string[] = [];
        for (const f of Array.from(files)) {
          const fp =
            api.getPathForFile?.(f) || (f as File & { path?: string }).path;
          if (fp) paths.push(fp);
        }
        if (readingRef.current || !paths.length || !sessionIdRef.current) return;
        const quoted = paths.map(quoteForUnix).join(" ");
        api.invoke(inputChannel, { sessionId: sessionIdRef.current, data: quoted });
      };
      const clearDrag = () => el?.classList.remove("sf-drag");
      const handleDragOver = (e: DragEvent) => {
        e.preventDefault();
        if (e.target instanceof Element && e.target.closest(".terminal-tools, .remote-editor")) return clearDrag();
        if (isSsh && e.dataTransfer?.types.includes("Files")) el?.classList.add("sf-drag");
      };
      // 右键上下文菜单 — 拦截浏览器默认行为，把坐标交给父组件渲染菜单。
      const handleContextMenu = (e: MouseEvent) => {
        if (e.target instanceof Element && e.target.closest(".terminal-command-bar, .tc-gutter, .terminal-tools, .remote-editor, .terminal-search-bar, .terminal-selection-tooltip")) return;
        e.preventDefault();
        if (!sessionIdRef.current || readingRef.current) return;
        onContextMenu?.(tabId, e.clientX, e.clientY);
      };
      el?.addEventListener("mouseup", handleMouseUp);
      el?.addEventListener("mousedown", handleMouseDown);
      el?.addEventListener("auxclick", handleAuxClick);
      el?.addEventListener("dragleave", clearDrag);
      el?.addEventListener("drop", handleDrop);
      el?.addEventListener("dragover", handleDragOver);
      el?.addEventListener("contextmenu", handleContextMenu);

      let resizeTimer: ReturnType<typeof setTimeout>;
      const resizeObserver = new ResizeObserver(() => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          if (viewActive) fitOpenedTerminal(xterm, fitAddon);
        }, 100);
      });
      resizeObserver.observe(terminalRef.current);

      xterm.onResize(syncSize);

      return () => {
        viewActive = false;
        blocksRef.current?.dispose();
        blocksRef.current = null;
        inputData.dispose();
        el?.removeEventListener("mouseup", handleMouseUp);
        el?.removeEventListener("mousedown", handleMouseDown);
        el?.removeEventListener("auxclick", handleAuxClick);
        el?.removeEventListener("dragleave", clearDrag);
        el?.removeEventListener("drop", handleDrop);
        el?.removeEventListener("dragover", handleDragOver);
        el?.removeEventListener("contextmenu", handleContextMenu);
        resizeObserver.disconnect();
        clearTimeout(resizeTimer);
        // 先从父组件 registry 注销，再 dispose xterm。父组件若正持有该 tab 的
        // searchAddon 引用（例如搜索弹框打开中），需要在此之前清掉，避免 dispose
        // 后调用已失效的 addon。
        onSearchAddonDispose?.(tabId);
        xterm.dispose();
        xtermRef.current = null;
        fitAddonRef.current = null;
        sessionIdRef.current = "";
      };
    };
    let hostLabel: string | undefined;
    let paste = new AbortController();
    let releaseView = mountView();
    let archiveReady = Promise.resolve();
    const attach = (sessionId: string, reconnected = false) => {
      if (reconnected) {
        const focused = terminalRef.current?.contains(document.activeElement);
        paste = new AbortController();
        releaseView();
        releaseView = mountView();
        if (focused && isActiveRef.current && !readingRef.current) xtermRef.current?.focus();
        const now = new Date().toLocaleTimeString();
        xtermRef.current!.writeln(`── ${now} 已重新连接 · 新 Shell ──`);
      }
      const controller = new TerminalBlocks(xtermRef.current!, gutterRef.current!, tabId, sessionId);
      blocksRef.current = controller;
      setBlocks(controller);
      // Layout can change while the PTY is starting or SSH is authenticating.
      // No resize could be sent until we had a session ID.
      sessionIdRef.current = sessionId;
      syncSize(xtermRef.current!);
      onSessionReady?.(tabId, sessionId, isSsh ? "ssh" : "terminal");
    };
    const end = (id: string, exited: boolean) => {
      const term = xtermRef.current;
      const controller = blocksRef.current;
      sessionIdRef.current = "";
      paste.abort();
      if (term && controller && isSsh && !exited) {
        term.options.disableStdin = true;
        const buffer = term.buffer.normal;
        const wasReading = buffer.viewportY < buffer.baseY;
        const current = controller.state?.current;
        const history = current ? [current,...controller.history] : controller.history;
        const commands = history.map(row => ({ row, line:controller.get(row.commandId)?.start.line ?? -1 }));
        archiveReady = new Promise<void>(resolve => term.write("", resolve)).then(() => {
          if (!isMounted || xtermRef.current !== term) return;
          const snapshot = archiveScreen(term,id,commands);
          if (snapshot.lines.some(line => line.trim())) setArchive({...snapshot,host:hostLabel});
          if (wasReading) showHistory(true);
        });
      }
      controller?.dispose();
      blocksRef.current = null;
      setBlocks(null);
      onSessionEnd?.(tabId,id);
      if (exited) onSessionExit?.(tabId);
    };
    const output = (frame: import("../shared/terminalDiagnosis").TerminalOutput) => {
      if (frame.sessionId === sessionIdRef.current) blocksRef.current?.write(frame);
    };
    let offOutput: (() => void) | undefined;
    let offExit: (() => void) | undefined;
    if (isSsh) {
      let cancelPassword: (() => void) | undefined;
      const driver = new SshReconnect({
        async connect(dial) {
          await archiveReady;
          if (savedHostId) await flushSavedSshSettings();
          if (!isMounted || !driver.owns(dial.attemptId)) return {};
          const settings = getSettingsSnapshot();
          const host = savedHostId ? settings.sshHosts.find(entry => entry.id === savedHostId) : sshHost;
          if (!host) throw new Error("已保存的 SSH 主机不存在");
          hostLabel = host.user+"@"+host.host;
          const params = savedHostId ? undefined : buildSshConnectionParams(host, settings.sshCredentials);
          if (api.isWindows && params?.authMethod === "password" && !host.credentialId && !params.password) {
            // Only the pending dial receives this password. Never put it on a host,
            // in recent connections or in the terminal's input/output stream.
            const password = await new Promise<string | undefined>(resolve => {
              cancelPassword = () => resolve(undefined);
              setLogin({ target: hostLabel + ":" + host.port, submit: resolve });
            });
            cancelPassword = undefined;
            if (!isMounted || !driver.owns(dial.attemptId) || !password) return {};
            params.password = password;
          }
          const request = { ...params, ...dial, savedHostId, expectedFingerprint, tabId, cwd };
          const first = api.invoke("ssh:create", { ...request, ...sizeForCreate() });
          if (!api.isWindows) return first;
          const result = await first as { keyPrompt?: KeyPrompt; error?: string };
          const prompt = result.keyPrompt;
          if (!prompt || !isMounted || !driver.owns(dial.attemptId)) return result;
          const keyUnlock = await new Promise<KeyUnlock | undefined>(resolve => {
            cancelPassword = () => resolve(undefined);
            setKeyLogin({ prompt, submit: resolve });
          });
          cancelPassword = undefined;
          if (!keyUnlock || !isMounted || !driver.owns(dial.attemptId)) return {};
          if (savedHostId) await flushSavedSshSettings();
          if (!isMounted || !driver.owns(dial.attemptId)) return {};
          return api.invoke("ssh:create", { ...request, ...sizeForCreate(), keyUnlock });
        },
        kill: args => {
          cancelPassword?.();
          if (isMounted) {
            setLogin(undefined);
            setKeyLogin(undefined);
          }
          void api.invoke("ssh:kill",{...args,tabId}).catch(() => {});
        },
        ready:attach, output, end, change: state => {
          setConnection(state);
          onConnectionPhase(tabId, state.phase);
        },
      });
      reconnect.current = driver;
      offOutput = api.onSshOutput?.(frame => driver.output(frame), tabId);
      offExit = api.onSshExit?.(event => driver.exit(event), tabId);
      queueMicrotask(() => void driver.start());
    } else {
      offOutput = api.onPtyOutput?.(output, tabId);
      offExit = api.onPtyExit?.(({sessionId}) => {
        if (sessionId !== sessionIdRef.current) return;
        if (!launchCommand) xtermRef.current?.write("\r\n[进程已退出]\r\n");
        end(sessionId,true);
      }, tabId);
      const {cols,rows} = sizeForCreate();
      void api.invoke("pty:create",{tabId,cols,rows,cwd:cwd || undefined,
        initialCommand:launchCommand ? launchCommand+"\r" : undefined}).then(result => {
        const {sessionId,error} = result as {sessionId?:string;error?:string};
        if (!isMounted) {
          if (sessionId) void api.invoke("pty:kill",{sessionId});
        } else if (error) xtermRef.current?.writeln("[创建进程失败: " + error + "]");
        else if (sessionId) attach(sessionId);
      }).catch(err => { if (isMounted) xtermRef.current?.writeln("[创建进程失败: " + err.message + "]"); });
    }
    return () => {
      isMounted = false;
      offOutput?.();
      offExit?.();
      const id = sessionIdRef.current;
      paste.abort();
      reconnect.current?.dispose();
      reconnect.current = null;
      if (id && !isSsh) void api.invoke("pty:kill",{sessionId:id});
      if (id) onSessionEnd?.(tabId,id);
      releaseView();
    };
  }, [cwd, launchCommand, expectedFingerprint, savedHostId, sshHost, onConnectionPhase, onSessionEnd, onSessionExit, onSessionReady, onSelectionChange, onTitleChange, tabId, onSearchAddonReady, onSearchAddonDispose, onContextMenu, requestPasteConfirm]);

  // Apply terminal settings live without recreating the terminal.
  // xterm.js 6.0 supports runtime mutation of these options.
  useEffect(() => {
    const xterm = xtermRef.current;
    if (!xterm) return;
    xterm.options.fontSize = terminalSettings.fontSize;
    xterm.options.fontFamily = terminalSettings.fontFamily;
    xterm.options.scrollback = terminalSettings.scrollback;
    xterm.options.cursorStyle = toXtermCursorStyle(terminalSettings.cursorStyle);
    fitOpenedTerminal(xterm, fitAddonRef.current);
  }, [terminalSettings]);

  useEffect(() => {
    if (!visible || !terminalRef.current || !fitAddonRef.current) return;

    const el = terminalRef.current;

    const doFit = () => {
      const xterm = xtermRef.current;
      if (!fitOpenedTerminal(xterm, fitAddonRef.current) || !xterm) return;
      refreshOpenedTerminal(xterm);
      requestAnimationFrame(() => {
        // Second pass after reflow settles, then refresh. Focus only when this pane is focused.
        if (xtermRef.current === xterm) refreshOpenedTerminal(xterm, isActiveRef.current && !readingRef.current);
      });
    };

    if (el.clientWidth > 0 && el.clientHeight > 0) {
      doFit();
      return;
    }

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
          doFit();
          ro.disconnect();
          break;
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => {
      const xterm = xtermRef.current;
      if (!fitOpenedTerminal(xterm, fitAddonRef.current) || !xterm) return;
      refreshOpenedTerminal(xterm);
    }, 240);
    return () => window.clearTimeout(timer);
  }, [fitKey, visible]);

  useEffect(() => {
    if (!isActive || readingRef.current || shellRef.current?.querySelector(".ta-panel :focus")) return;
    if (keyLogin) shellRef.current?.querySelector<HTMLInputElement>(".ssh-key-login input")?.focus();
    else if (login) passwordInput.current?.focus();
    else xtermRef.current?.focus();
  }, [isActive, login, keyLogin]);

  return (
    <div
      ref={shellRef}
      className={`terminal-instance${visible ? " active" : ""}${isActive ? " focused" : ""}`}
      data-split-side={paneOrder == null ? undefined : paneOrder === 0 ? "left" : "right"}
      style={paneOrder == null ? undefined : { order: paneOrder }}
      onMouseDown={onMouseDown}
    >
      {/* xterm 必须挂在无 padding 的内容盒上。FitAddon 读的是父元素 border-box，
          padding 留在外层时画面会按外框尺寸布局，再被内边距挤偏。 */}
      {(savedHostId || sshHost) && <RemoteFileEditor tabId={tabId} sessionId={blocks?.sessionId} active={isActive} />}
      <div className="terminal-viewport">
        <div ref={gutterRef} className="tc-gutter" role="group" aria-label="命令标记" />
        <div ref={terminalRef} className="terminal-xterm-host" />
        {blocks && <TerminalAssist key={blocks.sessionId + ":" + agent?.id} blocks={blocks} active={visible && !reading}
          prefs={terminalSettings.assist ?? DEFAULT_TERMINAL_ASSIST} agent={agent} topicId={topicId}/>}

        {children}
        {keyLogin && <SshKeyForm prompt={keyLogin.prompt}
          cancel={() => reconnect.current?.cancel()}
          submit={answer => {
            setKeyLogin(undefined);
            keyLogin.submit(answer);
          }} />}
        {login && (
          <form className="ssh-login" autoComplete="off" onSubmit={event => {
            event.preventDefault();
            const input = passwordInput.current;
            if (!input?.value) return;
            login.submit(input.value);
            input.value = "";
            setLogin(undefined);
          }} onKeyDown={event => {
            event.stopPropagation();
            if (event.key === "Escape") reconnect.current?.cancel();
          }}>
            <label>
              <strong>SSH 登录</strong>
              <bdi>{login.target}</bdi>
              <input ref={passwordInput} type="password" aria-label="SSH 登录密码" placeholder="输入密码"
                autoComplete="off" required />
            </label>
            <small>仅用于本次登录，重新连接时需再次输入。</small>
            <div>
              <Button type="button" variant="ghost" onClick={() => reconnect.current?.cancel()}>取消</Button>
              <Button type="submit">连接</Button>
            </div>
          </form>
        )}
      </div>
      {!login && !keyLogin && connection && connection.phase !== "connected" && <div className="terminal-command-bar ssh-status" role="status">
        <span title={connection.message}>{connection.message}</span>
        {connection.phase !== "offline"
          ? <button onClick={() => reconnect.current?.cancel()}>取消</button>
          : !connection.blocked && <button className="tc-cta" onClick={() => reconnect.current?.start("manual")}>重新连接</button>}
      </div>}
      {blocks && reading && archive && <PreviousShell archive={archive} close={() => {
        showHistory(false);
        xtermRef.current?.focus();
      }}/>}
      {blocks && <TerminalCommandBar assistant={agent} analysis={terminalSettings.assist?.analysis ?? true} sessionLabel={sessionLabel} onSearch={onSearch}
        previous={archive ? () => { xtermRef.current?.blur(); showHistory(true); } : undefined} key={blocks.sessionId} blocks={blocks} visible={visible}
        focusTerminal={() => {
          if (sessionIdRef.current === blocks.sessionId && shellRef.current?.getClientRects().length) xtermRef.current?.focus();
        }}
        screen={() => xtermRef.current ? captureTerminalSnapshot(xtermRef.current, "screen") : undefined} />}
    </div>
  );
}

function PreviousShell({archive,close}: {archive:SshArchive;close:()=>void}) {
  const view = useRef<HTMLPreElement>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState(-1);
  function reveal(index: number) {
    const element = view.current;
    if (element) element.scrollTop = index * parseFloat(getComputedStyle(element).lineHeight);
  }
  useEffect(() => reveal(archive.anchor),[archive]);
  const matches = query ? archive.lines.flatMap((line,i) => line.toLowerCase().includes(query.toLowerCase()) ? [i] : []) : [];
  function next() {
    const line = matches.find(i => i>found) ?? matches[0];
    if (line != null) {setFound(line); reveal(line);}
  }
  return <section className="ssh-archive" aria-label="上次连接" onKeyDown={e => {
    if (e.key === "Escape") { e.stopPropagation(); close(); }
  }}>
    <header><strong>上次连接 · {archive.host && archive.host+" · "}{new Date(archive.time).toLocaleTimeString()}</strong>
      <span>只读{archive.truncated && " · 已截断"}</span>
      <button onClick={close}>返回当前终端</button></header>
    <div>
      <select aria-label="上次命令" value="" onChange={e => reveal(Number(e.target.value))}>
        <option value="">定位命令</option>
        {archive.commands.map(({row,line}) => <option key={row.commandId} value={line} disabled={line<0 || line>=archive.lines.length}>
          {new Date(row.startedAt).toLocaleTimeString()} · {row.source === "agent" ? "Pi " : ""}{row.label ?? "命令"} · {row.exitCode ?? "结果未知"}
        </option>)}
      </select>
      <input autoFocus aria-label="搜索上次输出" placeholder="搜索上次输出" value={query}
        onChange={e => {setQuery(e.target.value);setFound(-1);}} onKeyDown={e => { if (e.key==="Enter") next(); }}/>
      <button disabled={!matches.length} onClick={next}>{query ? matches.length+" 处 · 下一个" : "查找"}</button>
    </div>
    <pre ref={view}>{archive.lines.map((text,i) => <span key={i} className={found===i ? "selected" : ""}>{text}{"\n"}</span>)}</pre>
  </section>;
}

export default function TerminalPage({
  isActive = false,
  hideSidebar = false,
  splitWithChat = false,
  visibleTabIds,
  focusedTabId = null,
}: {
  isActive?: boolean;
  hideSidebar?: boolean;
  splitWithChat?: boolean;
  visibleTabIds?: string[];
  focusedTabId?: string | null;
}) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>("");
  const [companionTabId, setCompanionTabId] = useState<string>("");
  const pageRef = useRef<HTMLDivElement>(null);
  const [pageWidth, setPageWidth] = useState(0);

  useEffect(() => {
    const sessions = tabs
      .filter((tab) => tab.kind !== "settings")
      .map((tab) => ({ id: tab.id, title: tab.title || "终端" }));
    (window as Window & { __dfTerminals?: Array<{ id: string; title: string }> }).__dfTerminals = sessions;
    publishWorkspaceStatus({ terminalCount: sessions.length });
  }, [tabs]);

  useEffect(() => {
    const onSelect = (event: Event) => {
      const tabId = (event as CustomEvent<string>).detail;
      if (tabId) setActiveTabId(tabId);
    };
    window.addEventListener("terminal:select", onSelect);
    return () => window.removeEventListener("terminal:select", onSelect);
  }, []);

  useEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const update = () => setPageWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const [awaitingReconnect, setAwaitingReconnect] = useState<Set<string>>(new Set());
  const recoveredTabIds = useRef(new Set<string>());
  const [settingsSectionRequest, setSettingsSectionRequest] = useState<{
    section: TerminalSettingsSection;
    nonce: number;
  }>({ section: "appearance", nonce: 0 });
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(
    () => localStorage.getItem("df_terminal_sidebar_collapsed") === "1",
  );
  const [hostEditRequest, setHostEditRequest] = useState<{ hostId: string; nonce: number }>({
    hostId: "",
    nonce: 0,
  });
  const [recover] = useState(createTerminalRecovery);
  const [recovery, setRecovery] = useState<{ ready: boolean; unresolvedTabIds?: string[] }>({ ready: false });
  const [bindingTopic, setBindingTopic] = useState<ChatTopic | null>(null);
  const [topics, setTopics] = useState<ChatTopic[]>([]);
  /** 建会话期间忽略重复触发：双击「新建对话」会留下两个空 topic。 */
  const creatingTopicRef = useRef(false);
  const [activityAt, setActivityAt] = useState<Record<string, number>>({});
  const [topicStatus, setTopicStatus] = useState<
    Record<string, { streaming: boolean; awaiting: boolean }>
  >({});
  const [picker, setPicker] = useState<{
    mode: "terminal" | "conversation";
    style: React.CSSProperties;
  } | null>(null);
  const [selectionTip, setSelectionTip] = useState<{
    text: string;
    x: number;
    y: number;
    tabId: string;
    sessionId?: string;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    sessionId?: string;
    x: number;
    y: number;
    tabId: string;
  } | null>(null);
  const settings = useSettings();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const nextTabIndex = useRef(1);
  const sessionMapRef = useRef<Map<string, { sessionId: string; kind: "terminal" | "ssh" }>>(new Map());
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const pendingCommandMapRef = useRef<Map<string, string[]>>(new Map());
  // SearchAddon registry — 每个 tab 创建终端时注册 { xterm, searchAddon }，
  // 卸载时移除。Cmd+F 时从 registry 取当前 tab 的 addon 引用存入 state，
  // 搜索弹框从 state 读（不在渲染期读 ref，避免 react-hooks/refs 警告）。
  // registry 用 ref：xterm 实例不可序列化，且注册/注销不应触发重渲染。
  const searchRegistryRef = useRef<Map<string, { xterm: TerminalType; searchAddon: SearchAddon }>>(new Map());
  const [searchEntry, setSearchEntry] = useState<{ xterm: TerminalType; searchAddon: SearchAddon } | null>(null);

  const handleSettingsChange = useCallback((patch: Partial<AppSettings>) => {
    commitAppSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const pasteCommandToTab = useCallback((tabId: string, command: string, expectedId?: string) => {
    const session = sessionMapRef.current.get(tabId);
    if (expectedId && expectedId !== session?.sessionId) return false;
    if (!session) {
      const tab = tabsRef.current.find(t => t.id === tabId);
      if (tab?.kind !== "terminal" || tab.offline) return false;
      const queue = pendingCommandMapRef.current.get(tabId) ?? [];
      queue.push(command);
      pendingCommandMapRef.current.set(tabId, queue);
      return false;
    }

    const channel = session.kind === "ssh" ? "ssh:input" : "pty:input";
    api.invoke(channel, { sessionId: session.sessionId, data: command });
    return true;
  }, []);

  const flushPendingCommands = useCallback((tabId: string) => {
    const session = sessionMapRef.current.get(tabId);
    if (!session) return;

    const queue = pendingCommandMapRef.current.get(tabId);
    if (!queue?.length) return;

    pendingCommandMapRef.current.delete(tabId);
    const channel = session.kind === "ssh" ? "ssh:input" : "pty:input";
    for (const command of queue) {
      api.invoke(channel, { sessionId: session.sessionId, data: command });
    }
  }, []);

  const handleConnectionPhase = useCallback((id: string, phase: SshState["phase"]) => {
    setTabs(prev => prev.map(tab => tab.id === id && !tab.offline && tab.phase !== phase
      ? { ...tab, phase } : tab));
  }, []);

  const handleSessionReady = useCallback(
    (tabId: string, sessionId: string, kind: "terminal" | "ssh") => {
      sessionMapRef.current.set(tabId, { sessionId, kind });
      setTerminalSession(tabId, sessionId);
      if (kind === "terminal") flushPendingCommands(tabId);
      else pendingCommandMapRef.current.delete(tabId);
    },
    [flushPendingCommands],
  );

  const handleSessionEnd = useCallback((tabId: string, id: string) => {
    if (sessionMapRef.current.get(tabId)?.sessionId !== id) return;
    setContextMenu(menu => menu?.tabId === tabId ? null : menu);
    setSelectionTip(tip => tip?.tabId === tabId ? null : tip);
    sessionMapRef.current.delete(tabId);
    pendingCommandMapRef.current.delete(tabId);
    setTerminalSession(tabId, null, id);
  }, []);

  // 仅正常退出时自动关闭 SSH 标签。用 ref 持有 activeTabId 保持稳定 identity，
  // 否则 activeTabId 变化会让 TerminalInstance 的 useEffect 重建终端。
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  /** 唯一激活入口：切 tab 同时记录活跃时间，供左栏按主机分组排序。 */
  const activateTab = useCallback((id: string) => {
    setActiveTabId(id);
    setActivityAt((prev) => ({ ...prev, [id]: Date.now() }));
  }, []);

  /** 纯过滤：只返回新列表。副作用统一由 closeTabById 处理，
      避免在 setTabs 的 updater 里调用 setState（StrictMode 会双调用 updater）。 */
  const removeTabFromList = useCallback((prev: Tab[], id: string): Tab[] => {
    return prev.some((t) => t.id === id)
      ? prev.filter((t) => t.id !== id)
      : prev;
  }, []);

  const closeTabById = useCallback((id: string) => {
    const prev = tabsRef.current;
    const idx = prev.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const nextTabs = prev.filter((t) => t.id !== id);
    const closed = prev[idx];
    pendingCommandMapRef.current.delete(id);
    discardDiagnosisText(id);
    forgetTerminalAgent(id);
    if (getSettingsSnapshot().workspaceResources?.terminalAgents?.[id] ||
        getSettingsSnapshot().workspaceResources?.associations[id]) {
      updateResources(data => {
        const terminalAgents = { ...data.terminalAgents };
        const associations = { ...data.associations };
        delete terminalAgents[id];
        delete associations[id];
        return { ...data,terminalAgents,associations };
      });
    }
    recoveredTabIds.current.delete(id);
    setAwaitingReconnect((prev) => { const next = new Set(prev); next.delete(id); return next; });
    if (closed.kind === "terminal" || closed.kind === "ssh") {
      void api.invoke("ai:terminal:clear_sudo", { tabId: id });
    }
    setTabs((current) => removeTabFromList(current, id));

    // 设置页每次重新打开都是新的：清掉上一次的跳转/编辑请求，
    // 否则挂载时 effect 会拿着旧 nonce 再弹一次编辑窗。
    if (closed.kind === "settings") {
      setHostEditRequest({ hostId: "", nonce: 0 });
      setSettingsSectionRequest({ section: "appearance", nonce: 0 });
    }

    if (closed.topicId) {
      const topicId = closed.topicId;
      setTopicStatus((statuses) => {
        if (!(topicId in statuses)) return statuses;
        const next = { ...statuses };
        delete next[topicId];
        return next;
      });
    }
    setActivityAt((activity) => {
      if (!(id in activity)) return activity;
      const next = { ...activity };
      delete next[id];
      return next;
    });

    const hasSession = nextTabs.some(
      (t) => t.kind === "terminal" || t.kind === "ssh",
    );
    if (!hasSession) {
      setSearchEntry(null);
      setSelectionTip(null);
      setContextMenu(null);
    }
    if (nextTabs.length === 0) {
      setActiveTabId("");
      setPicker(null);
      nextTabIndex.current = 1;
      return;
    }
    if (activeTabIdRef.current === id) {
      activateTab(nextTabs[Math.max(0, idx - 1)].id);
    }
  }, [activateTab, removeTabFromList]);

  const topicsRef = useRef(topics);
  useEffect(() => { topicsRef.current = topics; }, [topics]);
  const disconnectBound = useCallback((tabId: string) => {
    const { topic } = workspaceTerminalTopic(tabId, topicsRef.current, "browse");
    if (!topic) return false;
    pendingCommandMapRef.current.delete(tabId);
    if (activeTabIdRef.current === tabId) setSearchEntry(null);
    void api.invoke("ai:terminal:clear_sudo", { tabId });
    setTabs(prev => prev.map(tab => tab.id === tabId ? offlineTab(topic) : tab));
    return true;
  }, []);

  const handleSessionExit = useCallback((tabId: string) => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab) return;
    if (remoteDrafts.has(tabId)) return;
    if (hasReportDraft(tabId) || recoveredTabIds.current.has(tabId)) {
      setAwaitingReconnect((prev) => new Set([...prev, tabId]));
      return;
    }
    if (disconnectBound(tabId)) return;
    const autoClose = tab.kind === "ssh" || Boolean(tab.launchCommand);
    if (!autoClose) return;
    closeTabById(tabId);
  }, [closeTabById, disconnectBound]);

  useEffect(() => window.electronAPI.onTerminalContextRequest?.(({ id, tabId, sessionId, mode }) => {
    const terminal = searchRegistryRef.current.get(tabId)?.xterm;
    const matches = () => sessionMapRef.current.get(tabId)?.sessionId === sessionId &&
      searchRegistryRef.current.get(tabId)?.xterm === terminal;
    const reply = () => {
      const available = Boolean(terminal && matches());
      const snapshot = available && terminal ? captureTerminalSnapshot(terminal, mode) : undefined;
      void window.electronAPI.invoke("terminal:context:reply", {
        id, sessionId, available, snapshot: snapshot && { ...snapshot, sessionId },
      });
    };
    if (terminal && matches()) terminal.write("", reply);
    else reply();
  }), []);

  const handleOpenSettings = useCallback(
    (section?: TerminalSettingsSection) => {
      const tab = section === "appearance" ? "terminal" : section === "credentials" ? "credentials" : "ssh";
      openWorkspaceSettings({ tab });
    },
    [],
  );

  const defaultAgentId = getDefaultAssistant(settings)?.id ?? null;
  const [agentSettingsOpen, setAgentSettingsOpen] = useState(false);
  const [editingTopicAgentId, setEditingTopicAgentId] = useState<string | null>(null);

  // 侧栏分组标题的编辑按钮：跳到终端设置的 SSH 分区并弹出该主机的编辑窗。
  const handleEditHostFromSidebar = useCallback(
    (hostId: string) => {
      openWorkspaceSettings({ tab: "ssh", hostId });
    },
    [],
  );

  const handleConnectSsh = useCallback((hostId: string, options?: { title?: string; cwd?: string }) => {
    const host = settings.sshHosts.find((h) => h.id === hostId);
    if (!host) return "";
    const newId = `ssh_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    setTabs((prev) => [...prev, { id: newId, title: options?.title || host.name, cwd: options?.cwd, kind: "ssh", sshHostId: hostId }]);
    activateTab(newId);
    handleSettingsChange({ sshRecent: appendSshRecent(settings.sshRecent, host) });
    return newId;
  }, [settings.sshHosts, settings.sshRecent, handleSettingsChange, activateTab]);

  // 快速连接：临时主机不持久化，直接挂到 Tab 上建立 SSH 会话
  const handleQuickConnect = useCallback((host: SshHost) => {
    const newId = `ssh_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const title = host.name || `${host.user}@${host.host}`;
    setTabs((prev) => [...prev, { id: newId, title, kind: "ssh", sshHost: host }]);
    activateTab(newId);
    if (!api.isWindows || (!host.password && !host.proxyJumpPassword)) {
      handleSettingsChange({ sshRecent: appendSshRecent(settings.sshRecent, host) });
    }
    return newId;
  }, [settings.sshRecent, handleSettingsChange, activateTab]);

  const handleOpenRecent = useCallback(
    (entry: SshRecentEntry) => {
      const target = resolveSshRecentTarget(entry, settings.sshHosts);
      if (target.type === "saved") {
        void connectHostWorkspace({ kind: "host", hostId: target.id });
        return;
      }
      void connectHostWorkspace({ kind: "quick", host: target.host });
    },
    [settings.sshHosts, handleConnectSsh, handleQuickConnect],
  );

  const refreshTopics = useCallback(async () => {
    const result = await recover(() => ({
      workspace: getWorkspaceTabs(), tabs: tabsRef.current, activeTopicId: getWorkspaceNav().chat.activeTopicId,
    }));
    if (!result) return null;
    const { topics, restored, awaiting, selected, progress } = result;
    if (topics) setTopics(topics);
    if (awaiting.length) {
      for (const id of awaiting) recoveredTabIds.current.add(id);
      setAwaitingReconnect(prev => new Set([...prev, ...awaiting]));
    }
    if (restored.length) {
      setTabs(prev => [...prev, ...restored.filter(tab => !prev.some(t => t.id === tab.id))]);
      setActiveTabId(prev => prev || selected);
    }
    setRecovery(progress);
    return topics;
  }, [recover]);

  // 旧版独立主机对话会被级联删除，绑定终端的历史仍保留。
  const sshHostsKey = settings.sshHosts.map((h) => h.id).join(",");
  useEffect(() => {
    void refreshTopics();
  }, [sshHostsKey, refreshTopics]);

  const openConversationTab = useCallback(
    (topic: ChatTopic) => {
      const existing = tabsRef.current.find(
        (t) => t.kind === "host-chat" && t.topicId === topic.id,
      );
      if (existing) {
        activateTab(existing.id);
        return;
      }
      const newId = `hostchat_${Date.now()}`;
      setTabs((prev) => [
        ...prev,
        {
          id: newId,
          title: topic.name || "新对话",
          kind: "host-chat",
          topicId: topic.id,
        },
      ]);
      activateTab(newId);
    },
    [activateTab],
  );

  const handleNewConversation = useCallback(
    async (hostId: string) => {
      if (creatingTopicRef.current) return;
      creatingTopicRef.current = true;
      try {
        const agent = getDefaultAssistant(settings);
        const result = (await api.invoke("chat:topics:create", {
          name: "",
          agentId: agent?.id,
          chatMode: agent?.chatMode ?? "normal",
          knowledgeBaseIds: agent?.knowledgeBaseIds || [],
          hostId,
        })) as { ok?: boolean; topic?: ChatTopic };
        if (!result?.ok || !result.topic) {
          // 主机可能已被删除：刷新一次让列表收敛，不建标签。
          void refreshTopics();
          return;
        }
        await refreshTopics();
        openConversationTab(result.topic);
        window.dispatchEvent(new CustomEvent("chat:topics-changed"));
      } finally {
        creatingTopicRef.current = false;
      }
    },
    [openConversationTab, refreshTopics, settings],
  );

  // 本机对话：使用当前默认助手，带 origin="terminal" 标记，只属于终端页。
  const handleNewLocalConversation = useCallback(async () => {
    if (creatingTopicRef.current) return;
    creatingTopicRef.current = true;
    try {
      const defaultAgent = getDefaultAssistant(settings);
      const result = (await api.invoke("chat:topics:create", {
        name: "",
        agentId: defaultAgent?.id,
        chatMode: defaultAgent?.chatMode ?? "normal",
        // 标记归属：这类会话只出现在终端页「本机」分组，不进智能体列表。
        origin: "terminal",
        // 与聊天页新建一致：把智能体默认知识库固化到会话上，面板据此发送。
        ...(defaultAgent && defaultAgent.knowledgeBaseIds.length > 0
          ? { knowledgeBaseIds: defaultAgent.knowledgeBaseIds }
          : {}),
      })) as { ok?: boolean; topic?: ChatTopic };
      if (!result?.ok || !result.topic) {
        void refreshTopics();
        return;
      }
      await refreshTopics();
      openConversationTab(result.topic);
      window.dispatchEvent(new CustomEvent("chat:topics-changed"));
    } finally {
      creatingTopicRef.current = false;
    }
  }, [openConversationTab, refreshTopics, settings]);

  // 聊天页与终端页各挂一份 topics（两页都 keep-alive），改动后互相通知刷新。
  useEffect(() => {
    const onChanged = () => {
      void refreshTopics();
    };
    window.addEventListener("chat:topics-changed", onChanged);
    return () => window.removeEventListener("chat:topics-changed", onChanged);
  }, [refreshTopics]);

  const handleDeleteConversation = useCallback(
    async (topic: ChatTopic) => {
      const ok = await confirm({
        title: "删除对话",
        content: `删除后无法恢复，确定删除「${topic.name || "新对话"}」？`,
        okText: "删除",
        danger: true,
      });
      if (!ok) return;
      abortTopicStream(topic.id);
      const deleted = await api.invoke("chat:topics:delete", topic.id) as { ok?: boolean; error?: string };
      if (!deleted?.ok) {
        warning(deleted?.error || "删除对话失败");
        return;
      }
      const tab = tabsRef.current.find(
        (t) => t.kind === "host-chat" && t.topicId === topic.id,
      );
      if (tab) closeTabById(tab.id);
      const remaining = await refreshTopics();
      const id = topic.terminalTabId;
      if (id && remaining && !remaining.some(t => t.terminalTabId === id) &&
          tabsRef.current.some(t => t.id === id && t.offline)) closeTabById(id);
      window.dispatchEvent(new CustomEvent("chat:topics-changed"));
    },
    [closeTabById, confirm, refreshTopics],
  );

  // 对话被删 / 主机被删 / 会话不属于终端页后，关掉指向已消失资源的标签。
  useEffect(() => {
    const topicById = new Map(topics.map((t) => [t.id, t]));
    const hostIds = new Set(settings.sshHosts.map((h) => h.id));
    const doomed = tabsRef.current.filter((tab) => {
      if (tab.kind === "host-chat") {
        const topic = tab.topicId ? topicById.get(tab.topicId) : undefined;
        if (!topic) return true;
        // 聊天页会话（无 host 且非终端页创建）不该占用终端标签。
        return !topic.host && topic.origin !== "terminal";
      }
      if (tab.kind === "ssh" && tab.sshHostId) return !hostIds.has(tab.sshHostId);
      return false;
    });
    // 走统一关闭入口：它负责 topicStatus / activityAt / 抽屉与浮层的复位。
    for (const tab of doomed) if (!remoteDrafts.has(tab.id)) closeTabById(tab.id);
  }, [topics, settings.sshHosts, closeTabById]);

  // 兜底：activeTabId 失效（标签被裁剪/关闭）时落到最后一个标签。
  useEffect(() => {
    if (activeTabId && tabs.some((t) => t.id === activeTabId)) return;
    if (tabs.length === 0) {
      if (activeTabId) setActiveTabId("");
      return;
    }
    setActiveTabId(tabs[tabs.length - 1].id);
  }, [tabs, activeTabId]);

  const handleTopicStatus = useCallback(
    (topicId: string, status: { streaming: boolean; awaiting: boolean }) => {
      setTopicStatus((prev) => {
        const cur = prev[topicId];
        if (cur?.streaming === status.streaming && cur?.awaiting === status.awaiting) {
          return prev;
        }
        return { ...prev, [topicId]: status };
      });
    },
    [],
  );

  const handleTopicRenamed = useCallback((topicId: string, name: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.topicId === topicId ? { ...t, title: name } : t)),
    );
    setTopics((prev) =>
      prev.map((t) => (t.id === topicId ? { ...t, name } : t)),
    );
    void api.invoke("chat:topics:rename", { topicId, name });
  }, []);

  const handleSelectionChange = useCallback(
    (tabId: string, text: string, x: number, y: number) => {
      if (!text) {
        setSelectionTip((prev) => (prev?.tabId === tabId ? null : prev));
        return;
      }
      setContextMenu(null);
      setSelectionTip({ text, x, y, tabId, sessionId:sessionMapRef.current.get(tabId)?.sessionId });
    },
    [],
  );

  // 右键菜单：与选区提示互斥。空依赖保证 identity 稳定，避免
  // TerminalInstance 的终端创建 useEffect 因回调变化而重跑。
  const handleContextMenu = useCallback(
    (tabId: string, cx: number, cy: number) => {
      setSelectionTip(null);
      setContextMenu({ x: cx, y: cy, tabId, sessionId:sessionMapRef.current.get(tabId)?.sessionId });
    },
    [],
  );

  // 右键“搜索”：复用 Cmd+F 的路径，从 registry 取当前 tab 的 searchAddon。
  const handleContextSearch = useCallback(() => {
    if (!contextMenu) return;
    const entry = searchRegistryRef.current.get(contextMenu.tabId);
    if (entry) setSearchEntry(entry);
  }, [contextMenu]);

  // 右键“密码凭证”：将所选凭据的密码写入当前 tab 的会话输入
  // （与 onData 同路 pty:input / ssh:input），不带回车，由用户自行提交。
  // 菜单按钮点击会夺走焦点，填完后把焦点还给终端，便于用户继续输入。
  const handleContextFillPassword = useCallback(
    (cred: SshCredential) => {
      if (!contextMenu) return;
      if (!contextMenu.sessionId || !pasteCommandToTab(contextMenu.tabId, cred.password || "",contextMenu.sessionId)) return;
      requestAnimationFrame(() => {
        searchRegistryRef.current.get(contextMenu.tabId)?.xterm.focus();
      });
    },
    [contextMenu, pasteCommandToTab],
  );

  // OSC 0/2 会把本机/主机标签改成 shell 提示符。首页 tab 和左栏要保留主机身份标题。
  const handleTitleChange = useCallback((_tabId: string, _title: string) => {
    /* keep session titles such as 本机 / host name */
  }, []);

  // 空依赖：稳定 identity，避免触发 TerminalInstance 的终端创建 useEffect 重跑。
  const handleSearchAddonReady = useCallback(
    (tabId: string, xterm: TerminalType, searchAddon: SearchAddon) => {
      searchRegistryRef.current.set(tabId, { xterm, searchAddon });
    },
    [],
  );

  const handleSearchAddonDispose = useCallback((tabId: string) => {
    searchRegistryRef.current.delete(tabId);
  }, []);

  // 切换 tab 时关闭搜索：不同 tab 的 xterm 实例不同，保留打开会引用到
  // 旧 tab 的 searchAddon，高亮也留在旧 tab 里。用"渲染期对比前值"模式
  // 调整 state（React 官方推荐的 prop 变化重置写法），避免 effect 内 setState。
  const [prevActiveTabId, setPrevActiveTabId] = useState(activeTabId);
  if (activeTabId !== prevActiveTabId) {
    setPrevActiveTabId(activeTabId);
    setSearchEntry(null);
  }

  useEffect(() => {
    const flush = () => {
      if (!activeTabId) return;
      for (const command of takeTerminalCommands()) {
        pasteCommandToTab(activeTabId, command);
      }
    };
    window.addEventListener("terminal:run-command", flush);
    flush();
    return () => window.removeEventListener("terminal:run-command", flush);
  }, [activeTabId, pasteCommandToTab]);

  const handleAddTab = useCallback((title?: string, cwd?: string) => {
    if (!canOpenTerminal()) return;
    const newId = `tab_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const newTitle = typeof title === "string" && title.trim() ? title.trim() : `终端 ${nextTabIndex.current++}`;
    setTabs((prev) => [...prev, { id: newId, title: newTitle, cwd, kind: "terminal" as const }]);
    activateTab(newId);
    return { tabId: newId, title: newTitle };
  }, [activateTab]);

  const canCloseTab = useCallback(async (id: string) => {
    const tab = tabsRef.current.find(t => t.id === id);
    if (!tab || tab.kind === "host-chat" || tab.kind === "settings") return true;
    const session = sessionMapRef.current.get(id);
    let detail = "";
    if (session) {
      const channel = session.kind === "ssh" ? "ssh:busy" : "pty:busy";
      try {
        const result = (await api.invoke(channel, { sessionId: session.sessionId })) as {
          forwarding?: number;
          transferring?: boolean;
          busy?: boolean;
          comm?: string;
        };
        if (result?.busy) {
          detail = result.comm ? `「${result.comm}」正在运行。` : "有命令正在执行。";
        }
        if (result?.forwarding) detail += `关闭将停止 ${result.forwarding} 条端口转发。`;
        if (result?.transferring) detail += "关闭将取消正在进行的文件传输。";
      } catch {
        detail = "无法确认终端状态。";
      }
    }
    if (remoteDrafts.has(id)) detail += "关闭后会丢失未保存的远程文件草稿。";
    if (hasReportDraft(id)) detail += "关闭后会丢失未保存的排障报告。";
    return !detail || await confirm({ title: "关闭终端", content: detail + "确定关闭此标签页吗？" });
  }, [confirm]);

  useEffect(() => registerTerminalCloseHandler({ keepAlive: true, canClose: canCloseTab, close: closeTabById }), [canCloseTab, closeTabById]);

  const requestCloseTab = useCallback(async (id: string, disconnectOnly = false) => {
    if (!await canCloseTab(id)) return;
    if (disconnectOnly && disconnectBound(id)) return;
    closeTabById(id);
  }, [canCloseTab, closeTabById, disconnectBound]);

  const handleNewTerminalForGroup = useCallback(
    (group: SidebarGroup) => {
      if (group.kind === "local") handleAddTab("本机");
      else if (group.kind === "host" && group.hostId) handleConnectSsh(group.hostId);
      else if (group.kind === "quick" && group.quickHost) handleQuickConnect(group.quickHost);
    },
    [handleAddTab, handleConnectSsh, handleQuickConnect],
  );

  const handleNewConversationForGroup = useCallback(
    (group: SidebarGroup) => {
      // 主机已删（无 hostId）时只能落空：不能退化成建一个本机对话。
      if (group.kind === "host") {
        if (group.hostId) void handleNewConversation(group.hostId);
        return;
      }
      void handleNewLocalConversation();
    },
    [handleNewConversation, handleNewLocalConversation],
  );

  const handleSelectSidebarItem = useCallback(
    (item: SidebarItem) => {
      if (item.boundTabId) {
        void openBoundHostSession(item.boundTabId, "left", item.topicId).catch(e => warning(e.message));
        return;
      }
      if (item.tabId) {
        activateTab(item.tabId);
        const tab = tabsRef.current.find((entry) => entry.id === item.tabId);
        if (!splitWithChat && !visibleTabIds?.length && tab?.kind === "host-chat") {
          const topic = topics.find((entry) => entry.id === tab.topicId);
          const hostId = topic?.host?.hostId;
          const mate = tabsRef.current.find((entry) =>
            hostId
              ? entry.kind === "ssh" && entry.sshHostId === hostId
              : entry.kind === "terminal",
          );
          setCompanionTabId(mate && pageWidth >= 720 ? mate.id : "");
        } else {
          setCompanionTabId("");
        }
        return;
      }
      const topic = topics.find((t) => t.id === item.topicId);
      if (topic) openConversationTab(topic);
    },
    [activateTab, topics, openConversationTab, splitWithChat, pageWidth, visibleTabIds],
  );

  const handleDeleteSidebarItem = useCallback(
    (item: SidebarItem) => {
      if (item.kind === "host-chat") {
        const topic = topics.find((t) => t.id === item.topicId);
        if (topic) void handleDeleteConversation(topic);
        return;
      }
      if (item.tabId) void requestCloseTab(item.tabId);
    },
    [topics, handleDeleteConversation, requestCloseTab],
  );

  const requestPasteConfirm = useCallback(async (signal: AbortSignal) => {
    return confirm({
      signal,
      title: "粘贴多行内容",
      okText: "粘贴",
      focusConfirm: true,
      content: "粘贴内容包含多行，确定继续？",
    });
  }, [confirm]);

  const handleCloseActiveTab = useCallback(() => {
    void requestCloseTab(activeTabId);
  }, [activeTabId, requestCloseTab]);

  useEffect(() => {
    const onCloseTab = (event: Event) => {
      const tabId = (event as CustomEvent<string>).detail;
      if (typeof tabId === "string" && tabId) void requestCloseTab(tabId);
    };
    window.addEventListener("terminal:close-tab", onCloseTab);
    return () => window.removeEventListener("terminal:close-tab", onCloseTab);
  }, [requestCloseTab]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isActive) return;

      if (canOpenTerminal() && !e.shiftKey && e.metaKey && e.key === "t") {
        e.preventDefault();
        handleAddTab("本机");
      } else if (!hideSidebar && (e.metaKey || e.ctrlKey) && e.key === "w") {
        e.preventDefault();
        void handleCloseActiveTab();
      } else if (e.metaKey && e.key === "f") {
        // 仅在当前 tab 是终端/SSH 且已注册 searchAddon 时打开。
        // 设置 tab 为 settings 时无注册项，Cmd+F 不响应。
        e.preventDefault();
        const entry = searchRegistryRef.current.get(activeTabId);
        if (entry) setSearchEntry(entry);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isActive, handleAddTab, handleCloseActiveTab, activeTabId, hideSidebar]);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      localStorage.setItem("df_terminal_sidebar_collapsed", next ? "1" : "0");
      return next;
    });
  }, []);

  /** 浮层锚定到触发按钮右侧；右边界不够时左移，不越出窗口。 */
  const openPicker = useCallback(
    (mode: "terminal" | "conversation", anchor: HTMLElement) => {
      const PICKER_WIDTH = 320;
      const GAP = 6;
      const MARGIN = 8;
      const rect = anchor.getBoundingClientRect();
      let left = rect.right + GAP;
      if (left + PICKER_WIDTH > window.innerWidth - MARGIN) {
        left = window.innerWidth - PICKER_WIDTH - MARGIN;
      }
      if (left < MARGIN) left = MARGIN;
      const top = Math.max(MARGIN, Math.min(rect.top - MARGIN, window.innerHeight - 420 - MARGIN));
      setPicker({
        mode,
        style: {
          position: "fixed",
          left,
          top,
          maxHeight: Math.min(420, window.innerHeight - top - MARGIN),
        },
      });
    },
    [],
  );

  const groups = useMemo(
    () => buildSidebarGroups(tabs, topics, settings.sshHosts, activityAt).map((group) => ({
      ...group,
      items: group.items.map((item) => {
        if (item.boundTabId) return item;
        if (item.kind === "terminal") return { ...item, title: "本机" };
        if (item.kind === "ssh") return { ...item, title: group.label };
        return item;
      }),
    })),
    [tabs, topics, settings.sshHosts, activityAt],
  );

  const resume = useCallback(async (topic: ChatTopic, target?: HostConnectTarget) => {
    const id = topic.terminalTabId!;
    let binding = topic.terminalBinding;
    if ((target ?? binding)?.kind === "local" && !canOpenTerminal()) return;
    try {
      if (target) {
        const host = target.kind === "host" ? settings.sshHosts.find(h => h.id === target.hostId)
          : target.kind === "quick" ? target.host : undefined;
        if (!host && target.kind !== "local") throw new Error("主机不存在");
        const label = host ? hostFingerprint(host) : "本机";
        const ok = await confirm({
          title: "确认关联主机",
          content: `将「${topic.name}」及共用该终端的分支关联到 ${label} 并连接？请确认历史内容适用于此主机。`,
          okText: "关联并连接",
        });
        if (!ok || !tabsRef.current.some(t => t.id === id && t.offline)) return;
        if (target.kind === "host") await flushSavedSshSettings();
        else await flushSettingsSave();
        binding = await api.invoke("chat:topics:bindTerminal", {
          topicId: topic.id, tabId: id, target: publicTerminalTarget(target),
          expectedFingerprint: host ? label : undefined,
        }) as TerminalBinding;
        window.dispatchEvent(new CustomEvent("chat:topics-changed"));
      }
      let next: Tab;
      if (binding?.kind === "local") next = { id, title: "本机", kind: "terminal" };
      else if (binding?.kind === "quick") {
        const host = target?.kind === "quick" ? target.host : quickHost(binding);
        next = { id, title: host.name, kind: "ssh", sshHost: host, expectedFingerprint: `${binding.user}@${binding.host}:${binding.port}` };
      } else if (binding?.kind === "ssh" && matchingHost(binding, settings.sshHosts)) {
        next = { id, title: binding.hostName, kind: "ssh", sshHostId: binding.hostId, expectedFingerprint: binding.hostFingerprint };
      } else throw new Error("主机配置已变化，请重新关联");
      pendingCommandMapRef.current.delete(id);
      setTabs(prev => prev.map(t => t.id === id && t.offline ? next : t));
    } catch (err) {
      warning(err instanceof Error ? err.message : "恢复终端失败");
    }
  }, [confirm, settings.sshHosts]);

  useEffect(() => {
    const reconnect = (event: Event) => {
      const topic = (event as CustomEvent<ChatTopic>).detail;
      const tab = tabsRef.current.find(t => t.id === topic?.terminalTabId);
      if (tab?.offline && topic.terminalBinding && topic.terminalBinding.kind !== "unassigned") {
        void resume(topic);
      }
    };
    window.addEventListener("terminal:resume-bound", reconnect);
    return () => window.removeEventListener("terminal:resume-bound", reconnect);
  }, [resume]);

  useEffect(() => {
    const manage = (event: Event) => {
      const {id,action,value} = (event as CustomEvent).detail;
      if (action === "rename" && value) setTabs(prev => prev.map(t => t.id === id ? {...t,title:value} : t));
      if (action === "end") void requestCloseTab(id);
      if (action === "reconnect") {
        const { topic } = workspaceTerminalTopic(id, topicsRef.current, "browse");
        if (topic && tabsRef.current.find(t => t.id === id)?.offline) void resume(topic);
        else setAwaitingReconnect(prev => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    };
    window.addEventListener("terminal:manage",manage);
    return () => window.removeEventListener("terminal:manage",manage);
  },[requestCloseTab,resume]);

  const settingsActive = tabs.some(
    (t) => t.kind === "settings" && t.id === activeTabId,
  );

  const chatRail = useSyncExternalStore(subscribeWorkspaceNav, () => getWorkspaceNav().chat);
  const effectiveSidebarCollapsed = hideSidebar || sidebarCollapsed;
  const paneVisible = (tabId: string) => (
    visibleTabIds ? visibleTabIds.includes(tabId) : tabId === activeTabId || tabId === companionTabId
  );
  const splitPanes = (visibleTabIds?.length ?? 0) > 1 || Boolean(companionTabId);
  const splitPaneIds = visibleTabIds?.length ? visibleTabIds : [activeTabId, companionTabId].filter((id): id is string => Boolean(id));
  const splitPaneKind = (tabId: string | undefined): WorkspaceSplitPaneKind => (
    tabs.find((tab) => tab.id === tabId)?.kind === "host-chat" ? "chat" : "terminal"
  );
  const splitLeftKind = splitPaneKind(splitPaneIds[0]);
  const splitRightKind = splitPaneKind(splitPaneIds[1]);
  const splitWrapperRef = useRef<HTMLDivElement | null>(null);
  const splitRatio = useWorkspaceSplitRatio(
    splitPanes,
    splitLayoutKey(splitLeftKind, splitRightKind),
    defaultSplitLeftFraction(splitLeftKind, splitRightKind),
  );
  const paneFocused = (tabId: string) => {
    if (!paneVisible(tabId) || !isActive) return false;
    if (focusedTabId) return tabId === focusedTabId;
    return tabId === activeTabId;
  };
  const paneOrder = (tabId: string) => {
    if (!visibleTabIds?.length) return undefined;
    const index = visibleTabIds.indexOf(tabId);
    return index < 0 ? undefined : index;
  };
  const focusPaneTab = (tabId: string) => {
    if (!splitPanes) return;
    activateWorkspaceTab(`terminal:${tabId}`);
  };

  useEffect(() => {
    const sessions = tabs.flatMap(t => {
      if (t.kind !== "terminal" && t.kind !== "ssh") return [];
      const hostId = t.kind === "terminal" ? "local" : t.sshHostId || groups.find(g => g.items.some(i => i.tabId === t.id))?.hostId;
      return hostId ? [{ id: t.id, title: t.title, hostId, cwd: t.cwd, offline: t.offline, phase: t.phase }] : [];
    });
    publishTerminalRail({ groups, sessions, activeTabId, topicStatus, ...recovery });
  }, [groups, activeTabId, topicStatus, recovery, tabs]);

  useEffect(() => {
    const restore = (event: Event) => {
      const topic = (event as CustomEvent<ChatTopic>).detail;
      if (!topic?.terminalTabId || (topic.terminalBinding?.kind === "local" && !canOpenTerminal())) return;
      setTabs(prev => prev.some(t => t.id === topic.terminalTabId) ? prev : [...prev, offlineTab(topic)]);
      activateTab(topic.terminalTabId);
    };
    const disconnect = (event: Event) => void requestCloseTab((event as CustomEvent<string>).detail, true);
    window.addEventListener("terminal:restore-topic", restore);
    window.addEventListener("terminal:disconnect", disconnect);
    return () => {
      window.removeEventListener("terminal:restore-topic", restore);
      window.removeEventListener("terminal:disconnect", disconnect);
    };
  }, [activateTab, requestCloseTab]);

  useEffect(() => {
    const onSelectItem = (event: Event) => {
      const item = (event as CustomEvent<SidebarItem>).detail;
      if (item) handleSelectSidebarItem(item);
    };
    const onDeleteItem = (event: Event) => {
      const item = (event as CustomEvent<SidebarItem>).detail;
      if (item) handleDeleteSidebarItem(item);
    };
    const onOpenTopic = (event: Event) => {
      const topicId = (event as CustomEvent<string>).detail;
      const topic = topics.find((entry) => entry.id === topicId);
      if (topic) openConversationTab(topic);
    };
    const onNewTerminal = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      const group = groups.find((entry) => entry.key === key) ?? (key === "local" ? groups.find((entry) => entry.kind === "local") : undefined);
      if (group) handleNewTerminalForGroup(group);
      else if (key === "local") handleAddTab("本机");
      else if (key.startsWith("host:")) handleConnectSsh(key.slice("host:".length));
    };
    const onNewConversation = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      if (key === "local" && canOpenTerminal()) void connectHostWorkspace({ kind: "local" });
      else if (key.startsWith("host:")) void connectHostWorkspace({ kind: "host", hostId: key.slice("host:".length) });
    };
    const onConnectHost = (event: Event) => {
      const hostId = (event as CustomEvent<string>).detail;
      if (hostId) void connectHostWorkspace({ kind: "host", hostId });
    };
    const onQuickConnect = (event: Event) => {
      const host = (event as CustomEvent<SshHost>).detail;
      if (host) void connectHostWorkspace({ kind: "quick", host });
    };
    const onOpenSession = (event: Event) => {
      const detail = (event as CustomEvent<{
        requestId?: string;
        title?: string;
        cwd?: string;
        target?: { kind: "local" } | { kind: "host"; hostId: string } | { kind: "quick"; host: SshHost };
      }>).detail;
      const target = detail?.target;
      if (!detail?.requestId || !target) return;
      try {
        if (target.kind === "local") {
          const opened = handleAddTab(detail.title || "本机", detail.cwd);
          if (!opened) throw new Error("请连接 SSH 主机");
          window.dispatchEvent(new CustomEvent("terminal:session-opened", {
            detail: { requestId: detail.requestId, tabId: opened.tabId, title: "本机" },
          }));
          return;
        }
        if (target.kind === "host") {
          const tabId = handleConnectSsh(target.hostId, detail);
          const host = settings.sshHosts.find((item) => item.id === target.hostId);
          if (!tabId) throw new Error("主机不存在");
          window.dispatchEvent(new CustomEvent("terminal:session-opened", {
            detail: { requestId: detail.requestId, tabId, title: host?.name || "终端" },
          }));
          return;
        }
        const tabId = handleQuickConnect(target.host);
        window.dispatchEvent(new CustomEvent("terminal:session-opened", {
          detail: {
            requestId: detail.requestId,
            tabId,
            title: target.host.name || `${target.host.user}@${target.host.host}`,
          },
        }));
      } catch (error) {
        window.dispatchEvent(new CustomEvent("terminal:session-opened", {
          detail: { requestId: detail.requestId, error: error instanceof Error ? error.message : "打开终端失败" },
        }));
      }
    };
    window.addEventListener("terminal:select-item", onSelectItem);
    window.addEventListener("terminal:delete-item", onDeleteItem);
    window.addEventListener("terminal:open-topic", onOpenTopic);
    window.addEventListener("terminal:new-terminal", onNewTerminal);
    window.addEventListener("terminal:new-conversation", onNewConversation);
    window.addEventListener("terminal:connect-host", onConnectHost);
    window.addEventListener("terminal:quick-connect", onQuickConnect);
    window.addEventListener("terminal:open-session", onOpenSession);
    return () => {
      window.removeEventListener("terminal:select-item", onSelectItem);
      window.removeEventListener("terminal:delete-item", onDeleteItem);
      window.removeEventListener("terminal:open-topic", onOpenTopic);
      window.removeEventListener("terminal:new-terminal", onNewTerminal);
      window.removeEventListener("terminal:new-conversation", onNewConversation);
      window.removeEventListener("terminal:connect-host", onConnectHost);
      window.removeEventListener("terminal:quick-connect", onQuickConnect);
      window.removeEventListener("terminal:open-session", onOpenSession);
    };
  }, [groups, topics, handleSelectSidebarItem, handleDeleteSidebarItem, openConversationTab, handleNewTerminalForGroup, handleNewConversationForGroup, handleAddTab, handleConnectSsh, handleQuickConnect, handleNewLocalConversation, handleNewConversation, settings.sshHosts]);

  return (
    <div ref={pageRef} className={`terminal-page${hideSidebar ? " terminal-page-rail" : ""}`}>
      {!hideSidebar && (
      <TerminalSidebar
        collapsed={effectiveSidebarCollapsed}
        onToggleCollapse={toggleSidebar}
        groups={groups}
        activeTabId={activeTabId}
        settingsActive={settingsActive}
        topicStatus={topicStatus}
        onSelectItem={handleSelectSidebarItem}
        onDeleteItem={handleDeleteSidebarItem}
        onCreateTerminal={(anchor) => openPicker("terminal", anchor)}
        onCreateConversation={(anchor) => openPicker("conversation", anchor)}
        onNewTerminalForGroup={handleNewTerminalForGroup}
        onNewConversationForGroup={handleNewConversationForGroup}
        onEditHost={handleEditHostFromSidebar}
        onOpenSettings={() => handleOpenSettings()}
        onOpenAgentSettings={() => setAgentSettingsOpen(true)}
      />
      )}

      <div className="terminal-page-main">
        <div
          ref={splitWrapperRef}
          className={`terminal-instances-wrapper${splitPanes ? " split" : ""}`}
          style={splitPanes ? { ["--split-left" as string]: `${splitRatio.leftFraction * 100}%` } : undefined}
        >
          {splitPanes && (
            <WorkspaceSplitResize
              containerRef={splitWrapperRef}
              leftFraction={splitRatio.leftFraction}
              onResizeStart={splitRatio.onResizeStart}
              onReset={splitRatio.resetRatio}
            />
          )}
          {tabs.length === 0 && (
            <TerminalEmptyState
              recent={settings.sshRecent}
              onOpenLocal={() => void connectHostWorkspace({ kind: "local" })}
              onOpenSsh={anchor => openPicker("terminal", anchor)}
              onOpenRecent={handleOpenRecent}
            />
          )}
          {tabs.map((tab) => {
            if (tab.kind === "host-chat") {
              const topic = topics.find((t) => t.id === tab.topicId);
              if (!topic) return null;
              return (
                <HostChatPanel
                  key={tab.id}
                  topicId={topic.id}
                  topic={topic}
                  host={
                    settings.sshHosts.find((h) => h.id === topic.host?.hostId) ??
                    null
                  }
                  visible={paneVisible(tab.id)}
                  isActive={paneFocused(tab.id)}
                  paneOrder={paneOrder(tab.id)}
                  onMouseDown={() => focusPaneTab(tab.id)}
                  onStatusChange={handleTopicStatus}
                  onTopicRenamed={handleTopicRenamed}
                  onTopicForked={(topic) => {
                    void refreshTopics().then((list) => {
                      if (list) openConversationTab(topic);
                    });
                  }}
                  onNewConversation={
                    topic.host?.hostId
                      ? () => void handleNewConversation(topic.host!.hostId)
                      : () => void handleNewLocalConversation()
                  }
                  onEditAgent={topic.agentId ? () => setEditingTopicAgentId(topic.agentId!) : undefined}
                />
              );
            }
            if (tab.kind === "settings") {
              return (
                <TerminalSettingsTab
                  key={tab.id}
                  isActive={paneVisible(tab.id)}
                  settings={settings}
                  onChange={handleSettingsChange}
                  onConnectSsh={handleConnectSsh}
                  onQuickConnect={handleQuickConnect}
                  sectionRequest={settingsSectionRequest}
                  hostEditRequest={hostEditRequest}
                />
              );
            }
            if (tab.offline) {
              if (!paneVisible(tab.id)) return null;
              const { topic } = workspaceTerminalTopic(tab.id, topics, "browse");
              if (!topic) return null;
              const binding = topic.terminalBinding;
              const host = matchingHost(binding, settings.sshHosts);
              const endpoint = binding?.kind === "local" ? "本机" : binding?.kind === "quick"
                ? quickHost(binding).name : host && binding?.kind === "ssh" ? binding.hostFingerprint : "";
              return <div key={tab.id} className={`terminal-instance active${paneFocused(tab.id) ? " focused" : ""}`}
                data-split-side={paneOrder(tab.id) == null ? undefined : paneOrder(tab.id) === 0 ? "left" : "right"}
                style={{ order: paneOrder(tab.id) }} onMouseDown={() => focusPaneTab(tab.id)}>
                <div className="terminal-agent-recovery">
                  <strong>终端已断开</strong>
                  <p>{endpoint || (binding?.kind === "ssh" ? "原主机已删除或连接信息已更改，请重新确认目标。" : "历史对话未记录主机，请先选择连接目标。")}</p>
                  {endpoint && <Button onClick={() => void resume(topic)}>重新连接</Button>}
                  {(!endpoint || binding?.kind === "quick") && <Button onClick={() => setBindingTopic(topic)}>选择主机关联</Button>}
                </div>
              </div>;
            }
            if (awaitingReconnect.has(tab.id)) {
              return <div key={tab.id} className={`terminal-instance${paneVisible(tab.id) ? " active" : ""}${paneFocused(tab.id) ? " focused" : ""}`} data-split-side={paneOrder(tab.id) == null ? undefined : paneOrder(tab.id) === 0 ? "left" : "right"} style={paneOrder(tab.id) == null ? undefined : { order: paneOrder(tab.id) }} onMouseDown={() => focusPaneTab(tab.id)}>
                <div className="terminal-agent-recovery">
                  <p>{hasReportDraft(tab.id) ? "终端已退出，未保存的报告可从排障记录中恢复。" : "已恢复待处理补充。请重新连接终端后手动继续，原终端运行状态不会恢复。"}</p>
                  <Button onClick={() => setAwaitingReconnect((prev) => {
                    const next = new Set(prev);
                    next.delete(tab.id);
                    return next;
                  })}>重新连接终端</Button>
                </div>
              </div>;
            }
            const endpoint = tab.sshHost ?? settings.sshHosts.find(h => h.id === tab.sshHostId);
            const { topic } = workspaceTerminalTopic(tab.id, chatRail.ready ? chatRail.topics : topics, "task");
            return (
              <TerminalInstance
                sessionLabel={endpoint ? endpoint.user + "@" + endpoint.host : tab.title || "本机"}
                onSearch={() => {
                  const entry = searchRegistryRef.current.get(tab.id);
                  if (entry) setSearchEntry(entry);
                }}
                key={tab.id}
                tabId={tab.id}
                visible={paneVisible(tab.id)}
                isActive={paneFocused(tab.id)}
                paneOrder={paneOrder(tab.id)}
                onMouseDown={() => focusPaneTab(tab.id)}
                cwd={tab.cwd}
                launchCommand={tab.launchCommand}
                expectedFingerprint={tab.expectedFingerprint}
                savedHostId={tab.sshHostId}
                sshHost={tab.sshHost}
                terminalSettings={settings.terminal}
                topicId={topic?.id}
                agent={terminalAssistant(settings, tab.id, tab.kind === "terminal" ? "local" : tab.sshHostId, topic?.agentId)}
                onConnectionPhase={handleConnectionPhase}
                onSessionReady={handleSessionReady}
                onSessionEnd={handleSessionEnd}
                onSessionExit={handleSessionExit}
                onSelectionChange={handleSelectionChange}
                onTitleChange={handleTitleChange}
                onSearchAddonReady={handleSearchAddonReady}
                onSearchAddonDispose={handleSearchAddonDispose}
                onContextMenu={handleContextMenu}
                requestPasteConfirm={requestPasteConfirm}
                fitKey={`plain:side:${effectiveSidebarCollapsed ? "folded" : "open"}:${paneVisible(tab.id) ? "on" : "off"}:${splitPanes ? "split" : "single"}`}
              >
                {tab.id === activeTabId && searchEntry && (
                  <TerminalSearchBar
                    xterm={searchEntry.xterm}
                    searchAddon={searchEntry.searchAddon}
                    onClose={() => setSearchEntry(null)}
                  />
                )}
                {tab.id === activeTabId && selectionTip?.tabId === tab.id && (
                  <TerminalSelectionTooltip
                    text={selectionTip.text}
                    x={selectionTip.x}
                    y={selectionTip.y}
                    onAsk={() => {
                      if (selectionTip.sessionId === sessionMapRef.current.get(tab.id)?.sessionId) {
                        window.dispatchEvent(new CustomEvent("terminal:ask", { detail: selectionTip }));
                      }
                      setSelectionTip(null);
                    }}
                    onDiagnose={() => {
                      window.dispatchEvent(new CustomEvent("terminal:diagnose", { detail: { tabId: selectionTip.tabId, selection: selectionTip.text } }));
                      setSelectionTip(null);
                    }}
                    onReference={() => {
                      const {tabId,sessionId,text} = selectionTip;
                      setSelectionTip(null);
                      chooseReferenceTarget({destination:"desktop",title:"终端选区",tabId,sessionId,text});
                    }}
                    onAddToChat={() => {
                      setSelectionTip(null);
                      void insertTerminalSelection(selectionTip).catch(e => warning(e.message));
                    }}
                    onClose={() => setSelectionTip(null)}
                  />
                )}
              </TerminalInstance>
            );
          })}
          {contextMenu && contextMenu.tabId === activeTabId && (isActive || visibleTabIds?.includes(activeTabId)) && createPortal(
            <TerminalContextMenu
              key={contextMenu.sessionId}
              tabId={contextMenu.tabId}
              sessionId={contextMenu.sessionId}
              x={contextMenu.x}
              y={contextMenu.y}
              credentials={settings.sshCredentials}
              onHistory={() => {
                const pane = searchRegistryRef.current.get(contextMenu.tabId)?.xterm.element?.closest(".terminal-instance");
                const toggle = pane?.querySelector<HTMLButtonElement>(".tc-history-toggle");
                if (toggle?.getAttribute("aria-expanded") === "false") toggle.click();
                else pane?.querySelector<HTMLInputElement>(".ch-search input")?.focus();
              }}
              onDiagnose={() => window.dispatchEvent(new CustomEvent("terminal:diagnose", { detail: { tabId: contextMenu.tabId } }))}
              focusTerminal={() => searchRegistryRef.current.get(contextMenu.tabId)?.xterm.focus()}
              onSearch={handleContextSearch}
              onFillPassword={handleContextFillPassword}
              onClose={() => setContextMenu(null)}
            />,
            document.body,
          )}
        </div>
      </div>

      {isActive && bindingTopic && createPortal(<TerminalHostPicker
        mode="terminal" style={{ position: "fixed", top: "20%", left: "50%", transform: "translateX(-50%)", maxHeight: "min(420px, 80vh - 12px)" }}
        sshHosts={settings.sshHosts}
        onPickLocal={() => void resume(bindingTopic, { kind: "local" })}
        onPickHost={hostId => void resume(bindingTopic, { kind: "host", hostId })}
        onQuickConnect={host => void resume(bindingTopic, { kind: "quick", host })}
        onNewConversation={() => {}} onNewLocalConversation={() => {}}
        onClose={() => setBindingTopic(null)}
      />, document.body)}
      {isActive && picker && createPortal(
        <TerminalHostPicker
          mode={picker.mode}
          style={picker.style}
          sshHosts={settings.sshHosts}
          onPickLocal={() => handleAddTab("本机")}
          onPickHost={id => handleConnectSsh(id)}
          onQuickConnect={handleQuickConnect}
          onNewConversation={(hostId) => void handleNewConversation(hostId)}
          onNewLocalConversation={() => void handleNewLocalConversation()}
          onClose={() => setPicker(null)}
        />,
        document.body,
      )}

      <AgentSettingsModal
        open={agentSettingsOpen && !!defaultAgentId}
        agentId={defaultAgentId}
        onClose={() => setAgentSettingsOpen(false)}
      />
      <AgentSettingsModal
        open={!!editingTopicAgentId}
        agentId={editingTopicAgentId}
        onClose={() => setEditingTopicAgentId(null)}
      />
      {confirmDialog}
    </div>
  );
}
