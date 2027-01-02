import { Button, ToastProvider } from "@cherrystudio/ui";
import { PanelRight, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";

import AgentOpsHost from "../components/agents/AgentOpsHost";
import { getSettingsSnapshot, useSettings } from "../shared/settingsStore";
import { ResourcePage } from "../components/resources/ResourcePage";
import { ResourceDialogs } from "../components/resources/ResourceDialogs";
import AppRail, { SidebarToggle } from "../components/AppRail";
import ChatBrowserPane from "../components/chat/ChatBrowserPane";
import ReferenceTargetPicker from "../components/chat/ReferenceTargetPicker";
import CommandPalette from "../components/CommandPalette";
import UpdateBadge from "../components/UpdateBadge";
import WorkspaceCreateMenu from "../components/WorkspaceCreateMenu";
import WorkspaceSplitResize from "../components/WorkspaceSplitResize";
import Workbench, { WorkbenchOverlays } from "../components/workbench/Workbench";
import { useWorkbench } from "../hooks/useWorkbench";
import WorkspaceStatusBar from "../components/WorkspaceStatusBar";
import { usePointerDrag } from "../hooks/usePointerDrag";
import { useWorkspaceSplitRatio } from "../hooks/useWorkspaceSplitRatio";
import { browserTabLabel, type BrowserState } from "../shared/browser";
import type { CommandItem } from "../shared/commandPalette";
import { chatWindowWidthForLayout } from "../shared/chatLayout";
import { stashKnowledgeReveal } from "../shared/panelHandoff";
import {
  getWorkspaceNav,
  openWorkspaceSettings,
  patchWorkspaceNav,
  showBrowserSurface,
  subscribeWorkspaceNav,
  type WorkspaceSurface,
} from "../shared/workspaceNav";
import {
  focusWorkspaceSplitPane,
  getWorkspaceTabs,
  openWorkspaceTab,
  openPiPlugins,
  showChatDraft,
  splitWorkspaceTab,
  subscribeWorkspaceTabs,
  syncWorkspaceTabs,
  type WorkspaceTab,
} from "../shared/workspaceTabs";
import { getTerminalTools, subscribeTerminalTools } from "../shared/terminalToolsSidebar";
import { listenForHostSplits, openBoundHostSession } from "../shared/hostWorkspace";
import {
  defaultSplitLeftFraction,
  splitLayoutKey,
  type WorkspaceSplitPaneKind,
} from "../shared/workspaceSplitRatio";
import "./ChatApp.css";

const PiPluginsPage = lazy(() => import("./PiPluginsPage"));
const ChatPage = lazy(() => import("./ChatPage"));
const SettingsPage = lazy(() => import("./SettingsPage"));
const TerminalPage = lazy(() => import("./TerminalPage"));

const api = window.electronAPI;
const isMac =
  typeof navigator !== "undefined" &&
  navigator.platform.toUpperCase().includes("MAC");

const params = new URLSearchParams(window.location.search);
const viewParam = params.get("view");
const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
const emptyBrowser: BrowserState = { tabs: [], activeTabId: null, paused: [] };
const initialSurface: WorkspaceSurface =
  viewParam === "terminal" ? "terminal"
  : viewParam === "chat" || navigation?.type === "reload" ? "chat" : "home";

patchWorkspaceNav({
  surface: initialSurface,
  settingsOpen: viewParam === "settings" || viewParam === "knowledge",
  split: false,
});
// Apply the launch view before the first paint, including when a saved project or split was active.
if (initialSurface === "home") syncWorkspaceTabs(getWorkspaceNav(), emptyBrowser);
if (viewParam === "knowledge") openWorkspaceSettings({ tab: "knowledge" });

function useWorkspaceNav() {
  return useSyncExternalStore(subscribeWorkspaceNav, getWorkspaceNav, getWorkspaceNav);
}

function useWorkspaceTabs() {
  return useSyncExternalStore(subscribeWorkspaceTabs, getWorkspaceTabs, getWorkspaceTabs);
}

function ChatWindow() {
  const nav = useWorkspaceNav();
  const workspaceTabs = useWorkspaceTabs();
  const [mounted, setMounted] = useState({ chat: true, terminal: true, settings: viewParam === "settings" || viewParam === "knowledge" });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const startWindowDrag = usePointerDrag();
  const [browserState, setBrowserState] = useState<BrowserState>(emptyBrowser);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteItems, setPaletteItems] = useState<CommandItem[]>([]);
  const workbench = useWorkbench(nav, workspaceTabs, browserState);
  const split = workspaceTabs.split;
  const leftTab = split ? workspaceTabs.tabs.find((tab) => tab.id === split.leftTabId) ?? null : null;
  const rightTab = split ? workspaceTabs.tabs.find((tab) => tab.id === split.rightTabId) ?? null : null;
  const focusedTab = workspaceTabs.tabs.find((tab) => tab.id === workspaceTabs.activeTabId) ?? null;
  const splitActive = Boolean(split) && !workspaceTabs.closed && Boolean(focusedTab)
    && (focusedTab.id === split.leftTabId || focusedTab.id === split.rightTabId);
  const paneTabs = splitActive ? [leftTab, rightTab].filter((tab): tab is WorkspaceTab => Boolean(tab)) : (focusedTab ? [focusedTab] : []);
  const chatPaneTopics = paneTabs.filter((tab) => tab.kind === "chat").map((tab) => tab.refId);
  const terminalPaneIds = paneTabs.filter((tab) => tab.kind === "terminal").map((tab) => tab.refId);
  // In a chat/terminal split the editor can have focus while the terminal stays visible.
  const toolsTabId = focusedTab?.kind === "terminal" ? focusedTab.refId : terminalPaneIds[0];
  const tools = useSyncExternalStore(subscribeTerminalTools, () => getTerminalTools(toolsTabId));
  const browserPaneIds = paneTabs.filter((tab) => tab.kind === "browser").map((tab) => tab.refId);
  const piVisible = paneTabs.some((tab) => tab.kind === "pi");
  const sameKindSplit = splitActive && leftTab && rightTab && leftTab.kind === rightTab.kind;
  const innerSameKindSplit = Boolean(sameKindSplit && (leftTab?.kind === "terminal" || leftTab?.kind === "browser"));
  const splitResizeActive = Boolean(splitActive && leftTab && rightTab && !innerSameKindSplit);
  const splitBodyRef = useRef<HTMLElement | null>(null);
  const splitLeftKind = (leftTab?.kind ?? "chat") as WorkspaceSplitPaneKind;
  const splitRightKind = (rightTab?.kind ?? "terminal") as WorkspaceSplitPaneKind;
  const resourcePins = useSettings().workspaceResources?.pins;
  const boundHostSplit = leftTab?.kind === "chat" && rightTab?.kind === "terminal" &&
    ((resourcePins?.[leftTab.refId]?.kind === "terminal" && resourcePins[leftTab.refId].id === rightTab.refId) ||
      nav.chat.topics.some(topic => topic.id === leftTab.refId && topic.terminalTabId === rightTab.refId));
  const splitRatio = useWorkspaceSplitRatio(
    splitResizeActive,
    boundHostSplit ? "bound-chat|terminal" : splitLayoutKey(splitLeftKind, splitRightKind),
    boundHostSplit ? 0.485 : defaultSplitLeftFraction(splitLeftKind, splitRightKind),
  );
  if (nav.settingsOpen && !mounted.settings) {
    setMounted({
      chat: true,
      terminal: true,
      settings: true,
    });
  }

  useEffect(() => {
    document.title = api?.isWindows ? "DesktopFairy" : " ";
    document.documentElement.classList.add("chat-window-shell");
    if (isMac) document.documentElement.classList.add("chat-window-mac");
    if (api?.isWindows) document.documentElement.classList.add("chat-window-win");
    return () => {
      document.documentElement.classList.remove("chat-window-shell", "chat-window-mac", "chat-window-win");
    };
  }, []);

  useEffect(() => {
    const off = api.onChatWindowFullscreenChanged?.((value) => setIsFullscreen(Boolean(value)));
    return () => off?.();
  }, []);

  const showSurface = useCallback((surface: WorkspaceSurface) => {
    patchWorkspaceNav({ surface, settingsOpen: false });
  }, []);

  useEffect(() => {
    const off = api.onChatNavigate?.((nextView) => {
      if (nextView === "settings") openWorkspaceSettings();
      else if (nextView === "terminal") showSurface("terminal");
      else if (nextView === "knowledge") openWorkspaceSettings({ tab: "knowledge" });
      else showSurface("chat");
    });
    return () => off?.();
  }, [showSurface]);

  useEffect(() => {
    const switchTerminal = () => showSurface("terminal");
    const revealKnowledge = () => openWorkspaceSettings({ tab: "knowledge" });
    const openSettings = () => patchWorkspaceNav({ settingsOpen: true });
    const splitTerminal = () => {
      const tabs = getWorkspaceTabs();
      const active = tabs.activeTabId;
      const other = tabs.tabs.find((tab) => tab.id !== active)?.id;
      if (active && other) splitWorkspaceTab(active, "right");
      else patchWorkspaceNav({ split: true, surface: getWorkspaceNav().surface === "terminal" ? "terminal" : "chat" });
    };
    const showTerminal = () => showSurface("terminal");
    window.addEventListener("terminal:run-command", switchTerminal);
    window.addEventListener("knowledge:reveal", revealKnowledge);
    window.addEventListener("settings:open-mcp", openSettings);
    window.addEventListener("settings:open", openSettings);
    window.addEventListener("workspace:split-terminal", splitTerminal);
    window.addEventListener("workspace:show-terminal", showTerminal);
    return () => {
      window.removeEventListener("terminal:run-command", switchTerminal);
      window.removeEventListener("knowledge:reveal", revealKnowledge);
      window.removeEventListener("settings:open-mcp", openSettings);
      window.removeEventListener("settings:open", openSettings);
      window.removeEventListener("workspace:split-terminal", splitTerminal);
      window.removeEventListener("workspace:show-terminal", showTerminal);
    };
  }, [showSurface]);

  useEffect(() => {
    if (nav.split !== splitActive) patchWorkspaceNav({ split: splitActive });
  }, [nav.split, splitActive]);

  useEffect(() => {
    const width = chatWindowWidthForLayout({ split: splitActive });
    if (width > 0) void api.invoke("chat:window:ensure_width", { width });
  }, [splitActive]);

  useEffect(() => {
    let receivedState = false;
    const offState = api.onBrowserState?.((state) => {
      receivedState = true;
      setBrowserState(state);
    });
    const offOpen = api.onBrowserPaneOpen?.((payload) => {
      showBrowserSurface();
      if (payload.tabId) {
        openWorkspaceTab("browser", payload.tabId);
        void api.invoke("browser:ui", { action: "activate", tabId: payload.tabId });
      }
    });
    void api.invoke("browser:ui", { action: "state" }).then((state) => {
      if (!receivedState && (state as BrowserState & { ok: boolean })?.ok) setBrowserState(state as BrowserState);
    }).catch(() => { /* browser state is optional until the pane mounts */ });
    return () => {
      offState?.();
      offOpen?.();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !getWorkspaceNav().settingsOpen) return;
      // A dialog may have unmounted by the time the event bubbles to window.
      if (event.composedPath().some(node => node instanceof Element && node.matches('[role="dialog"], [role="alertdialog"]'))) return;
      patchWorkspaceNav({ settingsOpen: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (nav.surface !== "knowledge") return;
    openWorkspaceSettings({ tab: "knowledge" });
    patchWorkspaceNav({ surface: "chat" });
  }, [nav.surface]);

  useEffect(() => {
    syncWorkspaceTabs(nav, browserState);
  }, [nav, browserState]);

  useEffect(() => {
    const onOpenTab = (event: Event) => {
      const detail = (event as CustomEvent<{ kind: WorkspaceTab["kind"]; refId: string }>).detail;
      if (detail?.kind && detail.refId) openWorkspaceTab(detail.kind, detail.refId);
    };
    const onShowDraft = () => showChatDraft();
    window.addEventListener("workspace:open-tab", onOpenTab);
    window.addEventListener("workspace:show-chat-draft", onShowDraft);
    return () => {
      window.removeEventListener("workspace:open-tab", onOpenTab);
      window.removeEventListener("workspace:show-chat-draft", onShowDraft);
    };
  }, []);

  useEffect(listenForHostSplits, []);

  const createBrowserTab = useCallback(() => {
    showBrowserSurface();
    void api.invoke("browser:ui", { action: "open" });
  }, []);

  const selectBrowserTab = useCallback((tabId: string) => {
    showBrowserSurface();
    openWorkspaceTab("browser", tabId);
    void api.invoke("browser:ui", { action: "activate", tabId });
  }, []);

  const tabsEmpty = workspaceTabs.closed || workspaceTabs.tabs.length === 0;
  const { setModal, modal } = workbench;
  const openPalette = useCallback(async () => {
    const settings = getSettingsSnapshot();
    const items: CommandItem[] = [
      ...(settings.workspaceResources?.projects || []).map(p => ({
        id:"view:project:"+p.id,kind:"view" as const,title:p.name,detail:"项目 · "+p.path,
      })),
      {id:"view:host:local",kind:"view",title:"本机",detail:"主机"},
      ...settings.sshHosts.map(h => ({
        id:"view:host:"+h.id,kind:"view" as const,title:h.name,detail:"主机 · "+h.user+"@"+h.host,
      })),
    ];
    try {
      const topics = await api.invoke("chat:topics:list") as { topics?: Array<{ id: string; name?: string; origin?: string; host?: unknown; hasHistory?: boolean; terminalTabId?: string }> };
      const liveTerminalIds = new Set([
        ...getWorkspaceNav().terminal.groups.flatMap((group) => group.items.map((item) => item.tabId).filter(Boolean)),
        ...(((window as Window & { __dfTerminals?: Array<{ id: string }> }).__dfTerminals || []).map((item) => item.id)),
      ]);
      for (const topic of topics.topics || []) {
        if (topic.terminalTabId) {
          if (!topic.hasHistory && !liveTerminalIds.has(topic.terminalTabId)) continue;
          items.push({ id: `bound-topic:${topic.id}:${topic.terminalTabId}`, kind: "terminal", title: topic.name || "主机", detail: "主机" });
          continue;
        }
        if (topic.origin === "terminal" || topic.host) continue;
        items.push({ id: `topic:${topic.id}`, kind: "topic", title: topic.name || "新对话", detail: "智能体" });
      }
    } catch { /* palette still opens with the static entries */ }
    const terminals = (window as Window & { __dfTerminals?: Array<{ id: string; title: string }> }).__dfTerminals || [];
    const railItems = getWorkspaceNav().terminal.groups.flatMap((group) => group.items);
    for (const terminal of terminals) {
      const railTitle = railItems.find((item) => item.tabId === terminal.id)?.title;
      items.push({ id: `terminal:${terminal.id}`, kind: "terminal", title: railTitle || terminal.title, detail: "终端" });
    }
    try {
      const bases = await api.invoke("knowledge:list_bases") as Array<{ id: string; name: string; path?: string }>;
      for (const base of bases || []) {
        items.push({ id: `knowledge:${base.id}`, kind: "knowledge", title: base.name, detail: base.path || "知识库" });
      }
    } catch { /* knowledge list is optional for jump */ }
    try {
      const browser = await api.invoke("browser:ui", { action: "state" }) as BrowserState & { ok: boolean };
      for (const tab of browser.tabs || []) {
        items.push({ id: `browser:${tab.id}`, kind: "browser", title: browserTabLabel(tab), detail: tab.url === "about:blank" ? "浏览器" : tab.url });
      }
    } catch { /* browser tabs are optional for jump */ }
    items.push(
      { id: "view:pi", kind: "view", title: "Pi 插件", detail: "工作区" },
      { id: "view:chat", kind: "view", title: "智能体", detail: "工作区" },
      { id: "view:terminal", kind: "view", title: "主机", detail: "工作区" },
      { id: "view:settings", kind: "view", title: "设置", detail: "设置" },
      { id: "settings:model", kind: "settings", title: "AI 模型", detail: "设置" },
      { id: "settings:default-models", kind: "settings", title: "默认模型", detail: "设置" },
      { id: "settings:tools", kind: "settings", title: "工具", detail: "设置" },
      { id: "settings:websearch", kind: "settings", title: "网络搜索", detail: "设置" },
      { id: "settings:terminal", kind: "settings", title: "终端外观", detail: "设置" },
      { id: "settings:ssh", kind: "settings", title: "远程主机", detail: "设置" },
      { id: "settings:credentials", kind: "settings", title: "凭据", detail: "设置" },
      { id: "settings:knowledge", kind: "settings", title: "知识库", detail: "设置" },
      { id: "settings:selection", kind: "settings", title: "划词助手", detail: "设置" },
      { id: "settings:character", kind: "settings", title: "Live2D 配置", detail: "设置" },
      { id: "settings:shortcut", kind: "settings", title: "快捷键", detail: "设置" },
      { id: "settings:about", kind: "settings", title: "关于", detail: "设置" },
    );
    setPaletteItems(items);
    setPaletteOpen(true);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (api?.isWindows && (event.defaultPrevented || event.altKey || event.isComposing || event.keyCode === 229)) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (modal) setModal(null);
        else if (paletteOpen) setPaletteOpen(false);
        else if (tabsEmpty && !nav.settingsOpen) setModal("search");
        else void openPalette();
      }
      if ((event.metaKey || event.ctrlKey) && event.key === ",") {
        event.preventDefault();
        if (modal) setModal(null);
        openWorkspaceSettings();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPalette, paletteOpen, modal, setModal, tabsEmpty, nav.settingsOpen]);

  const pickCommand = (item: CommandItem) => {
    setPaletteOpen(false);
    if (item.kind === "view") {
      const next = item.id.slice("view:".length);
      if (next.startsWith("project:")) openWorkspaceTab("project",next.slice(8));
      else if (next.startsWith("host:")) openWorkspaceTab("host",next.slice(5));
      else if (next === "settings") openWorkspaceSettings();
      else if (next === "pi") openPiPlugins();
      else if (next === "terminal" || next === "chat") showSurface(next);
      return;
    }
    if (item.kind === "topic") {
      const topicId = item.id.slice("topic:".length);
      showSurface("chat");
      openWorkspaceTab("chat", topicId);
      window.dispatchEvent(new CustomEvent("chat:select-topic", { detail: topicId }));
      return;
    }
    if (item.kind === "terminal") {
      showSurface("terminal");
      if (item.id.startsWith("bound-topic:")) {
        const tabId = item.id.split(":")[2];
        if (tabId) void openBoundHostSession(tabId, "left", item.id.split(":")[1]);
      } else if (item.id.startsWith("host-topic:")) {
        window.dispatchEvent(new CustomEvent("terminal:open-topic", { detail: item.id.slice("host-topic:".length) }));
      } else {
        const tabId = item.id.slice("terminal:".length);
        void openBoundHostSession(tabId);
      }
      return;
    }
    if (item.kind === "settings") {
      openWorkspaceSettings({ tab: item.id.slice("settings:".length) });
      return;
    }
    if (item.kind === "knowledge") {
      const baseId = item.id.slice("knowledge:".length);
      stashKnowledgeReveal({ baseId });
      openWorkspaceSettings({ tab: "knowledge" });
      window.dispatchEvent(new CustomEvent("knowledge:select", { detail: baseId }));
      return;
    }
    if (item.kind === "browser") {
      selectBrowserTab(item.id.slice("browser:".length));
    }
  };

  const chatDraft = !tabsEmpty && !nav.settingsOpen && nav.surface === "chat" && !splitActive
    && !workspaceTabs.activeTabId && Boolean(nav.chat.ready) && !nav.chat.activeTopicId;
  const chatVisible = (!tabsEmpty && chatPaneTopics.length > 0) || chatDraft;
  const terminalVisible = !tabsEmpty && terminalPaneIds.length > 0;
  const browserVisible = !tabsEmpty && browserPaneIds.length > 0;
  const terminalFocused = focusedTab?.kind === "terminal";
  const browserFocused = focusedTab?.kind === "browser";
  const paneClass = (kind: WorkspaceTab["kind"], secondary = false) => {
    if (!splitActive) return "";
    if (sameKindSplit) return secondary ? " pane-right" : " pane-left";
    return leftTab?.kind === kind ? " pane-left" : " pane-right";
  };
  const paneFocusedClass = (kind: WorkspaceTab["kind"], secondary = false) => {
    if (!splitActive || !focusedTab) return "";
    if (sameKindSplit) {
      if (kind === "terminal" || kind === "browser") return "";
      if (secondary) return split?.focus === "right" ? " pane-focused" : "";
      return split?.focus === "left" ? " pane-focused" : "";
    }
    return focusedTab.kind === kind ? " pane-focused" : "";
  };
  const onTopbarPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (isFullscreen || !event.isPrimary || event.button !== 0 || (isMac && event.ctrlKey)) return;
    if (!(event.target as Element).matches(
      ".chat-app-topbar, .workspace-create, .workspace-create-tabs, .chat-app-topbar-drag",
    )) return;
    event.preventDefault();
    // Use screen coordinates so the moving window never changes the drag offset.
    const offsetX = event.screenX - window.screenX;
    const offsetY = event.screenY - window.screenY;
    startWindowDrag(event, {
      move: ({ screenX, screenY }) => {
        void api?.windowSetPosition(Math.round(screenX - offsetX), Math.round(screenY - offsetY));
      },
    });
  };

  const primaryChatTopicId = splitActive ? (chatPaneTopics[0] ?? null) : (focusedTab?.kind === "chat" ? focusedTab.refId : null);
  const primaryChatActive = chatVisible && !nav.settingsOpen && (chatDraft || (focusedTab?.kind === "chat" && (!splitActive || focusedTab.refId === primaryChatTopicId)));

  return (
    <div className={`chat-app${isMac ? " chat-app-mac" : " chat-app-frameless"}${isFullscreen ? " chat-app-fullscreen" : ""}`}>
      <div className={`chat-app-frame${nav.settingsOpen ? " settings-open" : ""}${nav.railCollapsed ? " rail-collapsed" : ""}`}>
        <ResourceDialogs />
        <AppRail
          home={tabsEmpty}
          visits={workbench.visits}
          onSearch={() => {
            patchWorkspaceNav({ settingsOpen: false });
            if (tabsEmpty) setModal("search");
            else void openPalette();
          }}
        />
        <div className="chat-app-stage" inert={nav.settingsOpen} aria-hidden={nav.settingsOpen}>
          <header className="chat-app-topbar" onPointerDown={onTopbarPointerDown}>
            {nav.railCollapsed && <SidebarToggle />}
            <WorkspaceCreateMenu
              browserTabs={browserState.tabs}
              onNewBrowserTab={createBrowserTab}
              workbench={workbench}
            >
              <UpdateBadge />
              {terminalVisible && (
                <Button
                  variant="ghost"
                  className="chat-browser-toggle"
                  aria-expanded={!!tools?.open}
                  aria-pressed={!!tools?.open}
                  aria-label="终端侧栏"
                  title={tools?.open ? "收起终端侧栏" : "展开终端侧栏"}
                  disabled={!tools}
                  onClick={() => tools?.toggle()}
                >
                  <PanelRight size={16} />
                </Button>
              )}
            </WorkspaceCreateMenu>
            {!isMac && !api?.isWindows && (
              <Button variant="ghost" className="chat-window-close" onClick={() => window.close()} title="关闭">
                <X size={12} />
              </Button>
            )}
          </header>

          <div className={`chat-app-workspace${splitActive ? " split" : ""}`}>
            <main
              ref={splitBodyRef}
              className={`chat-app-body${splitActive ? " split" : ""}`}
              style={splitResizeActive ? { ["--split-left" as string]: `${splitRatio.leftFraction * 100}%` } : undefined}
            >
              {splitResizeActive && (
                <WorkspaceSplitResize
                  containerRef={splitBodyRef}
                  leftFraction={splitRatio.leftFraction}
                  onResizeStart={splitRatio.onResizeStart}
                  onReset={splitRatio.resetRatio}
                />
              )}
              {paneTabs.map((tab, i) => (tab.kind === "host" || tab.kind === "project") && (
                <div key={tab.id} className={`chat-app-panel${paneClass(tab.kind, i === 1)}${paneFocusedClass(tab.kind, i === 1)}`}
                  onMouseDown={() => { if (splitActive && focusedTab?.id !== tab.id) focusWorkspaceSplitPane(i ? "right" : "left"); }}>
                  <ResourcePage kind={tab.kind} id={tab.refId} />
                </div>
              ))}
              {workspaceTabs.tabs.some((tab) => tab.kind === "pi") && (
                <div
                  className={`chat-app-panel${piVisible ? paneClass("pi") + paneFocusedClass("pi") : " chat-app-panel-hidden"}`}
                  inert={!piVisible}
                  aria-hidden={!piVisible}
                  onMouseDown={() => {
                    if (splitActive && focusedTab?.kind !== "pi") focusWorkspaceSplitPane(leftTab?.kind === "pi" ? "left" : "right");
                  }}
                >
                  <Suspense fallback={null}>
                    <PiPluginsPage visible={piVisible && !nav.settingsOpen} active={focusedTab?.kind === "pi" && !nav.settingsOpen}
                      showMemory={nav.showPiMemory} />
                  </Suspense>
                </div>
              )}
              {mounted.chat && (
                <div
                  className={`chat-app-panel${chatVisible ? `${paneClass("chat")}${paneFocusedClass("chat")}` : " chat-app-panel-hidden"}`}
                  aria-hidden={!chatVisible}
                  inert={!chatVisible}
                  onMouseDown={() => {
                    if (splitActive && leftTab?.kind === "chat") focusWorkspaceSplitPane("left");
                    else if (splitActive && rightTab?.kind === "chat") focusWorkspaceSplitPane("right");
                  }}
                >
                  <Suspense fallback={null}>
                    <ChatPage
                      embedded
                      hideSidebar
                      isActive={primaryChatActive}
                      workbenchMessage={workbench.message}
                      consumeWorkbenchMessage={workbench.setMessage}
                      visible={chatVisible && !nav.settingsOpen}
                      splitActive={splitActive}
                      paneTopicId={splitActive ? chatPaneTopics[0] ?? null : null}
                    />
                  </Suspense>
                </div>
              )}
              {splitActive && chatPaneTopics.length > 1 && (
                <div
                  className={`chat-app-panel pane-right${paneFocusedClass("chat", true)}`}
                  onMouseDown={() => {
                    if (rightTab?.kind === "chat") focusWorkspaceSplitPane("right");
                    else if (leftTab?.kind === "chat") focusWorkspaceSplitPane("left");
                  }}
                >
                  <Suspense fallback={null}>
                    <ChatPage
                      embedded
                      hideSidebar
                      owner={false}
                      isActive={focusedTab?.kind === "chat" && focusedTab.refId === chatPaneTopics[1] && !nav.settingsOpen}
                      visible={!nav.settingsOpen}
                      splitActive={splitActive}
                      paneTopicId={chatPaneTopics[1]}
                    />
                  </Suspense>
                </div>
              )}
              {mounted.terminal && (
                <div
                  className={`chat-app-panel${terminalVisible ? `${paneClass("terminal")}${sameKindSplit && leftTab?.kind === "terminal" ? " pane-span" : ""}${paneFocusedClass("terminal")}` : " chat-app-panel-hidden"}`}
                  aria-hidden={!terminalVisible}
                  inert={!terminalVisible}
                  onMouseDown={() => {
                    if (!splitActive) return;
                    if (leftTab?.kind === "terminal" && rightTab?.kind !== "terminal") focusWorkspaceSplitPane("left");
                    else if (rightTab?.kind === "terminal" && leftTab?.kind !== "terminal") focusWorkspaceSplitPane("right");
                  }}
                >
                  <Suspense fallback={null}>
                    <TerminalPage
                      hideSidebar
                      splitWithChat={splitActive && chatPaneTopics.length > 0}
                      visibleTabIds={terminalVisible && !nav.settingsOpen ? terminalPaneIds : []}
                      focusedTabId={terminalFocused ? focusedTab?.refId ?? null : null}
                      isActive={terminalVisible && terminalFocused && !nav.settingsOpen}
                    />
                  </Suspense>
                </div>
              )}
              <div
                className={`chat-app-panel${browserVisible ? `${paneClass("browser")}${sameKindSplit && leftTab?.kind === "browser" ? " pane-span" : ""}${paneFocusedClass("browser")}` : " chat-app-panel-hidden"}`}
                aria-hidden={!browserVisible}
                inert={!browserVisible}
                onMouseDown={() => {
                  if (!splitActive) return;
                  if (leftTab?.kind === "browser" && rightTab?.kind !== "browser") focusWorkspaceSplitPane("left");
                  else if (rightTab?.kind === "browser" && leftTab?.kind !== "browser") focusWorkspaceSplitPane("right");
                }}
              >
                <ChatBrowserPane
                  active={browserVisible && !nav.settingsOpen}
                  visibleTabIds={browserVisible ? browserPaneIds : undefined}
                  focusedTabId={browserFocused ? focusedTab?.refId ?? null : browserPaneIds[0] ?? null}
                  paneFocused={browserFocused && !nav.settingsOpen}
                />
              </div>
              {tabsEmpty && <Workbench controller={workbench} />}
            </main>
          </div>
          <WorkspaceStatusBar home={tabsEmpty ? workbench : undefined} />
          {!nav.settingsOpen && <WorkbenchOverlays controller={workbench} onCommands={openPalette} />}
        </div>
        {mounted.settings && (
          <div
            className={`chat-app-settings-layer${nav.settingsOpen ? "" : " hidden"}`}
            aria-hidden={!nav.settingsOpen}
            inert={!nav.settingsOpen}
          >
            <Suspense fallback={null}>
              <SettingsPage embedded onBack={() => patchWorkspaceNav({ settingsOpen: false })} />
            </Suspense>
          </div>
        )}
      </div>

      <AgentOpsHost />
      <ReferenceTargetPicker />
      <CommandPalette
        key={paletteOpen ? "open" : "closed"}
        open={paletteOpen}
        items={paletteItems}
        onClose={() => setPaletteOpen(false)}
        onPick={pickCommand}
      />
    </div>
  );
}

export default function ChatApp() {
  return (
    <ToastProvider>
      <ChatWindow />
    </ToastProvider>
  );
}
