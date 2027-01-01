import { canOpenTerminal } from "../shared/terminalSupport";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@cherrystudio/ui";
import { Book, Bot, Columns2, Ellipsis, Globe, History, MessageSquare, Plug, SlidersHorizontal, Plus, Puzzle, SquareTerminal, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal, flushSync } from "react-dom";
import { usePointerDrag } from "../hooks/usePointerDrag";
import { browserTabLabel, type BrowserTab } from "../shared/browser";
import { getChatAgents } from "../shared/settings";
import { show, useResources, talk, failure } from "./resources/actions";
import ChatBindingIcon from "./ChatBindingIcon";
import { FolderGit2, Server } from "lucide-react";
import { getSettingsSnapshot, useSettings } from "../shared/settingsStore";
import {
  createAgentTopic,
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
  closeAllWorkspaceTabs,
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
  tabDragLayout,
  workspaceTabGroups,
  type WorkspaceTab,
  type WorkspaceTabGroup,
} from "../shared/workspaceTabs";
import { mergeHostRailGroups } from "../shared/workspaceRail";
import { connectHostWorkspace, requestHostConnectPicker } from "../shared/hostWorkspace";
import type { WorkbenchController } from "../hooks/useWorkbench";
import WorkspaceTabContextMenu from "./WorkspaceTabContextMenu";
import "./WorkspaceCreateMenu.css";

function useWorkspaceNav() {
  return useSyncExternalStore(subscribeWorkspaceNav, getWorkspaceNav, getWorkspaceNav);
}

function useWorkspaceTabs() {
  return useSyncExternalStore(subscribeWorkspaceTabs, getWorkspaceTabs, getWorkspaceTabs);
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
  if (tab.kind === "project" && !tab.title) return getSettingsSnapshot().workspaceResources?.projects.find(p => p.id === tab.refId)?.name || "项目";
  if (tab.kind === "host" && !tab.title) return tab.refId === "local" ? "本机" : getSettingsSnapshot().sshHosts.find(h => h.id === tab.refId)?.name || "主机";
  if (tab.title) return tab.title;
  if (tab.kind === "pi") return "Pi 插件";
  if (tab.kind === "chat") {
    const topic = nav.chat.topics.find((item) => item.id === tab.refId);
    return workspaceTabTitle({ surface: "chat", topicName: topic?.name, agentName: topic ? undefined : "对话" });
  }
  if (tab.kind === "terminal") {
    const session = nav.terminal.sessions?.find(t => t.id === tab.refId);
    if (session) return session.title;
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
  if (kind === "host") return <Server size={16} />;
  if (kind === "project") return <FolderGit2 size={16} />;
  if (kind === "pi") return <Puzzle size={16} />;
  if (kind === "browser") return <Globe size={16} />;
  if (kind === "terminal") return <SquareTerminal size={16} />;
  if (kind === "knowledge") return <Book size={16} />;
  return <MessageSquare size={16} />;
}

function groupTitle(
  group: WorkspaceTabGroup,
  nav: ReturnType<typeof getWorkspaceNav>,
  browserTabs: BrowserTab[],
) {
  const titles = group.tabs.map((tab) => tabTitle(tab, nav, browserTabs));
  if (titles.every((title) => title === titles[0])) return titles[0] || "标签";
  return titles.filter(Boolean).join(" / ") || "标签";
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

function measureTabStrip(tabs: HTMLDivElement) {
  const items = Array.from(tabs.querySelectorAll<HTMLButtonElement>("[data-tab-id]"), (node) => {
    const { left, width } = node.getBoundingClientRect();
    return { node, id: node.dataset.tabId!, left, width, pinned: node.classList.contains("pinned") };
  });
  return { items, scrollLeft: tabs.scrollLeft };
}

type TabStrip = ReturnType<typeof measureTabStrip>;

function clearTabOffsets(strip: TabStrip | null) {
  strip?.items.forEach(({ node }) => { node.style.transform = ""; });
}

// Keep each tab at its current visual position across the DOM reorder, then
// animate just the remaining distance, even if the neighbours are mid-slide.
function settleTabStrip(strip: TabStrip, commit: () => void) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    commit();
    return;
  }
  const before = strip.items.map(({ node }) => node.getBoundingClientRect().left);
  commit();
  const deltas = strip.items.map(({ node }, i) => before[i] - node.getBoundingClientRect().left);
  strip.items.forEach(({ node }, i) => {
    if (!node.isConnected || Math.abs(deltas[i]) < 0.5) return;
    node.animate(
      [{ transform: "translateX(" + deltas[i] + "px)" }, { transform: "none" }],
      { id: "workspace-tab-settle", duration: 150, easing: "cubic-bezier(0.2, 0.75, 0.25, 1)" },
    );
  });
}

