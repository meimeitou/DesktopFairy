import { version } from "../../package.json";
import { Button, Switch } from "@cherrystudio/ui";
import { Cat, Cloud, Globe, Info, Keyboard, Pencil, Puzzle, Settings, SlidersHorizontal, X } from "lucide-react";
import { useState, useEffect } from "react";
import DefaultModelsSettingsSection from "../components/settings/DefaultModelsSettingsSection";
import ProviderSettingsSection from "../components/settings/ProviderSettingsSection";
import SelectionSettingsSection from "../components/settings/SelectionSettingsSection";
import Live2DSettingsSection from "../components/settings/Live2DSettingsSection";
import WebSearchSettingsSection from "../components/settings/WebSearchSettingsSection";
import ShortcutSettingsSection from "../components/settings/ShortcutSettingsSection";
import PiExtensionsPanel from "../components/settings/tools/PiExtensionsPanel";
import ToolsSettingsSection from "../components/settings/tools/ToolsSettingsSection";
import type { AppSettings } from "../shared/settings";
import {
  setSettings,
  useSettings,
  useSettingsPersistError,
} from "../shared/settingsStore";
import "./SettingsPage.css";

const api = window.electronAPI;

type SettingsTab =
  | "model"
  | "default-models"
  | "tools"
  | "pi-extensions"
  | "websearch"
  | "selection"
  | "character"
  | "shortcut"
  | "about";

interface MenuItem {
  id: SettingsTab;
  label: string;
  icon: React.ReactNode;
}

const MENU_PRIMARY: MenuItem[] = [
  { id: "model", label: "AI 模型", icon: <Cloud size={16} /> },
  { id: "default-models", label: "默认模型", icon: <SlidersHorizontal size={16} /> },
  { id: "tools", label: "工具", icon: <Settings size={16} /> },
  { id: "pi-extensions", label: "Pi 扩展", icon: <Puzzle size={16} /> },
  { id: "websearch", label: "网络搜索", icon: <Globe size={16} /> },
  { id: "selection", label: "划词助手", icon: <Pencil size={16} /> },
];

const MENU_SECONDARY: MenuItem[] = [
  { id: "character", label: "Live2D 配置", icon: <Cat size={16} /> },
  { id: "shortcut", label: "快捷键", icon: <Keyboard size={16} /> },
  { id: "about", label: "关于", icon: <Info size={16} /> },
];

const TAB_META: Record<SettingsTab, { title: string; desc: string }> = {
  model: { title: "AI 模型", desc: "配置模型服务商、API 密钥与可用模型" },
  "default-models": { title: "默认模型", desc: "为不同用途选择默认模型" },
  tools: { title: "工具", desc: "管理 MCP 服务器与技能库" },
  "pi-extensions": { title: "Pi 扩展", desc: "安装和管理 Pi Coding Agent 扩展" },
  websearch: { title: "网络搜索", desc: "让智能体在回答时检索网络资料" },
  selection: { title: "划词助手", desc: "选中文本后弹出的快捷操作工具栏" },
  character: { title: "Live2D 配置", desc: "桌宠模型、窗口尺寸与表现" },
  shortcut: { title: "快捷键", desc: "全局唤起应用的按键" },
  about: { title: "关于", desc: "版本与开发进度" },
};

interface Props {
  onClose?: () => void;
  standalone?: boolean;
  embedded?: boolean;
}

function SettingsSidebar({
  active,
  onSelect,
}: {
  active: SettingsTab;
  onSelect: (tab: SettingsTab) => void;
}) {
  const renderItem = (item: MenuItem) => (
    <Button variant="ghost" key={item.id} className={`settings-menu-item${active === item.id ? " active" : ""}`} aria-current={active === item.id ? "page" : undefined} onClick={() => onSelect(item.id)}>
      <span className="settings-menu-icon">{item.icon}</span>
      <span className="settings-menu-label">{item.label}</span>
    </Button>
  );

  return (
    <aside className="settings-sidebar">
      <nav className="settings-menu">
        <span className="settings-menu-group-label">功能</span>
        {MENU_PRIMARY.map(renderItem)}
        <span className="settings-menu-group-label">系统</span>
        {MENU_SECONDARY.map(renderItem)}
      </nav>
    </aside>
  );
}

import { consumeMcpSettingsRequest } from "../shared/mcpSettingsNavigation";

export default function SettingsPage({
  onClose,
  standalone = false,
  embedded = false,
}: Props) {
  const settings = useSettings();
  const persistError = useSettingsPersistError();
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => consumeMcpSettingsRequest() ? "tools" : "model");

  useEffect(() => {
    const reveal = () => { consumeMcpSettingsRequest(); setActiveTab("tools"); };
    window.addEventListener("settings:open-mcp", reveal);
    return () => window.removeEventListener("settings:open-mcp", reveal);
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

  const renderContent = () => {
    switch (activeTab) {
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
      case "pi-extensions":
        return <PiExtensionsPanel settings={settings} />;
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
              <span className="about-version-name">DesktopFairy</span>
              <span className="about-version-tag">v{version}</span>
            </div>
            <ul className="about-roadmap">
              <li className="done">UI 与基础功能</li>
              <li className="done">Live2D 支持</li>
              <li className="done">网络搜索</li>
              <li className="done">划词助手</li>
              <li className="done">快捷键</li>
              <li className="done">智能体</li>
              <li className="done">AI 模型</li>
              <li className="done">知识库</li>
            </ul>
          </section>
        );
      default:
        return null;
    }
  };

  const layout = (
    <div className="settings-layout">
      <SettingsSidebar active={activeTab} onSelect={setActiveTab} />
      <main className="settings-content">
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
          </div>
        )}
        <div className="settings-content-body">
          <div className="settings-content-inner">{renderContent()}</div>
        </div>
      </main>
    </div>
  );

  if (embedded) {
    return <div className="settings-embedded">{layout}</div>;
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
