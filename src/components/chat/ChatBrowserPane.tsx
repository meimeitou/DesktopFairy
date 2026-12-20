import { Button } from "@cherrystudio/ui";
import { Pause, Play } from "lucide-react";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { BrowserState, BrowserTab } from "../../shared/browser";
import { activateWorkspaceTab } from "../../shared/workspaceTabs";
import ComposerBusyHalo from "./ComposerBusyHalo";
import WorkspaceSplitResize from "../WorkspaceSplitResize";
import { useWorkspaceSplitRatio } from "../../hooks/useWorkspaceSplitRatio";
import { defaultSplitLeftFraction, splitLayoutKey } from "../../shared/workspaceSplitRatio";
import "./ChatBrowserPane.css";

const api = window.electronAPI;

type WebviewElement = HTMLElement & {
  src?: string;
  getWebContentsId?: () => number;
};

function BrowserWebview({ tab, active, onError }: {
  tab: BrowserTab;
  active: boolean;
  onError: (message: string) => void;
}) {
  const ref = useRef<WebviewElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let connected = false;
    let registering = false;
    let disposed = false;
    const register = () => {
      if (connected || registering || disposed) return;
      let webContentsId: number | undefined;
      try { webContentsId = el.getWebContentsId?.(); }
      catch { return; /* The guest has not attached yet. */ }
      if (!webContentsId) return;
      registering = true;
      void api.invoke("browser:register", { tabId: tab.id, webContentsId })
        .then(() => { connected = true; clearInterval(poll); })
        .catch((e: Error) => { clearInterval(poll); if (!disposed) onError(`页面连接失败：${e.message}`); })
        .finally(() => { registering = false; });
    };
    el.setAttribute("allowpopups", "true");
    // Register the guest independently of the first page finishing its load.
    el.addEventListener("did-attach", register);
    el.addEventListener("dom-ready", register);
    // StrictMode/HMR can reconnect effects after did-attach was dispatched.
    const poll = setInterval(register, 50);
    // Main registers the guest and its dialog listener before loading the real URL.
    if (!el.getAttribute("src")) el.src = "about:blank";
    register(); // Also recover an already attached guest after renderer HMR.
    return () => {
      disposed = true;
      clearInterval(poll);
      el.removeEventListener("did-attach", register);
      el.removeEventListener("dom-ready", register);
    };
  }, [tab.id, onError]);
  const controlledRequestId = tab.control?.requestId || (tab.pending ? "pending" : undefined);
  useEffect(() => {
    if (controlledRequestId) ref.current?.blur();
  }, [controlledRequestId]);
  return <webview ref={ref} className={`browser-webview${active ? " active" : ""}`} partition="persist:browser" tabIndex={tab.control || tab.pending ? -1 : 0} />;
}

