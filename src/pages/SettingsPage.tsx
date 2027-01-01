import AgentAvatar from "../components/AgentAvatar";
import { DEFAULT_AGENT_AVATAR } from "../shared/agentAvatar";
import { version } from "../../package.json";
import { Button, Switch, warning } from "@cherrystudio/ui";
import { ArrowLeft, CircleCheck, Search, Book, Cat, Cloud, Globe, Info, KeyRound, Keyboard, Pencil, Settings, SlidersHorizontal, SquareTerminal, X } from "lucide-react";
import { useState, useEffect } from "react";
import type { UpdateStatus } from "../shared/updateStatus";
import { useSidebarWidth } from "../hooks/useSidebarWidth";
import { SETTINGS_SIDEBAR_WIDTH, SETTINGS_SIDEBAR_WIDTH_KEY } from "../shared/sidebarWidth";
import DefaultModelsSettingsSection from "../components/settings/DefaultModelsSettingsSection";
import ProviderSettingsSection from "../components/settings/ProviderSettingsSection";
import SelectionSettingsSection from "../components/settings/SelectionSettingsSection";
import Live2DSettingsSection from "../components/settings/Live2DSettingsSection";
import WebSearchSettingsSection from "../components/settings/WebSearchSettingsSection";
import ShortcutSettingsSection from "../components/settings/ShortcutSettingsSection";
import ToolsSettingsSection from "../components/settings/tools/ToolsSettingsSection";
import KnowledgePage from "./KnowledgePage";
import TerminalSettingsTab from "../components/terminal/TerminalSettingsTab";
import { connectHostWorkspace } from "../shared/hostWorkspace";
import type { SshHost } from "../shared/terminalSettings";
import type { AppSettings } from "../shared/settings";
import {
  setSettings,
  canRetrySettingsSave,
  retrySettingsSave,
  useSettings,
  useSettingsPersistError,
} from "../shared/settingsStore";
import "./SettingsPage.css";

const api = window.electronAPI;

function WindowsUpdateSettings() {
  const [status, setStatus] = useState<UpdateStatus>();
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    void api.invoke("update:get_status").then(value => setStatus(value as UpdateStatus)).catch(() => {});
    return api.onUpdateStatus?.(setStatus);
  }, []);

  const busy = status?.phase === "downloading" || status?.phase === "installing";
  const check = async () => {
    setChecking(true);
    try {
      setStatus(await api.invoke("update:check") as UpdateStatus);
      setChecked(true);
    } catch {
      warning("检查更新失败，请稍后重试");
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="settings-page-desc">
      {status?.manual ? "Windows 预览版需手动更新。" : status && (
        <>
          <Button size="sm" variant="outline" disabled={checking || busy}
            onClick={() => status.available ? void api.invoke("update:install") : void check()}>
            {checking ? "正在检查…" : status.phase === "downloading" ? `正在下载 ${status.progress ?? 0}%`
              : status.phase === "installing" ? "正在安装…" : status.available ? `升级到 ${status.version}` : "检查更新"}
          </Button>
          <span role="status"> {status.error || (checked && !status.available ? "已是最新版本" : "")}</span>
        </>
      )}
      <p>截图文字识别使用 Windows 已安装的 OCR 语言包。</p>
    </div>
  );
}

type SettingsTab =
  | "model"
  | "default-models"
  | "tools"
  | "websearch"
  | "terminal"
  | "ssh"
  | "credentials"
  | "knowledge"
  | "selection"
  | "character"
  | "shortcut"
  | "about";

interface MenuItem {
  id: SettingsTab;
  label: string;
  icon: React.ReactNode;
}

