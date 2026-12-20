import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@cherrystudio/ui";
import { Book, Bot, Globe, MessageSquare, Plus, SquareTerminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { browserTabLabel, type BrowserTab } from "../shared/browser";
import { getChatAgents } from "../shared/settings";
import { useSettings } from "../shared/settingsStore";
import {
  getWorkspaceNav,
  openWorkspaceSettings,
  requestCreateAgent,
  showWorkspaceSurface,
  subscribeWorkspaceNav,
} from "../shared/workspaceNav";
import { activeChatAgentId, activeHostGroup, workspaceTabTitle } from "../shared/workspaceCreate";
import {
  activateWorkspaceTab,
  clearWorkspaceSplit,
  closeOtherWorkspaceTabs,
  closeWorkspaceTab,
  getWorkspaceTabs,
  mergeWorkspaceTabOntoPage,
  pageDropSide,
  reorderWorkspaceTabs,
  setWorkspaceTabColor,
  setWorkspaceTabPinned,
  setWorkspaceTabTitle,
  splitWorkspaceTab,
  subscribeWorkspaceTabs,
  tabDropIndex,
  tabDropIndicator,
  workspaceTabGroups,
  type WorkspaceTab,
  type WorkspaceTabGroup,
} from "../shared/workspaceTabs";
import { mergeHostRailGroups } from "../shared/workspaceRail";
import { connectHostWorkspace, requestHostConnectPicker } from "../shared/hostWorkspace";
import WorkspaceTabContextMenu from "./WorkspaceTabContextMenu";
import "./WorkspaceCreateMenu.css";

function useWorkspaceNav() {
  return useSyncExternalStore(subscribeWorkspaceNav, getWorkspaceNav, getWorkspaceNav);
}

function useWorkspaceTabs() {
  return useSyncExternalStore(subscribeWorkspaceTabs, getWorkspaceTabs, getWorkspaceTabs);
}

function createAgentTopic(agentId: string) {
  showWorkspaceSurface("chat");
  window.dispatchEvent(new CustomEvent("chat:create-topic", { detail: agentId }));
}

function connectHostGroup(groupKey: string) {
  if (groupKey === "local") void connectHostWorkspace({ kind: "local" });
  else if (groupKey.startsWith("host:")) void connectHostWorkspace({ kind: "host", hostId: groupKey.slice("host:".length) });
}

function createHostTerminal(groupKey: string) {
  showWorkspaceSurface("terminal");
  window.dispatchEvent(new CustomEvent("terminal:new-terminal", { detail: groupKey }));
}

function tabTitle(
  tab: WorkspaceTab,
  nav: ReturnType<typeof getWorkspaceNav>,
  browserTabs: BrowserTab[],
  knowledgeName?: string,
) {
  if (tab.title) return tab.title;
  if (tab.kind === "chat") {
    const topic = nav.chat.topics.find((item) => item.id === tab.refId);
    return workspaceTabTitle({ surface: "chat", topicName: topic?.name, agentName: topic ? undefined : "对话" });
  }
  if (tab.kind === "terminal") {
    const item = nav.terminal.groups.flatMap((group) => group.items).find((entry) => entry.tabId === tab.refId);
    const host = activeHostGroup(nav.terminal.groups, tab.refId);
    return workspaceTabTitle({ surface: "terminal", hostItemTitle: item?.title, hostLabel: host?.label });
  }
  if (tab.kind === "knowledge") {
    return workspaceTabTitle({ surface: "knowledge", knowledgeName });
  }
  const browser = browserTabs.find((item) => item.id === tab.refId);
  return browser ? browserTabLabel(browser) : "新标签页";
}

function TabIcon({ kind }: { kind: WorkspaceTab["kind"] }) {
  if (kind === "browser") return <Globe size={12} />;
  if (kind === "terminal") return <SquareTerminal size={12} />;
  if (kind === "knowledge") return <Book size={12} />;
  return <MessageSquare size={12} />;
}

function SplitTabIcon({ kinds }: { kinds: WorkspaceTab["kind"][] }) {
  return (
    <span className="workspace-create-tab-split-icon" aria-hidden>
      {kinds.map((kind, index) => (
        <TabIcon key={`${kind}-${index}`} kind={kind} />
      ))}
    </span>
  );
}

function groupTitle(
  group: WorkspaceTabGroup,
  nav: ReturnType<typeof getWorkspaceNav>,
  browserTabs: BrowserTab[],
) {
  const titles = group.tabs.map((tab) => tabTitle(tab, nav, browserTabs));
  if (titles.every((title) => title === titles[0])) return titles[0] || "标签";
  return titles[0] || titles[1] || "标签";
}

function groupActive(group: WorkspaceTabGroup, activeTabId: string | null) {
  return Boolean(activeTabId && group.tabs.some((tab) => tab.id === activeTabId));
}

function activateGroup(group: WorkspaceTabGroup, splits: Array<{ leftTabId: string; rightTabId: string; focus: "left" | "right" }>) {
  if (group.split) {
    const split = splits.find((item) => item.leftTabId === group.id || item.rightTabId === group.tabs[1]?.id);
    activateWorkspaceTab(split?.focus === "right" ? (group.tabs[1]?.id ?? group.id) : group.id);
    return;
  }
  activateWorkspaceTab(group.id);
}

function pointInRect(rect: DOMRect | null, x: number, y: number, pad = 0) {
  if (!rect) return false;
  return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad;
}

function workspaceBody() {
  if (document.querySelector(".chat-app-frame.settings-open")) return null;
  return document.querySelector<HTMLElement>(".chat-app-body");
}

function draggedTabIsPaired(tabId: string) {
  return workspaceTabGroups().some((group) => group.split && group.tabs.some((tab) => tab.id === tabId));
}

function mergeTargetTabId(dragTabId: string) {
  const tabs = getWorkspaceTabs();
  const active = tabs.activeTabId;
  if (!active) return null;
  const group = workspaceTabGroups(tabs.tabs, tabs.splits).find((item) => item.tabs.some((tab) => tab.id === active));
  if (!group || group.tabs.some((tab) => tab.id === dragTabId)) return null;
  return active;
}

function pageDropBox(clientX: number, clientY: number) {
  const body = workspaceBody();
  if (!body) return null;
  const bodyRect = body.getBoundingClientRect();
  if (!pointInRect(bodyRect, clientX, clientY)) return null;
  const leftPane = body.querySelector<HTMLElement>(".chat-app-panel.pane-left:not(.chat-app-panel-hidden)");
  const rightPane = body.querySelector<HTMLElement>(".chat-app-panel.pane-right:not(.chat-app-panel-hidden)");
  let side: "left" | "right";
  let rect: { left: number; top: number; width: number; height: number };
  if (leftPane && rightPane) {
    const leftRect = leftPane.getBoundingClientRect();
    const rightRect = rightPane.getBoundingClientRect();
    side = clientX < (leftRect.right + rightRect.left) / 2 ? "left" : "right";
    const pane = side === "left" ? leftRect : rightRect;
    rect = { left: pane.left, top: pane.top, width: pane.width, height: pane.height };
  } else {
    side = pageDropSide(bodyRect, clientX);
    const half = bodyRect.width / 2;
    rect = side === "left"
      ? { left: bodyRect.left, top: bodyRect.top, width: half, height: bodyRect.height }
      : { left: bodyRect.left + half, top: bodyRect.top, width: bodyRect.width - half, height: bodyRect.height };
  }
  const margin = 10;
  return {
    side,
    x: rect.left + margin,
    y: rect.top + margin,
    width: Math.max(48, rect.width - margin * 2),
    height: Math.max(48, rect.height - margin * 2),
  };
}

export default function WorkspaceCreateMenu({
  browserTabs,
  onNewBrowserTab,
}: {
  browserTabs: BrowserTab[];
  onNewBrowserTab: () => void;
}) {
  const nav = useWorkspaceNav();
  const workspaceTabs = useWorkspaceTabs();
  const settings = useSettings();
  const agents = getChatAgents(settings);
  const hosts = useMemo(
    () => mergeHostRailGroups(nav.terminal.groups, settings.sshHosts),
    [nav.terminal.groups, settings.sshHosts],
  );
  const agentId = activeChatAgentId(nav, settings.activeChatAgentId);
  const agent = agents.find((item) => item.id === agentId) ?? agents[0];
  const host = activeHostGroup(hosts, nav.terminal.activeTabId) ?? hosts[0];
  const tabsRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    tabId: string;
    pointerId: number;
    startScreenX: number;
    startScreenY: number;
    startClientX: number;
    startClientY: number;
    startWinX: number | null;
    startWinY: number | null;
    lastScreenX: number;
    lastScreenY: number;
    lastClientX: number;
    lastClientY: number;
    offsetX: number;
    offsetY: number;
    previewWidth: number;
    previewHeight: number;
    hoverTabId: string | null;
    windowOriginScreenX: number | null;
    windowOriginScreenY: number | null;
    mode: "pending" | "reorder" | "window" | "merge";
  } | null>(null);
  const suppressClickRef = useRef(false);
  const dropIndexRef = useRef<number | null>(null);
  const pageDropRef = useRef<{ targetId: string; side: "left" | "right" } | null>(null);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [dragMode, setDragMode] = useState<"reorder" | "window" | "merge" | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [pageDrop, setPageDrop] = useState<{
    side: "left" | "right";
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const [preview, setPreview] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
    title: string;
    kind: WorkspaceTab["kind"];
    kinds?: WorkspaceTab["kind"][];
  } | null>(null);
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!renamingTabId) return;
    renameRef.current?.focus();
    renameRef.current?.select();
  }, [renamingTabId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const activeId = getWorkspaceTabs().activeTabId;
      if (!activeId) return;
      if (event.key.toLowerCase() === "w") {
        event.preventDefault();
        closeWorkspaceTab(activeId);
      }
      if (event.key.toLowerCase() === "r") {
        event.preventDefault();
        const tab = getWorkspaceTabs().tabs.find((item) => item.id === activeId);
        if (!tab) return;
        setRenamingTabId(tab.id);
        setRenameValue(tabTitle(tab, getWorkspaceNav(), browserTabs));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [browserTabs]);

  const commitRename = (tab: WorkspaceTab) => {
    const name = renameValue.trim();
    setRenamingTabId(null);
    if (!name) return;
    setWorkspaceTabTitle(tab.id, name);
    if (tab.kind === "chat") {
      void window.electronAPI?.invoke("chat:topics:rename", { topicId: tab.refId, name }).then(() => {
        window.dispatchEvent(new CustomEvent("chat:topics-changed"));
      });
    }
    if (tab.kind === "terminal") {
      const item = getWorkspaceNav().terminal.groups.flatMap((group) => group.items).find((entry) => entry.tabId === tab.refId);
      if (item?.kind === "host-chat" && item.topicId) {
        void window.electronAPI?.invoke("chat:topics:rename", { topicId: item.topicId, name }).then(() => {
          window.dispatchEvent(new CustomEvent("chat:topics-changed"));
        });
      }
    }
  };

  useEffect(() => () => {
    document.body.classList.remove("workspace-tab-reordering", "workspace-window-dragging", "workspace-tab-merging");
  }, []);

  const applyWindowDrag = () => {
    const drag = dragRef.current;
    if (
      drag?.mode !== "window"
      || drag.startWinX == null
      || drag.startWinY == null
      || drag.windowOriginScreenX == null
      || drag.windowOriginScreenY == null
    ) return;
    const x = Math.round(drag.startWinX + (drag.lastScreenX - drag.windowOriginScreenX));
    const y = Math.round(drag.startWinY + (drag.lastScreenY - drag.windowOriginScreenY));
    void window.electronAPI?.windowSetPosition(x, y);
  };

  const beginWindowDrag = () => {
    const drag = dragRef.current;
    if (!drag || drag.mode === "window") return;
    drag.mode = "window";
    drag.windowOriginScreenX = drag.lastScreenX;
    drag.windowOriginScreenY = drag.lastScreenY;
    drag.startWinX = null;
    drag.startWinY = null;
    setDragMode("window");
    setPreview(null);
    clearPageDrop();
    setDropIndex(null);
    dropIndexRef.current = null;
    document.body.classList.remove("workspace-tab-reordering", "workspace-tab-merging");
    document.body.classList.add("workspace-window-dragging");
    const pointerId = drag.pointerId;
    void window.electronAPI?.windowGetPosition().then((pos) => {
      const current = dragRef.current;
      if (!pos || !current || current.pointerId !== pointerId || current.mode !== "window") return;
      current.startWinX = pos.x;
      current.startWinY = pos.y;
      applyWindowDrag();
    });
  };

  const revealHoveredTab = (clientX: number, clientY: number, dragTabId: string) => {
    const hovered = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-tab-id]");
    const hoveredId = hovered?.dataset.tabId || null;
    const drag = dragRef.current;
    if (!drag) return;
    if (!hoveredId || hoveredId === dragTabId) {
      drag.hoverTabId = hoveredId;
      return;
    }
    if (drag.hoverTabId === hoveredId) return;
    drag.hoverTabId = hoveredId;
    const activeId = getWorkspaceTabs().activeTabId;
    const group = workspaceTabGroups().find((item) => item.id === hoveredId);
    if (group?.tabs.some((tab) => tab.id === activeId)) return;
    activateWorkspaceTab(hoveredId);
  };

  const tabRects = () => [...(tabsRef.current?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? [])].map((node) => {
    const rect = node.getBoundingClientRect();
    return { id: node.dataset.tabId || "", left: rect.left, width: rect.width };
  });

  const movePreview = (clientX: number, clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    setPreview((current) => current ? {
      ...current,
      x: clientX - drag.offsetX,
      y: clientY - drag.offsetY,
    } : current);
  };

  const clearPageDrop = () => {
    pageDropRef.current = null;
    setPageDrop(null);
  };

  const updateTabDropTarget = (clientX: number, clientY: number) => {
    const drag = dragRef.current;
    if (drag?.mode !== "reorder") return;
    const nextIndex = tabDropIndex(tabRects(), drag.tabId, clientX);
    dropIndexRef.current = nextIndex;
    setDropIndex(nextIndex);
    movePreview(clientX, clientY);
  };

  const updatePageDropTarget = (clientX: number, clientY: number) => {
    const drag = dragRef.current;
    if (drag?.mode !== "merge") return;
    movePreview(clientX, clientY);
    const box = pageDropBox(clientX, clientY);
    const targetId = mergeTargetTabId(drag.tabId);
    if (!box || !targetId || draggedTabIsPaired(drag.tabId)) {
      clearPageDrop();
      return;
    }
    pageDropRef.current = { targetId, side: box.side };
    setPageDrop(box);
  };

  const finishTabDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.mode !== "pending") suppressClickRef.current = true;
    if (drag.mode === "reorder" && dropIndexRef.current != null && event.type !== "pointercancel") {
      reorderWorkspaceTabs(drag.tabId, dropIndexRef.current);
      activateWorkspaceTab(drag.tabId);
    }
    if (drag.mode === "merge" && pageDropRef.current && event.type !== "pointercancel") {
      mergeWorkspaceTabOntoPage(drag.tabId, pageDropRef.current.targetId, pageDropRef.current.side);
    }
    dragRef.current = null;
    dropIndexRef.current = null;
    pageDropRef.current = null;
    setDraggingTabId(null);
    setDragMode(null);
    setDropIndex(null);
    setPageDrop(null);
    setPreview(null);
    document.body.classList.remove("workspace-tab-reordering", "workspace-window-dragging", "workspace-tab-merging");
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onTabPointerDown = (tabId: string, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest(".workspace-create-tab-close")) return;
    suppressClickRef.current = false;
    const rect = event.currentTarget.getBoundingClientRect();
    dragRef.current = {
      tabId,
      pointerId: event.pointerId,
      startScreenX: event.screenX,
      startScreenY: event.screenY,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startWinX: null,
      startWinY: null,
      lastScreenX: event.screenX,
      lastScreenY: event.screenY,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      previewWidth: rect.width,
      previewHeight: rect.height,
      hoverTabId: null,
      windowOriginScreenX: null,
      windowOriginScreenY: null,
      mode: "pending",
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onTabPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.lastScreenX = event.screenX;
    drag.lastScreenY = event.screenY;
    drag.lastClientX = event.clientX;
    drag.lastClientY = event.clientY;
    const dx = Math.abs(event.clientX - drag.startClientX);
    const dy = Math.abs(event.clientY - drag.startClientY);
    const tabBar = tabsRef.current?.getBoundingClientRect() ?? null;
    const body = workspaceBody();
    const bodyRect = body?.getBoundingClientRect() ?? null;
    const onTabBar = pointInRect(tabBar, event.clientX, event.clientY, 10);
    const inBody = pointInRect(bodyRect, event.clientX, event.clientY);
    const outsideWindow = event.clientX < 0
      || event.clientY < 0
      || event.clientX > window.innerWidth
      || event.clientY > window.innerHeight;
    const canReorder = workspaceTabGroups().length > 1;
    const showPreview = () => {
      const dragged = workspaceTabGroups().find((group) => group.tabs.some((tab) => tab.id === drag.tabId));
      if (!dragged) return;
      setPreview({
        x: event.clientX - drag.offsetX,
        y: event.clientY - drag.offsetY,
        width: drag.previewWidth,
        height: drag.previewHeight,
        title: groupTitle(dragged, nav, browserTabs),
        kind: dragged.tabs[0]?.kind ?? "chat",
        kinds: dragged.split ? dragged.tabs.map((tab) => tab.kind) : undefined,
      });
    };
    const applyTabMode = (mode: "reorder" | "merge") => {
      if (drag.mode === mode) return;
      document.body.classList.remove("workspace-tab-reordering", "workspace-window-dragging", "workspace-tab-merging");
      drag.mode = mode;
      setDragMode(mode);
      document.body.classList.add(mode === "reorder" ? "workspace-tab-reordering" : "workspace-tab-merging");
      showPreview();
      if (mode === "reorder") clearPageDrop();
      else {
        setDropIndex(null);
        dropIndexRef.current = null;
      }
    };
    if (drag.mode === "pending") {
      if (Math.hypot(dx, dy) < 4) return;
      setDraggingTabId(drag.tabId);
    }
    if (outsideWindow) {
      beginWindowDrag();
      applyWindowDrag();
      return;
    }
    if (drag.mode === "window") {
      document.body.classList.remove("workspace-window-dragging");
    }
    revealHoveredTab(event.clientX, event.clientY, drag.tabId);
    if (inBody) applyTabMode("merge");
    else if (canReorder && (onTabBar || drag.mode === "pending" || drag.mode === "reorder" || drag.mode === "window")) {
      applyTabMode("reorder");
    } else if (drag.mode === "pending" || drag.mode === "window") {
      applyTabMode(canReorder ? "reorder" : "merge");
    }
    if (drag.mode === "reorder") updateTabDropTarget(event.clientX, event.clientY);
    else if (drag.mode === "merge") updatePageDropTarget(event.clientX, event.clientY);
  };

  const tabGroups = workspaceTabGroups(workspaceTabs.tabs, workspaceTabs.splits);
  const dropIndicator = draggingTabId != null && dropIndex != null
    ? tabDropIndicator(tabGroups, draggingTabId, dropIndex)
    : null;

  return (
    <div className={`workspace-create${dragMode === "reorder" ? " is-reordering" : ""}${dragMode === "window" ? " is-window-dragging" : ""}${dragMode === "merge" ? " is-merging" : ""}`}>
      <div className="workspace-create-tabs" role="tablist" aria-label="工作区标签" ref={tabsRef}>
        {tabGroups.map((group) => {
          const tab = group.tabs[0];
          if (!tab) return null;
          const title = groupTitle(group, nav, browserTabs);
          const active = groupActive(group, workspaceTabs.activeTabId);
          const browser = tab.kind === "browser" ? browserTabs.find((item) => item.id === tab.refId) : undefined;
          const renaming = group.tabs.some((item) => item.id === renamingTabId);
          return (
            <button
              type="button"
              role="tab"
              key={group.id}
              aria-selected={active}
              data-kind={group.split ? "split" : tab.kind}
              data-tab-id={group.id}
              data-split-ids={group.split ? group.tabs.map((item) => item.id).join(" ") : undefined}
              draggable={false}
              className={`workspace-create-tab${active ? " active" : ""}${tab.pinned ? " pinned" : ""}${group.split ? " in-split" : ""}${draggingTabId === group.id ? " dragging" : ""}${dropIndicator?.id === group.id ? (dropIndicator.side === "left" ? " drop-before" : " drop-after") : ""}`}
              style={tab.color ? { boxShadow: `inset 0 -2px 0 ${tab.color}` } : undefined}
              title={browser?.control ? `${title} · 智能体正在操作` : title}
              onPointerDown={(event) => onTabPointerDown(group.id, event)}
              onPointerMove={onTabPointerMove}
              onPointerUp={finishTabDrag}
              onPointerCancel={finishTabDrag}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setMenu({ tabId: group.id, x: event.clientX, y: event.clientY });
              }}
              onClick={() => {
                if (suppressClickRef.current) {
                  suppressClickRef.current = false;
                  return;
                }
                activateGroup(group, workspaceTabs.splits);
              }}
            >
              {group.split ? <SplitTabIcon kinds={group.tabs.map((item) => item.kind)} /> : <TabIcon kind={tab.kind} />}
              {renaming ? (
                <input
                  ref={renameRef}
                  className="workspace-create-tab-rename"
                  value={renameValue}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => setRenameValue(event.target.value)}
                  onBlur={() => commitRename(tab)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitRename(tab);
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setRenamingTabId(null);
                    }
                  }}
                />
              ) : (
                <span className="workspace-create-tab-label">{title}</span>
              )}
              <span
                className="workspace-create-tab-close"
                role="button"
                tabIndex={-1}
                aria-label={`关闭 ${title}`}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  closeWorkspaceTab(group.id);
                }}
              >
                ×
              </span>
            </button>
          );
        })}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="workspace-create-plus" title="新建" aria-label="新建">
            <Plus size={16} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="workspace-create-menu">
          {nav.surface === "browser" ? (
            <>
              <DropdownMenuLabel>浏览器</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => onNewBrowserTab()}>
                <Globe size={14} />
                新建浏览器标签页
              </DropdownMenuItem>
            </>
          ) : nav.surface === "terminal" && host ? (
            <>
              <DropdownMenuLabel>{host.label}</DropdownMenuLabel>
              {host.kind !== "quick" && (
                <DropdownMenuItem onSelect={() => connectHostGroup(host.key)}>
                  <MessageSquare size={14} />
                  连接主机
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => createHostTerminal(host.key)}>
                <SquareTerminal size={14} />
                新建终端
              </DropdownMenuItem>
            </>
          ) : agent ? (
            <>
              <DropdownMenuLabel>{agent.name}</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => createAgentTopic(agent.id)}>
                <MessageSquare size={14} />
                新建对话
              </DropdownMenuItem>
            </>
          ) : null}

          <DropdownMenuSeparator />

          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Bot size={14} />
              智能体对话
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {agents.map((item) => (
                <DropdownMenuItem key={item.id} onSelect={() => createAgentTopic(item.id)}>
                  为 {item.name} 新建对话
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          {!(nav.surface === "terminal" && host && host.kind !== "quick") && (
            <DropdownMenuItem onSelect={() => requestHostConnectPicker()}>
              <MessageSquare size={14} />
              连接主机
            </DropdownMenuItem>
          )}

          {!(nav.surface === "terminal" && host) && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <SquareTerminal size={14} />
                新建终端
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem onSelect={() => createHostTerminal("local")}>
                  本机
                </DropdownMenuItem>
                {settings.sshHosts.map((item) => (
                  <DropdownMenuItem key={item.id} onSelect={() => createHostTerminal(`host:${item.id}`)}>
                    {item.name || item.host}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}

          <DropdownMenuSeparator />

          <DropdownMenuItem onSelect={() => requestCreateAgent()}>
            <Bot size={14} />
            新建智能体
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openWorkspaceSettings({ tab: "ssh", addHost: true })}>
            <SquareTerminal size={14} />
            新增主机
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => openWorkspaceSettings({ tab: "knowledge" })}
          >
            <Book size={14} />
            添加知识库目录
          </DropdownMenuItem>
          {nav.surface !== "browser" && (
            <DropdownMenuItem onSelect={() => onNewBrowserTab()}>
              <Globe size={14} />
              新建浏览器标签页
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {menu && (() => {
        const group = tabGroups.find((item) => item.id === menu.tabId);
        const tab = group?.tabs[0] ?? workspaceTabs.tabs.find((item) => item.id === menu.tabId);
        if (!tab || !group) return null;
        const title = groupTitle(group, nav, browserTabs);
        return (
          <WorkspaceTabContextMenu
            tab={tab}
            title={title}
            x={menu.x}
            y={menu.y}
            canSplit={!group.split && workspaceTabs.tabs.length > 1}
            split={group.split}
            canCloseOthers={tabGroups.some((group) => group.id !== tab.id && !group.tabs[0]?.pinned)}
            onSplit={(side) => splitWorkspaceTab(tab.id, side)}
            onClearSplit={() => clearWorkspaceSplit()}
            onTogglePin={() => setWorkspaceTabPinned(tab.id, !tab.pinned)}
            onCopyId={() => { void navigator.clipboard?.writeText(tab.id); }}
            onClose={() => closeWorkspaceTab(tab.id)}
            onCloseOthers={() => closeOtherWorkspaceTabs(tab.id)}
            onRename={() => {
              setRenamingTabId(tab.id);
              setRenameValue(title);
            }}
            onColor={(color) => setWorkspaceTabColor(tab.id, color)}
            onDismiss={() => setMenu(null)}
          />
        );
      })()}
      {pageDrop && createPortal(
        <div
          className={`workspace-tab-page-drop ${pageDrop.side}`}
          data-testid="tab-page-drop"
          style={{
            left: pageDrop.x,
            top: pageDrop.y,
            width: pageDrop.width,
            height: pageDrop.height,
          }}
        >
          {pageDrop.side === "left" ? "放到左侧" : "放到右侧"}
        </div>,
        document.body,
      )}
      {preview && createPortal(
        <div
          className="workspace-tab-drag-preview"
          data-testid="tab-drag-preview"
          style={{
            left: preview.x,
            top: preview.y,
            width: preview.width,
            height: preview.height,
          }}
        >
          {preview.kinds ? <SplitTabIcon kinds={preview.kinds} /> : <TabIcon kind={preview.kind} />}
          <span className="workspace-create-tab-label">{preview.title}</span>
        </div>,
        document.body,
      )}
    </div>
  );
}