export default function ChatBrowserPane({
  active,
  visibleTabIds,
  focusedTabId,
  paneFocused = false,
}: {
  active: boolean;
  visibleTabIds?: string[];
  focusedTabId?: string | null;
  paneFocused?: boolean;
}) {
  const [tabState, setTabState] = useState<BrowserState>({ tabs: [], activeTabId: null, paused: [] });
  const [error, setError] = useState("");
  const [addressDraft, setAddressDraft] = useState<{ tabId: string | null; url: string; value: string } | null>(null);
  const reportError = useCallback((message: string) => setError(message), []);
  const command = useCallback(async (payload: Record<string, string>) => {
    try {
      const result = await api.invoke("browser:ui", payload) as BrowserState & { ok: boolean; error?: string };
      if (!result.ok) { setError(result.error || "操作失败，请重试"); return; }
      setError("");
      // State events are authoritative; avoid rolling them back with an older invoke response.
    } catch (e) { setError(`浏览器连接失败：${String(e)}`); }
  }, []);
  const tabs = tabState.tabs;
  const shownTabIds = visibleTabIds?.length ? visibleTabIds : (tabState.activeTabId ? [tabState.activeTabId] : []);
  const splitContentRef = useRef<HTMLElement | null>(null);
  const splitRatio = useWorkspaceSplitRatio(
    shownTabIds.length > 1,
    splitLayoutKey("browser", "browser"),
    defaultSplitLeftFraction("browser", "browser"),
  );
  const activeTabId = focusedTabId && shownTabIds.includes(focusedTabId)
    ? focusedTabId
    : (shownTabIds[0] ?? tabState.activeTabId);
  const [copied, setCopied] = useState(false);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let receivedState = false;
    const offState = api.onBrowserState?.((state) => { receivedState = true; setTabState(state); });
    void api.invoke("browser:ui", { action: "state" }).then((state) => {
      if (!receivedState && (state as BrowserState & { ok: boolean })?.ok) setTabState(state as BrowserState);
    }).catch((e: Error) => reportError(e.message));
    return () => { offState?.(); };
  }, [reportError]);
  const controlledTab = tabs.find((tab) => tab.id === activeTabId && (tab.control || tab.pending));
  const paused = tabState.paused.filter((task) => task.tabId === activeTabId || !tabs.some((tab) => tab.id === task.tabId));

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const displayUrl =
    activeTab && activeTab.url !== "about:blank" ? activeTab.url : "";

  const address = addressDraft?.tabId === activeTabId && addressDraft.url === displayUrl ? addressDraft.value : displayUrl;

  const navigateAddress = () => {
    if (controlledTab || !address.trim()) return;
    void command({ action: "navigate", ...(activeTabId ? { tabId: activeTabId } : {}), url: address.trim() });
  };

  const handleCopyUrl = async () => {
    if (!displayUrl) return;
    try {
      await navigator.clipboard.writeText(displayUrl);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  const handleOpenExternal = () => {
    if (!displayUrl) return;
    void api.invoke("selection:open_url", displayUrl);
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  return (
    <div className="chat-browser-pane">
      {active && controlledTab?.control ? <ComposerBusyHalo /> : null}
      <div className="browser-urlbar">
        <input
          ref={urlInputRef}
          type="text"
          className="browser-url-input"
          readOnly={Boolean(controlledTab)}
          value={address}
          aria-label="网页地址"
          placeholder="输入网址，按 Enter 打开"
          onChange={(e) => setAddressDraft({ tabId: activeTabId, url: displayUrl, value: e.target.value })}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") { e.preventDefault(); navigateAddress(); }
            if (e.key === "Escape") { e.preventDefault(); setAddressDraft(null); e.currentTarget.select(); }
          }}
          onFocus={(e) => e.target.select()}
        />
        <Button variant="ghost" size="sm" className="browser-url-action" onClick={handleCopyUrl} disabled={!displayUrl} title="复制链接">
          {copied ? "已复制" : "复制"}
        </Button>
        <Button variant="ghost" size="sm" className="browser-url-action" onClick={handleOpenExternal} disabled={!displayUrl} title="在默认浏览器打开">
          浏览器打开
        </Button>
      </div>

      {controlledTab ? (
        <div className={`browser-control-bar${controlledTab.control ? " browser-control-bar--active" : ""}`} role="status">
          <span title={controlledTab.control?.topicId}>{controlledTab.control ? `${controlledTab.control.topicName} · ${controlledTab.control.action}` : "正在停止页面操作，请稍候…"}</span>
          {controlledTab.control ? <Button variant="ghost" size="sm" onClick={() => void command({ action: "pause", tabId: controlledTab.id })}><Pause size={14} />暂停并接管</Button> : null}
        </div>
      ) : null}
      {paused.map((task) => (
        <div className="browser-control-bar" key={task.topicId}>
          <span>已暂停，你可以手动操作页面</span>
          <Button variant="ghost" size="sm" disabled={tabs.some((tab) => tab.pending)} onClick={() => void command({ action: "resume", topicId: task.topicId })}><Play size={14} />继续</Button>
          <Button variant="ghost" size="sm" onClick={() => void command({ action: "discard", topicId: task.topicId })}>结束</Button>
        </div>
      ))}
      {error ? <div className="browser-control-error" role="alert">{error}</div> : null}
      <main
        ref={splitContentRef}
        className={`browser-content${shownTabIds.length > 1 ? " split" : ""}`}
        style={shownTabIds.length > 1 ? { ["--split-left" as string]: `${splitRatio.leftFraction * 100}%` } : undefined}
      >
        {shownTabIds.length > 1 && (
          <WorkspaceSplitResize
            containerRef={splitContentRef}
            leftFraction={splitRatio.leftFraction}
            onResizeStart={splitRatio.onResizeStart}
            onReset={splitRatio.resetRatio}
          />
        )}
        {tabs.length === 0 ? (
          <div className="browser-empty">点击顶部 + 新建浏览器标签页，或打开对话中的链接</div>
        ) : (
          tabs.map((tab) => {
            const shown = shownTabIds.includes(tab.id);
            const order = shownTabIds.indexOf(tab.id);
            const focused = shown && paneFocused && tab.id === activeTabId;
            return (
              <div
                key={`${tab.id}:${tab.generation || 1}`}
                className={`browser-split-pane${shown ? " active" : ""}${focused ? " focused" : ""}`}
                data-split-side={shown && shownTabIds.length > 1 ? (order === 0 ? "left" : "right") : undefined}
                style={shown && shownTabIds.length > 1 ? { order } : undefined}
                onMouseDown={() => {
                  if (shownTabIds.length > 1) activateWorkspaceTab(`browser:${tab.id}`);
                }}
              >
                <BrowserWebview tab={tab} active={shown} onError={reportError} />
              </div>
            );
          })
        )}
        {controlledTab ? <div className="browser-input-shield" aria-hidden="true" /> : null}
      </main>
    </div>
  );
}
