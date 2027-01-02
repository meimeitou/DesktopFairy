import { canOpenTerminal } from "../shared/terminalSupport";
import { getTerminalSessionId, subscribeTerminalSessions } from "../shared/terminalSessionRegistry";
import { Button, warning } from "@cherrystudio/ui";
import {
  ChevronDown,
  Ellipsis,
  Monitor,
  Server,
  Sun,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Settings,
  SquareTerminal,
  Plug,
  Puzzle,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { shortcutLabel } from "../shared/keyboardShortcuts";
import { openPiPlugins } from "../shared/workspaceTabs";
import { BUILTIN_PLUGINS, pluginEntries } from "../shared/piPlugins";
import AgentAvatar from "./AgentAvatar";
import ChatBindingIcon from "./ChatBindingIcon";
import { ResourceRail } from "./resources/ResourceRail";
import { show } from "./resources/actions";
import AgentContextMenu from "./chat/AgentContextMenu";
import { useSidebarWidth } from "../hooks/useSidebarWidth";
import { useSettings, setSettings } from "../shared/settingsStore";
import { getChatAgents, updateAgentInSettings } from "../shared/settings";
import {
  getWorkspaceNav,
  openWorkspaceSettings,
  createAgentTopic,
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
import { agentRailPreview, hostRailComparator, mergeHostRailGroups, railMatches } from "../shared/workspaceRail";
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
  home,
  visits,
}: {
  onSearch: () => void;
  home?: boolean;
  visits: Record<string, number>;
}) {
  const settings = useSettings();
  const nav = useWorkspaceNav();
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [showAllTopics, setShowAllTopics] = useState<Record<string, boolean>>({});
  const [agentMenu, setAgentMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [connectPicker, setConnectPicker] = useState<React.CSSProperties | null>(null);
  const pickerOpen = connectPicker !== null;
  const connectBtnRef = useRef<HTMLButtonElement>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const agents = getChatAgents(settings);
  const hosts = useMemo(
    () => mergeHostRailGroups(nav.terminal.groups, settings.sshHosts),
    [nav.terminal.groups, settings.sshHosts],
  );
  const compareHosts = useMemo(
    () => hostRailComparator(nav.terminal.groups, settings.sshHosts, settings.sshRecent, visits),
    [nav.terminal.groups, settings.sshHosts, settings.sshRecent, visits],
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
    const margin = 12;
    const gap = 6;
    const width = Math.min(320, window.innerWidth - 2 * margin);
    const below = window.innerHeight - (rect?.bottom ?? 80);
    const above = rect?.top ?? 0;
    const available = Math.max(above, below);
    setConnectPicker({
      position: "fixed",
      width,
      left: Math.max(margin, Math.min(rect?.left ?? 16, window.innerWidth - width - margin)),
      [above > below ? "bottom" : "top"]: Math.max(margin, window.innerHeight - available + gap),
      maxHeight: Math.min(420, available - gap - margin),
    });
  };

  if (nav.settingsOpen && pickerOpen) setConnectPicker(null);

  useEffect(() => {
    if (nav.settingsOpen) return;
    window.addEventListener("host:connect-picker", openConnectPicker);
    if (pickerOpen) window.addEventListener("resize", openConnectPicker);
    return () => {
      window.removeEventListener("host:connect-picker", openConnectPicker);
      window.removeEventListener("resize", openConnectPicker);
    };
  }, [pickerOpen, nav.settingsOpen]);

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
            placeholder="搜索对话、资源"
            aria-label="筛选导航"
          />
          <button type="button" className="app-rail-search-jump" onClick={onSearch} title="跳转">
            {shortcutLabel("⌘K")}
          </button>
        </label>
      </div>

      <button
        type="button"
        className="app-rail-plugins"
        aria-current={!home && nav.surface === "pi" ? "page" : undefined}
        onClick={() => openPiPlugins()}
      >
        <span><Puzzle size={17} /></span>
        Pi 插件
        <small>{BUILTIN_PLUGINS.length + pluginEntries(settings.piExtensions).length}</small>
      </button>

      <div className="app-rail-scroll">
        <section className="app-rail-section">
          <header className="app-rail-section-head">
            <button type="button" className="resource-section-toggle" onClick={() => toggle("agents")}><ChevronDown size={12} className={folded.agents ? "folded" : ""} />智能体</button>
            <button
              type="button"
              className="app-rail-add"
              title="新建智能体"
              onClick={() => requestCreateAgent()}
            >
              <Plus size={14} />
            </button>
          </header>
          {(!folded.agents || searching) && agents.filter((agent) => {
            const topics = nav.chat.topics.filter((topic) => topic.agentId === agent.id);
            return railMatches(query, agent.name, ...topics.map((topic) => topic.name));
          }).map((agent) => {
            const topics = nav.chat.topics
              .filter((topic) => topic.agentId === agent.id)
              .filter((topic) => railMatches(query, topic.name, agent.name))
              .sort((a, b) => b.orderKey - a.orderKey);
            const active = !home && nav.surface === "chat" && topics.some((topic) => topic.id === nav.chat.activeTopicId);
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
                      if (home && !topics.length) createAgentTopic(agent.id);
                      else selectChatAgent(agent.id);
                    }}
                  >
                    <AgentAvatar avatar={agent.avatar} seed={agent.id} tile className="app-rail-avatar" />
                    <span className="app-rail-row-text">
                      <strong title={agentRailPreview(topics)}>{agent.name}</strong>
                    </span>
                  </button>
                  )}
                  <button type="button" className="app-rail-caret-btn app-rail-agent-more"
                    aria-haspopup="menu" title="智能体操作" aria-label={agent.name + " 智能体操作"}
                    onClick={event => {
                      event.stopPropagation();
                      const { right, bottom } = event.currentTarget.getBoundingClientRect();
                      setAgentMenu(prev => prev?.id === agent.id ? null : { id: agent.id, x: right, y: bottom });
                    }}>
                    <Ellipsis size={16} />
                  </button>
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
                      const pin = settings.workspaceResources?.pins?.[topic.id];
                      return (
                        <button
                          key={topic.id}
                          type="button"
                          className={`app-rail-child${!home && nav.surface === "chat" && nav.chat.activeTopicId === topic.id ? " active" : ""}`}
                          onClick={() => topic.terminalTabId ? void openBoundHostSession(topic.terminalTabId, "left", topic.id) : selectChatTopic(topic.id)}
                        >
                          <ChatBindingIcon topic={topic} pin={pin} size={14} />
                          <span>{topic.name || "新对话"}</span>
                          {(awaiting || loading) && <i className={`app-rail-dot${awaiting ? " awaiting" : ""}`} />}
                          <span
                            className="app-rail-child-action"
                            role="button"
                            title="删除对话"
                            aria-label="删除对话"
                            onClick={(event) => {
                              event.stopPropagation();
                              window.dispatchEvent(new CustomEvent("chat:delete-topic", { detail: topic.id }));
                            }}
                          >
                            <Trash2 size={12} />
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
            <button type="button" className="resource-section-toggle" onClick={() => toggle("projects")}><ChevronDown size={12} className={folded.projects ? "folded" : ""} />项目</button>
            <button type="button" className="app-rail-add" title="新建项目" onClick={() => show("project")}><Plus size={14} /></button>
          </header>
          {(!folded.projects || searching) && <ResourceRail section="project" query={query} home={home} />}
        </section>
        <section className="app-rail-section">
          <header className="app-rail-section-head">
            <button type="button" className="resource-section-toggle" onClick={() => toggle("hosts")}><ChevronDown size={12} className={folded.hosts ? "folded" : ""} />主机</button>
            <span className="app-rail-section-actions">
              <button
                type="button"
                className="app-rail-add"
                title="新增主机"
                aria-label="新增主机"
                onClick={() => show("host")}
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
          {(!folded.hosts || searching) && <ResourceRail section="host" query={query} home={home} compareHosts={compareHosts} />}
          {(!folded.hosts || searching) && hosts.map(group => ({
            ...group,
            items: group.items.filter(item => group.kind === "quick" || (group.kind === "host" && !group.hostId) ||
              (!item.boundTabId && !item.tabId) || (item.kind === "host-chat" && !item.boundTabId)),
          })).filter(group => group.items.length && railMatches(query, group.label, group.meta, ...group.items.map((item) => item.title))).map((group) => {
            const active = !home && nav.surface === "terminal" && group.items.some((item) => item.tabId && item.tabId === nav.terminal.activeTabId);
            const open = searching || (folded[group.key] === undefined ? active || group.items.length > 0 : !folded[group.key]);
            return (
              <HostGroup
                key={group.key}
                group={group}
                open={open}
                query={query}
                activeTopicId={home ? null : nav.chat.activeTopicId}
                activeTabId={home ? null : nav.terminal.activeTabId}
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
        <button
          type="button"
          className="app-rail-theme"
          title={settings.uiTheme === "dark" ? "切换至浅色模式" : "切换至深色模式"}
          aria-label="深色模式"
          aria-pressed={settings.uiTheme === "dark"}
          onClick={() => setSettings(prev => ({ ...prev, uiTheme: prev.uiTheme === "dark" ? "light" : "dark" }))}
        >
          {settings.uiTheme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
        </button>
      </div>
      {connectPicker && !nav.settingsOpen && createPortal(
        <TerminalHostPicker
          mode="connect"
          style={connectPicker}
          sshHosts={settings.sshHosts}
          onPickLocal={id => connectTarget({ kind: "local" }, id)}
          onPickHost={(hostId, id) => connectTarget({ kind: "host", hostId }, id)}
          onQuickConnect={(host, id) => connectTarget({ kind: "quick", host }, id)}
          onNewConversation={() => undefined}
          onNewLocalConversation={() => undefined}
          onClose={() => setConnectPicker(null)}
        />,
        document.body,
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
            createAgentTopic(agentId);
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
          {group.kind === "local" ? <Monitor size={18} /> : <Server size={18} />}
          <span className="app-rail-row-text">
            <strong>{group.label}</strong>
          </span>
        </button>
        {group.key !== "unassigned" && canOpenTerminal(group.key) && <span className="app-rail-host-actions">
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
  if (item.boundTabId) {
    const connected = !!session;
    const state = connected ? "已连接" : item.offline || item.connectionFailed ? "离线" : "连接中";
    const date = item.updatedAt ? new Date(item.updatedAt).toLocaleString("zh-CN", {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
    }) : "";
    return <div className="app-rail-history">
      <div className={`app-rail-child${active ? " active" : ""}`}>
        <button type="button" className="app-rail-history-open" title={[item.title, state, date].filter(Boolean).join(" · ")}
          onClick={() => void openBoundHostSession(item.boundTabId!, "left", item.topicId).catch(e => warning(e.message))}>
          <SquareTerminal size={14} />
          <span>{item.title}</span>
          {connected ? <i className="app-rail-dot" aria-label={state} /> : <small>{state}</small>}
        </button>
        <span
          className="app-rail-history-delete"
          role="button"
          tabIndex={-1}
          title="删除对话"
          aria-label="删除对话"
          onClick={(event) => {
            event.stopPropagation();
            window.dispatchEvent(new CustomEvent("terminal:delete-item", { detail: { ...item, kind: "host-chat" } }));
          }}
        >
          <Trash2 size={13} />
        </span>
      </div>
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
      {(session || status?.streaming || status?.awaiting) && <i className={`app-rail-dot${status?.awaiting ? " awaiting" : ""}`} />}
      <span
        className="app-rail-child-action"
        role="button"
        title={item.kind === "host-chat" ? "删除对话" : "关闭会话"}
        aria-label={item.kind === "host-chat" ? "删除对话" : "关闭会话"}
        onClick={(event) => {
          event.stopPropagation();
          window.dispatchEvent(new CustomEvent("terminal:delete-item", { detail: item }));
        }}
      >
        <Trash2 size={12} />
      </span>
    </button>
  );
}