const MENU_GROUPS: Array<{ label: string; items: MenuItem[] }> = [
  {
    label: "模型与工具",
    items: [
      { id: "model", label: "AI 模型", icon: <Cloud size={16} /> },
      { id: "default-models", label: "默认模型", icon: <SlidersHorizontal size={16} /> },
      { id: "tools", label: "工具", icon: <Settings size={16} /> },
      { id: "websearch", label: "网络搜索", icon: <Globe size={16} /> },
    ],
  },
  {
    label: "主机与知识库",
    items: [
      { id: "terminal", label: "终端外观", icon: <SquareTerminal size={16} /> },
      { id: "ssh", label: "远程主机", icon: <Globe size={16} /> },
      { id: "credentials", label: "凭据", icon: <KeyRound size={16} /> },
      { id: "knowledge", label: "知识库", icon: <Book size={16} /> },
    ],
  },
  {
    label: "应用",
    items: [
      { id: "selection", label: "划词助手", icon: <Pencil size={16} /> },
      { id: "character", label: "Live2D 配置", icon: <Cat size={16} /> },
      { id: "shortcut", label: "快捷键", icon: <Keyboard size={16} /> },
      { id: "about", label: "关于", icon: <Info size={16} /> },
    ],
  },
];

function isAvailableTab(tab: string): tab is SettingsTab {
  return Object.hasOwn(TAB_META, tab);
}

const WIDE_TABS = new Set<SettingsTab>([
  "model",
  "tools",
  "ssh",
  "credentials",
  "knowledge",
]);

const TAB_META: Record<SettingsTab, { title: string; desc: string }> = {
  model: { title: "AI 模型", desc: "配置模型服务商、API 密钥与可用模型" },
  "default-models": { title: "默认模型", desc: "为不同用途选择默认模型" },
  tools: { title: "工具", desc: "管理 MCP 服务器与技能库" },
  websearch: { title: "网络搜索", desc: "让智能体在回答时检索网络资料" },
  terminal: { title: "终端外观", desc: "字号、字体、回滚和光标" },
  ssh: { title: "远程主机", desc: "SSH 主机、同步配置和连接" },
  credentials: { title: "凭据", desc: "SSH 密码与私钥" },
  knowledge: { title: "知识库", desc: "挂载笔记目录、搜索原文和重建索引" },
  selection: { title: "划词助手", desc: "选中文本后弹出的快捷操作工具栏" },
  character: { title: "Live2D 配置", desc: "桌宠模型、窗口尺寸与表现" },
  shortcut: { title: "快捷键", desc: "全局唤起应用的按键" },
  about: { title: "关于", desc: "版本与开发进度" },
};

interface Props {
  onClose?: () => void;
  onBack?: () => void;
  standalone?: boolean;
  embedded?: boolean;
}