export default function WorkspaceCreateMenu({
  browserTabs,
  onNewBrowserTab,
  workbench,
  children,
}: {
  children?: React.ReactNode;
  browserTabs: BrowserTab[];
  onNewBrowserTab: () => void;
  workbench: WorkbenchController;
}) {
  const nav = useWorkspaceNav();
  const workspaceTabs = useWorkspaceTabs();
  const settings = useSettings();
  const resources = useResources();
  const resource = resources.all.find(r => r.kind === resources.nav.surface && r.id === resources.nav.resourceId);
  const agents = getChatAgents(settings);
  const hosts = useMemo(
    () => mergeHostRailGroups(nav.terminal.groups, settings.sshHosts),
    [nav.terminal.groups, settings.sshHosts],
  );
  const agentId = activeChatAgentId(nav, settings.activeChatAgentId);
  const agent = agents.find((item) => item.id === agentId) ?? agents[0];
  const host = activeHostGroup(hosts, nav.terminal.activeTabId) ?? hosts[0];
  const tabsRef = useRef<HTMLDivElement>(null);
  const startTabDrag = usePointerDrag();
  const dragRef = useRef<{
    tabId: string;
    button: HTMLButtonElement;
    startClientX: number;
    startClientY: number;
    lastClientX: number;
    scrollFrame: number | null;
    strip: TabStrip | null;
    dropIndex: number | null;
    offsetX: number;
    offsetY: number;
    previewWidth: number;
    previewHeight: number;
    hoverTabId: string | null;
    mode: "pending" | "reorder" | "merge";
  } | null>(null);
  const suppressClickRef = useRef(false);
  const pageDropRef = useRef<{ targetId: string; side: "left" | "right" } | null>(null);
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
    group: WorkspaceTabGroup;
  } | null>(null);
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const tabs = tabsRef.current;
    const active = tabs?.querySelector<HTMLElement>(".workspace-create-tab.active");
    if (!tabs || !active) return;
    const reveal = () => active.scrollIntoView?.({ inline: "nearest", block: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(tabs);
    return () => observer.disconnect();
  }, [workspaceTabs.activeTabId, workspaceTabs.tabs.length]);

  useEffect(() => {
    if (!renamingTabId) return;
    renameRef.current?.focus();
    renameRef.current?.select();
  }, [renamingTabId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (window.electronAPI?.isWindows && (event.defaultPrevented || event.isComposing || event.keyCode === 229)) return;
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

  const resetTabDrag = () => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.scrollFrame != null) cancelAnimationFrame(drag.scrollFrame);
    suppressClickRef.current = drag.mode !== "pending";
    dragRef.current = null;
    clearTabOffsets(drag.strip);
    pageDropRef.current = null;
    delete drag.button.dataset.dragging;
    setPageDrop(null);
    setPreview(null);
    document.body.classList.remove("workspace-tab-reordering", "workspace-tab-merging");
  };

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

  const updateTabDropTarget = () => {
    const drag = dragRef.current;
    const tabs = tabsRef.current;
    if (drag?.mode !== "reorder" || !drag.strip || !tabs) return;
    const { lastClientX: clientX, strip } = drag;
    const x = clientX + tabs.scrollLeft - strip.scrollLeft;
    const layout = tabDragLayout(strip.items, drag.tabId, x - drag.startClientX);
    if (!layout) return;
    const hovered = strip.items.find((item) => x >= item.left && x <= item.left + item.width);
    if (hovered) drag.hoverTabId = hovered.id;

    const { left, right } = tabs.getBoundingClientRect();
    const step = clientX < left + 24 ? -10 : clientX > right - 24 ? 10 : 0;
    strip.items.forEach(({ id, node }, i) => {
      if (id !== drag.tabId && drag.dropIndex === layout.index) return;
      const dx = layout.offsets[i];
      node.style.transform = dx ? "translate3d(" + dx + "px, 0, 0)" : "";
    });
    drag.dropIndex = layout.index;

    // Continue scrolling while the pointer rests at the edge of an overflowing strip.
    if (!step || drag.scrollFrame != null || tabs.scrollWidth <= tabs.clientWidth) return;
    drag.scrollFrame = requestAnimationFrame(() => {
      drag.scrollFrame = null;
      if (dragRef.current !== drag || drag.mode !== "reorder") return;
      const previous = tabs.scrollLeft;
      tabs.scrollLeft += step;
      if (tabs.scrollLeft !== previous) updateTabDropTarget();
    });
  };

  const updatePageDropTarget = (clientX: number, clientY: number) => {
    const drag = dragRef.current;
    if (drag?.mode !== "merge") return;
    const box = pageDropBox(clientX, clientY);
    const targetId = mergeTargetTabId(drag.tabId);
    if (!box || !targetId || draggedTabIsPaired(drag.tabId)) {
      clearPageDrop();
      return;
    }
    pageDropRef.current = { targetId, side: box.side };
    setPageDrop(box);
  };

  const finishTabDrag = () => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.mode === "reorder" && drag.strip && drag.dropIndex != null) {
      const index = drag.dropIndex;
      settleTabStrip(drag.strip, () => {
        flushSync(() => {
          reorderWorkspaceTabs(drag.tabId, index);
          const { splits, activeTabId } = getWorkspaceTabs();
          const group = workspaceTabGroups().find((item) => item.id === drag.tabId);
          if (group && !groupActive(group, activeTabId)) activateGroup(group, splits);
          resetTabDrag();
        });
        drag.button.scrollIntoView({ inline: "nearest", block: "nearest" });
      });
      return;
    }
    if (drag.mode === "merge" && pageDropRef.current) {
      mergeWorkspaceTabOntoPage(drag.tabId, pageDropRef.current.targetId, pageDropRef.current.side);
    }
    resetTabDrag();
  };

  const onTabPointerDown = (tabId: string, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!event.isPrimary || event.button !== 0 || dragRef.current) return;
    suppressClickRef.current = false;
    for (const animation of tabsRef.current?.getAnimations({ subtree: true }) ?? []) {
      if (animation.id === "workspace-tab-settle") animation.cancel();
    }
    const button = event.currentTarget;
    const rect = button.getBoundingClientRect();
    dragRef.current = {
      tabId,
      button,
      startClientX: event.clientX,
      startClientY: event.clientY,
      lastClientX: event.clientX,
      scrollFrame: null,
      strip: null,
      dropIndex: null,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      previewWidth: rect.width,
      previewHeight: rect.height,
      hoverTabId: null,
      mode: "pending",
    };
    startTabDrag(event, {
      move: onTabPointerMove,
      end: finishTabDrag,
      cancel: () => {
        const drag = dragRef.current;
        if (drag?.mode === "reorder" && drag.strip && button.isConnected) {
          settleTabStrip(drag.strip, resetTabDrag);
        } else {
          resetTabDrag();
        }
      },
    });
  };

  const onTabPointerMove = (event: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const { clientX, clientY } = event;
    if (drag.mode === "pending") {
      if (Math.hypot(clientX - drag.startClientX, clientY - drag.startClientY) < 4) return;
      drag.button.dataset.dragging = "true";
    }
    drag.lastClientX = clientX;
    const tabs = tabsRef.current;
    if (!tabs) return;
    const topbar = tabs.closest(".chat-app-topbar");
    const onTabBar = pointInRect(topbar?.getBoundingClientRect() ?? null, clientX, clientY);
    const mode = onTabBar ? "reorder" : "merge";
    if (drag.mode !== mode) {
      drag.mode = mode;
      document.body.classList.toggle("workspace-tab-reordering", onTabBar);
      document.body.classList.toggle("workspace-tab-merging", !onTabBar);
      clearPageDrop();
      drag.dropIndex = null;
      if (onTabBar) {
        drag.strip ??= measureTabStrip(tabs);
        setPreview(null);
      } else {
        // Keep the same coordinates if the pointer returns during the slide back.
        clearTabOffsets(drag.strip);
        const dragged = workspaceTabGroups().find((group) => group.id === drag.tabId);
        if (!dragged) return;
        setPreview({
          x: clientX - drag.offsetX,
          y: clientY - drag.offsetY,
          width: drag.previewWidth,
          height: drag.previewHeight,
          title: groupTitle(dragged, nav, browserTabs),
          group: dragged,
        });
      }
    }
    if (onTabBar) {
      updateTabDropTarget();
    } else {
      // Only reveal another page when entering the workspace to split. Passing
      // over tabs during a horizontal reorder must not switch sessions.
      if (drag.hoverTabId && drag.hoverTabId !== drag.tabId && !draggedTabIsPaired(drag.tabId)
          && pointInRect(workspaceBody()?.getBoundingClientRect() ?? null, clientX, clientY)) {
        const target = workspaceTabGroups().find((group) => group.id === drag.hoverTabId);
        if (target && !groupActive(target, getWorkspaceTabs().activeTabId)) {
          activateWorkspaceTab(target.id, { restoreHostSplit: false });
        }
        drag.hoverTabId = null;
      }
      updatePageDropTarget(clientX, clientY);
      movePreview(clientX, clientY);
    }
  };

  const renderGroupIcon = (group: WorkspaceTabGroup) => {
    const icons = group.tabs.map(tab => tab.kind === "chat" ? (
      <ChatBindingIcon key={tab.id} size={16} topic={nav.chat.topics.find(t => t.id === tab.refId)}
        pin={settings.workspaceResources?.pins?.[tab.refId]}>
        <MessageSquare size={16} />
      </ChatBindingIcon>
    ) : <TabIcon key={tab.id} kind={tab.kind} />);
    return group.split ? <span className="workspace-create-tab-split-icon" aria-hidden>{icons}</span> : icons;
  };
  const tabGroups = workspaceTabGroups(workspaceTabs.tabs, workspaceTabs.splits);
  const currentGroup = tabGroups.find(group => groupActive(group, workspaceTabs.activeTabId));
  return <>
    <div className="workspace-create">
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
              className={`workspace-create-tab${active ? " active" : ""}${group.tabs.some((item) => item.pinned) ? " pinned" : ""}${group.split ? " in-split" : ""}`}
              style={tab.color ? { boxShadow: `inset 0 -2px 0 ${tab.color}` } : undefined}
              title={browser?.control ? `${title} · 智能体正在操作` : title}
              onPointerDown={(event) => onTabPointerDown(group.id, event)}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setMenu({ tabId: group.id, x: event.clientX, y: event.clientY });
              }}
              onClick={(event) => {
                if (event.detail && suppressClickRef.current) {
                  suppressClickRef.current = false;
                  return;
                }
                activateGroup(group, workspaceTabs.splits);
              }}
            >
              {renderGroupIcon(group)}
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
                <X size={13} />
              </span>
            </button>
          );
        })}
      </div>
      <DropdownMenu open={workbench.createOpen} onOpenChange={workbench.setCreateOpen}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="workspace-create-plus" title="新建" aria-label="新建">
            <Plus size={16} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="workspace-create-menu">
          {!currentGroup ? (
            <>
              <DropdownMenuLabel>新建标签页</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => void workbench.start({ text: "", attachments: [] })}>
                <MessageSquare size={14} /> 新建对话
              </DropdownMenuItem>
              {canOpenTerminal() && <DropdownMenuItem onSelect={() => void workbench.terminal()}>
                <SquareTerminal size={14}/> 本地终端
              </DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => workbench.setModal("hosts")}><Plug size={14}/> 连接主机</DropdownMenuItem>
              <DropdownMenuItem onSelect={onNewBrowserTab}><Globe size={14}/> 浏览器</DropdownMenuItem>
            </>
          ) : resource && (nav.surface === "host" || nav.surface === "project") ? (
            <>
              <DropdownMenuLabel>{resource.name}</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => void talk(resource).catch(failure)}><MessageSquare size={14} />新对话</DropdownMenuItem>
              {canOpenTerminal(resource.hostId) && <DropdownMenuItem onSelect={() => show("terminal",resource)}><SquareTerminal size={14} />新建终端</DropdownMenuItem>}
            </>
          ) : nav.surface === "browser" ? (
            <>
              <DropdownMenuLabel>浏览器</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => onNewBrowserTab()}>
                <Globe size={14} />
                新建浏览器标签页
              </DropdownMenuItem>
            </>
          ) : nav.surface === "terminal" && host && canOpenTerminal(host.key) ? (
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

          <DropdownMenuItem onSelect={() => show("project")}><FolderGit2 size={14} />新建项目</DropdownMenuItem>
          <DropdownMenuSeparator />

          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Bot size={14} />
              智能体对话
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent collisionPadding={8}>
                {agents.map((item) => (
                  <DropdownMenuItem key={item.id} onSelect={() => createAgentTopic(item.id)}>
                    为 {item.name} 新建对话
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>

          {currentGroup && !(nav.surface === "terminal" && host && host.kind !== "quick") && (
            <DropdownMenuItem onSelect={() => requestHostConnectPicker()}>
              <MessageSquare size={14} />
              连接主机
            </DropdownMenuItem>
          )}

          {currentGroup && !resource && (canOpenTerminal() || settings.sshHosts.length > 0) && !(nav.surface === "terminal" && host) && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <SquareTerminal size={14} />
                新建终端
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent collisionPadding={8}>
                  {canOpenTerminal() && <DropdownMenuItem onSelect={() => createHostTerminal("local")}>
                    本机
                  </DropdownMenuItem>}
                  {settings.sshHosts.map((item) => (
                    <DropdownMenuItem key={item.id} onSelect={() => createHostTerminal(`host:${item.id}`)}>
                      {item.name || item.host}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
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
          {currentGroup && nav.surface !== "browser" && (
            <DropdownMenuItem onSelect={() => onNewBrowserTab()}>
              <Globe size={14} />
              新建浏览器标签页
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={workbench.restore}><History size={14}/> 重新打开关闭的标签页</DropdownMenuItem>
          {currentGroup && <DropdownMenuItem onSelect={closeAllWorkspaceTabs}>关闭所有标签页</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <div className="chat-app-topbar-drag" aria-hidden />
    <Button variant="ghost" className="chat-browser-toggle" aria-label="左右分屏"
      title={currentGroup?.split ? "取消分屏" : "左右分屏"}
      aria-pressed={!!currentGroup?.split}
      disabled={!currentGroup || workspaceTabs.tabs.length < 2}
      onClick={() => {
        if (currentGroup?.split) clearWorkspaceSplit();
        else if (currentGroup) splitWorkspaceTab(currentGroup.id, "right");
      }}>
      <Columns2 size={16} />
    </Button>
    {children}
    {!currentGroup ? <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="chat-browser-toggle" aria-label="工作台操作" title="工作台操作"><Ellipsis size={17}/></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="workspace-create-menu">
        <DropdownMenuItem onSelect={workbench.restore}><History size={14}/> 重新打开关闭的标签页</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => workbench.setModal("preferences")}><SlidersHorizontal size={14}/> 工作台偏好</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu> : <Button variant="ghost" className="chat-browser-toggle" aria-label="标签操作" title="标签操作"
      aria-haspopup="menu" disabled={!currentGroup}
      onClick={event => {
        if (!currentGroup) return;
        const { left, bottom } = event.currentTarget.getBoundingClientRect();
        setMenu({ tabId: currentGroup.id, x: left, y: bottom + 4 });
      }}>
      <Ellipsis size={17} />
    </Button>}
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
            onCloseAll={closeAllWorkspaceTabs}
            onRestore={workbench.restore}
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
          {renderGroupIcon(preview.group)}
          <span className="workspace-create-tab-label">{preview.title}</span>
        </div>,
        document.body,
      )}
  </>;
}
