import { getTerminalSessionId, subscribeTerminalSessions } from "../shared/terminalSessionRegistry";
import { Button, warning } from "@cherrystudio/ui";
import {
  ChevronDown,
  MessageSquare,
  PanelLeft,
  Plus,
  Search,
  Settings,
  SquareTerminal,
  Plug,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import AgentAvatar from "./AgentAvatar";
import AgentContextMenu from "./chat/AgentContextMenu";
import { useSidebarWidth } from "../hooks/useSidebarWidth";
import { useSettings, setSettings } from "../shared/settingsStore";
import { getChatAgents, updateAgentInSettings } from "../shared/settings";
import {
  getWorkspaceNav,
  openWorkspaceSettings,
  patchWorkspaceNav,
  requestCreateAgent,
  requestEditAgent,
  selectChatAgent,
  selectChatTopic,
  selectTerminalItem,
  showWorkspaceSurface,
  subscribeWorkspaceNav,
} from "../shared/workspaceNav";
import { RAIL_WIDTH, RAIL_WIDTH_KEY } from "../shared/sidebarWidth";
import { agentRailPreview, mergeHostRailGroups, railMatches } from "../shared/workspaceRail";
import { connectHostWorkspace, openBoundHostSession } from "../shared/hostWorkspace";
import TerminalHostPicker from "./terminal/TerminalHostPicker";
import type { SidebarGroup, SidebarItem } from "./terminal/terminalSidebarGroups";
import type { SshHost } from "../shared/terminalSettings";
import "../pages/TerminalPage.css";
import "./AppRail.css";

function useWorkspaceNav() {
  return useSyncExternalStore(subscribeWorkspaceNav, getWorkspaceNav, getWorkspaceNav);
}

export function SidebarToggle() {
  const nav = useWorkspaceNav();
  return (
    <button
      type="button"
      className="sidebar-toggle"
      title="切换侧边栏"
      aria-label="切换侧边栏"
      aria-expanded={!nav.railCollapsed}
      onClick={() => patchWorkspaceNav({ railCollapsed: !nav.railCollapsed })}
    >
      <PanelLeft size={16} />
    </button>
  );
}

export default function AppRail({
  onSearch,
}: {
  onSearch: () => void;
}) {
  const settings = useSettings();
  const nav = useWorkspaceNav();
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [showAllTopics, setShowAllTopics] = useState<Record<string, boolean>>({});
  const [agentMenu, setAgentMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [connectPicker, setConnectPicker] = useState<{ top: number; left: number } | null>(null);
  const connectBtnRef = useRef<HTMLButtonElement>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const agents = getChatAgents(settings);
  const hosts = useMemo(
    () => mergeHostRailGroups(nav.terminal.groups, settings.sshHosts),
    [nav.terminal.groups, settings.sshHosts],
  );

  const toggle = (key: string) => {
    setFolded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const setOpen = (key: string, open: boolean) => {
    setFolded((prev) => ({ ...prev, [key]: !open }));
  };

  const collapsed = nav.railCollapsed;
  const searching = Boolean(query.trim());
  const { width: railWidth, onResizeStart, resetWidth } = useSidebarWidth(RAIL_WIDTH_KEY, RAIL_WIDTH);

  useEffect(() => {
    if (!renamingId) return;
    renameRef.current?.focus();
    renameRef.current?.select();
  }, [renamingId]);

  useEffect(() => {
    if (!agentMenu) return;
    const close = () => setAgentMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [agentMenu]);

  const openConnectPicker = () => {
    const rect = connectBtnRef.current?.getBoundingClientRect();
    setConnectPicker({
      top: Math.max(12, (rect?.bottom ?? 80) + 6),
      left: Math.max(12, rect?.left ?? 16),
    });
  };

  useEffect(() => {
    const onPicker = () => openConnectPicker();
    window.addEventListener("host:connect-picker", onPicker);
    return () => window.removeEventListener("host:connect-picker", onPicker);
  }, []);

  const connectTarget = (target: { kind: "local" } | { kind: "host"; hostId: string } | { kind: "quick"; host: SshHost }, agentId?: string) => {
    setConnectPicker(null);
    void connectHostWorkspace(target, { agentId }).catch((error) => {
      warning(error.message);
    });
  };

  const commitRename = (agentId: string) => {
    const name = renameValue.trim();
    setRenamingId(null);
    if (!name) return;
    setSettings((prev) => updateAgentInSettings(prev, agentId, { name }));
  };

  return (
    <aside
      className={`app-rail${collapsed ? " collapsed" : ""}`}
      style={{ width: collapsed ? 0 : railWidth }}
      aria-label="工作区导航"
      inert={nav.settingsOpen || collapsed}
      aria-hidden={nav.settingsOpen || collapsed}
    >
      <div className="app-rail-drag">
        {!collapsed && <SidebarToggle />}
      </div>
      {!collapsed && (
        <div
          className="app-rail-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整侧栏宽度"
          aria-valuemin={RAIL_WIDTH.min}
          aria-valuemax={RAIL_WIDTH.max}
          aria-valuenow={railWidth}
          onPointerDown={onResizeStart}
          onDoubleClick={resetWidth}
        />
      )}
      <div className="app-rail-toolbar">
        <label className="app-rail-search">
          <Search size={14} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="筛选智能体、主机、笔记"
            aria-label="筛选导航"
          />
          <button type="button" className="app-rail-search-jump" onClick={onSearch} title="跳转">
            ⌘K
          </button>
        </label>
      </div>

      <div className="app-rail-scroll">
        <section className="app-rail-section">
          <header className="app-rail-section-head">
            <span>智能体</span>
            <button
              type="button"
              className="app-rail-add"
              title="新建智能体"
              onClick={() => requestCreateAgent()}
            >
              <Plus size={14} />
            </button>
          </header>
          {agents.filter((agent) => {
            const topics = nav.chat.topics.filter((topic) => topic.agentId === agent.id && !topic.terminalTabId);
            return railMatches(query, agent.name, ...topics.map((topic) => topic.name));
          }).map((agent) => {
            const topics = nav.chat.topics
              .filter((topic) => topic.agentId === agent.id && !topic.terminalTabId)
              .filter((topic) => railMatches(query, topic.name, agent.name))
              .sort((a, b) => b.orderKey - a.orderKey);
            const active = nav.surface === "chat" && topics.some((topic) => topic.id === nav.chat.activeTopicId);
            const open = searching || (folded[`agent:${agent.id}`] === undefined ? true : !folded[`agent:${agent.id}`]);
            const visibleTopics = searching || showAllTopics[agent.id] ? topics : topics.slice(0, 4);
            return (
              <div key={agent.id} className="app-rail-group">
                <div
                  className={`app-rail-row app-rail-agent${active ? " active" : ""}`}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setAgentMenu({ id: agent.id, x: event.clientX, y: event.clientY });
                  }}
                >
                  {renamingId === agent.id ? (
                    <div className="app-rail-agent-main">
                      <AgentAvatar avatar={agent.avatar} seed={agent.id} tile className="app-rail-avatar" />
                      <input
                        ref={renameRef}
                        className="app-rail-rename"
                        value={renameValue}
                        aria-label="重命名智能体"
                        onChange={(event) => setRenameValue(event.target.value)}
                        onBlur={() => commitRename(agent.id)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") commitRename(agent.id);
                          if (event.key === "Escape") setRenamingId(null);
                        }}
                      />
                    </div>
                  ) : (
                  <button
                    type="button"
                    className="app-rail-agent-main"
                    title={agent.name}
                    onClick={() => {
                      setOpen(`agent:${agent.id}`, true);
                      selectChatAgent(agent.id);
                    }}
                  >
                    <AgentAvatar avatar={agent.avatar} seed={agent.id} tile className="app-rail-avatar" />
                    <span className="app-rail-row-text">
                      <strong>{agent.name}</strong>
                      <small>{agentRailPreview(topics)}</small>
                    </span>
                  </button>
                  )}
                  <button
                    type="button"
                    className="app-rail-caret-btn"
                    title={open ? "收起对话" : "展开对话"}
                    onClick={() => toggle(`agent:${agent.id}`)}
                  >
                    <ChevronDown size={12} className={`app-rail-caret${open ? "" : " folded"}`} />
                  </button>
                </div>
                {open && (
                  <div className="app-rail-children">
                    {visibleTopics.map((topic) => {
                      const awaiting = nav.chat.awaitingTopicIds.includes(topic.id);
                      const loading = nav.chat.loadingTopicIds.includes(topic.id);
                      return (
                        <button
                          key={topic.id}
                          type="button"
                          className={`app-rail-child${nav.surface === "chat" && nav.chat.activeTopicId === topic.id ? " active" : ""}`}
                          onClick={() => selectChatTopic(topic.id)}
                        >
                          <MessageSquare size={13} />
                          <span>{topic.name || "新对话"}</span>
                          {(awaiting || loading) && <i className={`app-rail-dot${awaiting ? " awaiting" : ""}`} />}
                          <span
                            className="app-rail-child-action"
                            role="button"
                            title="删除对话"
                            onClick={(event) => {
                              event.stopPropagation();
                              window.dispatchEvent(new CustomEvent("chat:delete-topic", { detail: topic.id }));
                            }}
                          >
                            ×
                          </span>
                        </button>
                      );
                    })}
                    {!searching && topics.length > visibleTopics.length && (
                      <button
                        type="button"
                        className="app-rail-child"
                        onClick={() => setShowAllTopics((prev) => ({ ...prev, [agent.id]: true }))}
                      >
                        <span>还有 {topics.length - visibleTopics.length} 条对话</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </section>

        <section className="app-rail-section">
          <header className="app-rail-section-head">
            <span>主机</span>
            <span className="app-rail-section-actions">
              <button
                type="button"
                className="app-rail-add"
                title="新增主机"
                aria-label="新增主机"
                onClick={() => openWorkspaceSettings({ tab: "ssh", addHost: true })}
              >
                <Plus size={14} />
              </button>
              <button
                ref={connectBtnRef}
                type="button"
                className="app-rail-add"
                title="连接主机"
                aria-label="连接主机"
                onClick={openConnectPicker}
              >
                <Plug size={14} />
              </button>
            </span>
          </header>
          {hosts.filter((group) => railMatches(query, group.label, group.meta, ...group.items.map((item) => item.title))).map((group) => {
            const active = nav.surface === "terminal" && group.items.some((item) => item.tabId && item.tabId === nav.terminal.activeTabId);
            const open = searching || (folded[group.key] === undefined ? active || group.items.length > 0 : !folded[group.key]);
            return (
              <HostGroup
                key={group.key}
                group={group}
                open={open}
                query={query}
                activeTopicId={nav.chat.activeTopicId}
                activeTabId={nav.terminal.activeTabId}
                surface={nav.surface}
                topicStatus={nav.terminal.topicStatus}
                onToggle={() => toggle(group.key)}
                onOpen={() => setOpen(group.key, true)}
              />
            );
          })}
        </section>
      </div>

      <div className="app-rail-foot">
        <Button
          variant="ghost"
          size="sm"
          className={`app-rail-foot-btn${nav.settingsOpen ? " active" : ""}`}
          title="设置"
          onClick={() => {
            if (nav.settingsOpen) patchWorkspaceNav({ settingsOpen: false });
            else openWorkspaceSettings();
          }}
        >
          <Settings size={15} />
          <span>设置</span>
        </Button>
      </div>
      {connectPicker && (
        <TerminalHostPicker
          mode="connect"
          style={{ position: "fixed", top: connectPicker.top, left: connectPicker.left }}
          sshHosts={settings.sshHosts}
          onPickLocal={id => connectTarget({ kind: "local" }, id)}
          onPickHost={(hostId, id) => connectTarget({ kind: "host", hostId }, id)}
          onQuickConnect={(host, id) => connectTarget({ kind: "quick", host }, id)}
          onNewConversation={() => undefined}
          onNewLocalConversation={() => undefined}
          onClose={() => setConnectPicker(null)}
        />
      )}
      {agentMenu && (
        <div onClick={(event) => event.stopPropagation()}>
        <AgentContextMenu
          agent={agents.find((item) => item.id === agentMenu.id)}
          x={agentMenu.x}
          y={agentMenu.y}
          onDismiss={() => setAgentMenu(null)}
          onNewChat={(agentId) => {
            setAgentMenu(null);
            patchWorkspaceNav({ surface: "chat", settingsOpen: false });
            window.dispatchEvent(new CustomEvent("chat:create-topic", { detail: agentId }));
          }}
          onRename={(agentId) => {
            const agent = agents.find((item) => item.id === agentId);
            setAgentMenu(null);
            if (!agent) return;
            setRenamingId(agentId);
            setRenameValue(agent.name);
          }}
          onEdit={(agentId) => {
            setAgentMenu(null);
            requestEditAgent(agentId);
          }}
          onDuplicate={(agent) => {
            setAgentMenu(null);
            window.dispatchEvent(new CustomEvent("chat:duplicate-agent", { detail: agent.id }));
          }}
          onRequestDelete={(agentId) => {
            setAgentMenu(null);
            window.dispatchEvent(new CustomEvent("chat:delete-agent", { detail: agentId }));
          }}
        />
        </div>
      )}
    </aside>
  );
}

function openHost(group: SidebarGroup & { hostId?: string }) {
  const first = group.items[0];
  if (first?.boundTabId) {
    void openBoundHostSession(first.boundTabId, "left", first.topicId).catch(e => warning(e.message));
    return;
  }
  if (first?.tabId) {
    void openBoundHostSession(first.tabId);
    return;
  }
  if (first) {
    selectTerminalItem(first);
    return;
  }
  if (group.kind === "local") {
    void connectHostWorkspace({ kind: "local" });
    return;
  }
  showWorkspaceSurface("terminal");
}

function HostGroup({
  group,
  open,
  query,
  activeTabId,
  activeTopicId,
  surface,
  topicStatus,
  onToggle,
  onOpen,
}: {
  group: SidebarGroup & { hostId?: string };
  open: boolean;
  query: string;
  activeTabId: string;
  activeTopicId: string | null;
  surface: string;
  topicStatus: Record<string, { streaming: boolean; awaiting: boolean }>;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const items = group.items.filter((item) => railMatches(query, item.title, group.label));
  const active = surface === "terminal" && items.some((item) => item.tabId && item.tabId === activeTabId);
  return (
    <div className="app-rail-group">
      <div className={`app-rail-row app-rail-host${active ? " active" : ""}`}>
        <button
          type="button"
          className="app-rail-host-main"
          title={group.meta || group.label}
          onClick={() => {
            onOpen();
            openHost(group);
          }}
        >
          <SquareTerminal size={15} />
          <span className="app-rail-row-text">
            <strong>{group.label}</strong>
          </span>
        </button>
        {group.key !== "unassigned" && <span className="app-rail-host-actions">
          {group.kind !== "quick" && <button type="button" title="新建主机对话" onClick={() => {
            onOpen();
            window.dispatchEvent(new CustomEvent("terminal:new-conversation", { detail: group.key }));
          }}><Plus size={13} /></button>}
          <button
            type="button"
            title="再开一个终端"
            onClick={() => {
              onOpen();
              showWorkspaceSurface("terminal");
              window.dispatchEvent(new CustomEvent("terminal:new-terminal", { detail: group.key }));
            }}
          >
            <SquareTerminal size={13} />
          </button>
        </span>}
        <button
          type="button"
          className="app-rail-caret-btn"
          title={open ? "收起会话" : "展开会话"}
          onClick={onToggle}
        >
          <ChevronDown size={12} className={`app-rail-caret${open ? "" : " folded"}`} />
        </button>
      </div>
      {open && (
        <div className="app-rail-children">
          {items.map((item) => (
            <HostItem
              key={item.key}
              item={item}
              active={surface === "chat" ? !!item.tabId && item.topicId === activeTopicId
                : surface === "terminal" && Boolean(item.tabId && item.tabId === activeTabId)}
              status={item.topicId ? topicStatus[item.topicId] : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function HostItem({
  item,
  active,
  status,
}: {
  item: SidebarItem;
  active: boolean;
  status?: { streaming: boolean; awaiting: boolean };
}) {
  const session = useSyncExternalStore(subscribeTerminalSessions, () => getTerminalSessionId(item.tabId));
  const [actions, setActions] = useState(false);
  if (item.boundTabId) {
    const connected = !!session;
    const state = connected ? "已连接" : item.offline || item.connectionFailed ? "离线" : "连接中";
    const date = item.updatedAt ? new Date(item.updatedAt).toLocaleString("zh-CN", {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
    }) : "";
    const action = (name: string, detail: unknown) => {
      setActions(false);
      window.dispatchEvent(new CustomEvent(name, { detail }));
    };
    return <div className="app-rail-history" onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setActions(false);
    }}>
      <div className={`app-rail-child${active ? " active" : ""}`}>
        <button type="button" className="app-rail-history-open" title={item.title}
          onClick={() => void openBoundHostSession(item.boundTabId!, "left", item.topicId).catch(e => warning(e.message))}>
          <span>{item.title}</span>
          <small>{state} · {date}</small>
        </button>
        <button type="button" title="会话操作" aria-expanded={actions} onClick={() => setActions(!actions)}>⋯</button>
      </div>
      {actions && <div className="app-rail-history-actions">
        {item.tabId && !item.offline && <button onClick={() => action("terminal:disconnect", item.tabId)}>断开</button>}
        {item.tabId && <button onClick={() => action("terminal:delete-item", item)}>关闭</button>}
        <button onClick={() => action("terminal:delete-item", { ...item, kind: "host-chat" })}>删除对话</button>
      </div>}
    </div>;
  }
  return (
    <button
      type="button"
      className={`app-rail-child${active ? " active" : ""}`}
      onClick={() => {
        if (item.tabId) void openBoundHostSession(item.tabId);
        else selectTerminalItem(item);
      }}
    >
      <SquareTerminal size={13} />
      <span>{item.title}</span>
      {(status?.streaming || status?.awaiting) && <i className={`app-rail-dot${status.awaiting ? " awaiting" : ""}`} />}
      <span
        className="app-rail-child-action"
        role="button"
        title={item.kind === "host-chat" ? "删除对话" : "关闭会话"}
        onClick={(event) => {
          event.stopPropagation();
          window.dispatchEvent(new CustomEvent("terminal:delete-item", { detail: item }));
        }}
      >
        ×
      </span>
    </button>
  );
}