function SettingsSidebar({
  active,
  onSelect,
  onBack,
  width,
  onResizeStart,
  resetWidth,
}: {
  active: SettingsTab;
  onSelect: (tab: SettingsTab) => void;
  onBack?: () => void;
  width: number;
  onResizeStart: (event: React.PointerEvent<HTMLElement>) => void;
  resetWidth: () => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = (item: MenuItem) => isAvailableTab(item.id) && (!needle || item.label.toLowerCase().includes(needle));
  const renderItem = (item: MenuItem) => (
    <Button variant="ghost" key={item.id} className={`settings-menu-item${active === item.id ? " active" : ""}`} aria-current={active === item.id ? "page" : undefined} onClick={() => onSelect(item.id)}>
      <span className="settings-menu-icon">{item.icon}</span>
      <span className="settings-menu-label">{item.label}</span>
    </Button>
  );

  return (
    <aside className="settings-sidebar" style={{ width }}>
      <div
        className="settings-sidebar-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整设置菜单宽度"
        aria-valuemin={SETTINGS_SIDEBAR_WIDTH.min}
        aria-valuemax={SETTINGS_SIDEBAR_WIDTH.max}
        aria-valuenow={width}
        onPointerDown={onResizeStart}
        onDoubleClick={resetWidth}
      />
      {onBack && (
        <Button variant="ghost" className="settings-back" onClick={onBack}><ArrowLeft size={16} />返回应用</Button>
      )}
      <label className="settings-search">
        <Search size={15} aria-hidden />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索设置"
          aria-label="搜索设置"
        />
      </label>
      <nav className="settings-menu">
        {MENU_GROUPS.map((group) => {
          const items = group.items.filter(matches);
          if (items.length === 0) return null;
          return (
            <div key={group.label} className="settings-menu-group">
              <span className="settings-menu-group-label">{group.label}</span>
              {items.map(renderItem)}
            </div>
          );
        })}
      </nav>
    </aside>
  );
}

import { consumeMcpSettingsRequest } from "../shared/mcpSettingsNavigation";
import { consumeSettingsOpenFlags, readSettingsOpen } from "../shared/workspaceNav";

export default function SettingsPage({
  onClose,
  onBack,
  standalone = false,
  embedded = false,
}: Props) {
  const settings = useSettings();
  const persistError = useSettingsPersistError();
  const [retrying, setRetrying] = useState(false);
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    if (consumeMcpSettingsRequest()) return "tools";
    const pending = readSettingsOpen();
    if (pending?.hostId) return "ssh";
    if (pending?.tab && isAvailableTab(pending.tab)) return pending.tab;
    return "model";
  });
  const { width: sidebarWidth, onResizeStart, resetWidth } = useSidebarWidth(SETTINGS_SIDEBAR_WIDTH_KEY, SETTINGS_SIDEBAR_WIDTH);
  const [hostEditRequest, setHostEditRequest] = useState(() => {
    const hostId = readSettingsOpen()?.hostId;
    return { hostId: hostId || "", nonce: hostId ? 1 : 0 };  });
  const [hostAddRequest, setHostAddRequest] = useState(() => ({
    nonce: readSettingsOpen()?.addHost ? 1 : 0,
  }));

  useEffect(() => {
    const reveal = () => { consumeMcpSettingsRequest(); setActiveTab("tools"); };
    window.addEventListener("settings:open-mcp", reveal);
    return () => window.removeEventListener("settings:open-mcp", reveal);
  }, []);

  useEffect(() => {
    const onSelect = (event: Event) => {
      const tab = (event as CustomEvent<string>).detail;
      if (tab && isAvailableTab(tab)) setActiveTab(tab);
    };
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: string; agentId?: string; hostId?: string; addHost?: boolean }>).detail || {};
      if (detail.tab && isAvailableTab(detail.tab)) setActiveTab(detail.tab);
      if (detail.hostId) {
        setActiveTab("ssh");
        setHostEditRequest((prev) => ({ hostId: detail.hostId!, nonce: prev.nonce + 1 }));
      }
      if (detail.addHost) {
        setActiveTab("ssh");
        setHostAddRequest((prev) => ({ nonce: prev.nonce + 1 }));
      }
      if (detail.hostId || detail.addHost) consumeSettingsOpenFlags();
    };
    window.addEventListener("settings:select-tab", onSelect);
    window.addEventListener("settings:open", onOpen);
    const pending = readSettingsOpen();
    if (pending) onOpen(new CustomEvent("settings:open", { detail: pending }));
    return () => {
      window.removeEventListener("settings:select-tab", onSelect);
      window.removeEventListener("settings:open", onOpen);
    };
  }, []);

  useEffect(() => {
    (async () => {
      const [selectionShortcut, chatShortcut] = await Promise.all([
        api.getShortcut(),
        api.getChatShortcut(),
      ]);
      setSettings((prev) => ({
        ...prev,
        selectionShortcut: selectionShortcut || prev.selectionShortcut,
        chatShortcut: chatShortcut || prev.chatShortcut,
      }));
    })();
  }, []);

  const commitSettings = (
    next: AppSettings | ((prev: AppSettings) => AppSettings),
  ) => {
    setSettings(next);
  };

  const update = (patch: Partial<AppSettings>) =>
    commitSettings((prev) => ({ ...prev, ...patch }));

  const renderTerminalSettings = (section: "appearance" | "ssh" | "credentials") => (
    <TerminalSettingsTab
      isActive
      lockedSection={section}
      settings={settings}
      onChange={update}
      onConnectSsh={(hostId) => {
        onBack?.();
        void connectHostWorkspace({ kind: "host", hostId }).catch((error) => {
          warning(error instanceof Error ? error.message : "连接失败");
        });
      }}
      onQuickConnect={(host: SshHost) => {
        onBack?.();
        void connectHostWorkspace({ kind: "quick", host }).catch((error) => {
          warning(error instanceof Error ? error.message : "连接失败");
        });
      }}
      hostEditRequest={section === "ssh" ? hostEditRequest : undefined}
      hostAddRequest={section === "ssh" ? hostAddRequest : undefined}
      onHostEditHandled={() => setHostEditRequest((prev) => ({ hostId: "", nonce: prev.nonce }))}
      onHostAddHandled={() => setHostAddRequest({ nonce: 0 })}
    />
  );

  const renderContent = () => {
    switch (activeTab) {
      case "terminal":
        return renderTerminalSettings("appearance");
      case "ssh":
        return renderTerminalSettings("ssh");
      case "credentials":
        return renderTerminalSettings("credentials");
      case "knowledge":
        return <KnowledgePage isActive />;
      case "model":
        return (
          <ProviderSettingsSection
            settings={settings}
            onChange={commitSettings}
          />
        );
      case "default-models":
        return <DefaultModelsSettingsSection settings={settings} onChange={update} />;
      case "tools":
        return <ToolsSettingsSection settings={settings} />;
      case "websearch":
        return (
          <WebSearchSettingsSection settings={settings} onChange={update} />
        );
      case "selection":
        return (
          <SelectionSettingsSection settings={settings} onChange={update} />
        );
      case "character":
        return <Live2DSettingsSection settings={settings} onChange={update} />;
      case "shortcut":
        return <ShortcutSettingsSection settings={settings} onChange={update} />;
      case "about":
        return (
          <section className="settings-section about-section">
            <div className="about-version-row">
              <AgentAvatar className="about-fairy" avatar={DEFAULT_AGENT_AVATAR} />
              <span className="about-version-name">DesktopFairy</span>
              <span className="about-version-tag">v{version}</span>
            </div>
            {api.isWindows && <WindowsUpdateSettings />}
            <h3>开发进度</h3>
            <ul className="about-roadmap">
              {["UI 与基础功能", "Live2D 支持", "网络搜索", "划词助手", "快捷键", "智能体", "AI 模型", "知识库"].map(name =>
                <li key={name}><CircleCheck size={32}/>{name}<span>已支持</span></li>
              )}
            </ul>
          </section>
        );
      default:
        return null;
    }
  };

  const layout = (
    <div className="settings-layout">
      <SettingsSidebar
        active={activeTab}
        onSelect={setActiveTab}
        onBack={onBack}
        width={sidebarWidth}
        onResizeStart={onResizeStart}
        resetWidth={resetWidth}
      />
      <main className="settings-content">
        <div className="settings-content-body">
          <div className={`settings-content-inner${WIDE_TABS.has(activeTab) ? " is-wide" : ""}`}>
            <header className="settings-page-header">
              <div className="settings-page-title-row">
                <h1 className="settings-page-title">{TAB_META[activeTab].title}</h1>
                {activeTab === "selection" && (
                  <Switch
                    checked={settings.selectionEnabled}
                    onCheckedChange={(checked) => update({ selectionEnabled: checked })}
                    aria-label="启用划词助手"
                  />
                )}
              </div>
              <p className="settings-page-desc">{TAB_META[activeTab].desc}</p>
            </header>
            {persistError && (
              <div className="settings-persist-error" role="alert">
                设置未保存到磁盘：{persistError}（重启后可能丢失）
                {api.isWindows && canRetrySettingsSave() && (
                  <Button type="button" variant="link" size="sm" disabled={retrying} onClick={() => {
                    setRetrying(true);
                    void retrySettingsSave().finally(() => setRetrying(false));
                  }}>{retrying ? "正在保存…" : "重试保存"}</Button>
                )}
              </div>
            )}
            {renderContent()}
          </div>
        </div>
      </main>
    </div>
  );

  if (embedded) {
    return (
      <div className="settings-embedded">
        <div className="settings-embedded-drag">
          <div className="settings-embedded-drag-menu" style={{ width: sidebarWidth }} />
        </div>
        {layout}
      </div>
    );
  }

  if (standalone) {
    return <div className="settings-standalone">{layout}</div>;
  }

  return (
    <div className="window-frame settings-frame">
      <div className="title-bar" data-tauri-drag-region>
        <span className="app-name" data-tauri-drag-region>
          设置
        </span>
        <Button variant="ghost" size="sm" className="icon-btn close-btn" onClick={onClose ?? (() => window.close())} title="关闭"><X size={14} /></Button>
      </div>
      {layout}
    </div>
  );
}
