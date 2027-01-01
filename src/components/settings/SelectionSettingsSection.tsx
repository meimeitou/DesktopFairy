import { NamedIcon } from "../NamedIcon";
import { Button, Input, Switch } from "@cherrystudio/ui";
import { RotateCcw } from "lucide-react";
import SettingRow from "./SettingRow";

import { useEffect, useState } from "react";
import { FieldHead } from "../HintTip";
import {
  DEFAULT_SELECTION_ACTIONS,
  type SelectionActionItem,
} from "../../shared/selectionActions";
import {
  normalizeSelectionMaxLength,
  type AppSettings,
  type SelectionTriggerMode,
} from "../../shared/settings";

const api = window.electronAPI;

interface AccessibilityStatus {
  supported: boolean;
  trusted: boolean;
  hookAvailable: boolean;
  hookLoadError?: string | null;
  hookStarted?: boolean;
  selectionTriggerMode?: string;
  tipVisible?: boolean;
  tipLoaded?: boolean;
  lastSkipReason?: string | null;
  lastProgramName?: string | null;
  lastSelectionFiredAt?: number | null;
  lastMouseEventAt?: number | null;
  lastTipError?: string | null;
  nativeMacTrusted?: boolean | null;
  execPath?: string;
  packaged?: boolean;
  grantTargetHint?: string;
  userDataPath?: string;
  settingsPath?: string;
}

interface Props {
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
}

export default function SelectionSettingsSection({
  settings,
  onChange,
}: Props) {
  const [accessibility, setAccessibility] =
    useState<AccessibilityStatus | null>(null);

  const refreshAccessibility = () =>
    api
      .invoke("selection:check_accessibility")
      .then((status) => setAccessibility(status as AccessibilityStatus))
      .catch(() => setAccessibility(null));

  useEffect(() => {
    refreshAccessibility();
  }, [settings.selectionTriggerMode, settings.selectionEnabled]);

  useEffect(() => {
    if (!settings.selectionEnabled || accessibility?.trusted !== false)
      return undefined;
    const timer = window.setInterval(() => {
      api
        .invoke("selection:retry_hook")
        .then(() => refreshAccessibility())
        .catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, [settings.selectionEnabled, accessibility?.trusted]);

  const updateAction = (id: string, patch: Partial<SelectionActionItem>) => {
    const next = settings.selectionActions.map((a) =>
      a.id === id ? { ...a, ...patch } : a,
    );
    onChange({ selectionActions: next });
  };

  const resetActions = () => {
    onChange({
      selectionActions: DEFAULT_SELECTION_ACTIONS.map((a) => ({ ...a })),
    });
  };

  const isAutoMode = settings.selectionTriggerMode === "auto";
  const needsAccessibility =
    settings.selectionEnabled &&
    accessibility?.supported &&
    !accessibility?.trusted;
  const hookMissing =
    settings.selectionEnabled &&
    accessibility?.supported &&
    accessibility?.hookAvailable === false;
  const hookLoadFailed =
    settings.selectionEnabled &&
    accessibility?.supported &&
    accessibility?.hookAvailable === false &&
    accessibility?.hookLoadError;

  const setTriggerMode = (mode: SelectionTriggerMode) => {
    onChange({ selectionTriggerMode: mode });
  };

  return (
    <section>
      <div className="settings-rows">
        <SettingRow label="触发方式">
          <div role="group" className="iris-segments" aria-label="触发方式">
            {([["shortcut", "快捷键"], ["auto", "选中后自动弹出"]] as const).map(([mode, title]) => (
              <button key={mode} type="button" disabled={!settings.selectionEnabled}
                title={mode === "auto" ? "选中后直接弹出，对话窗口内不触发" : "选中后按快捷键弹出"}
                aria-pressed={isAutoMode === (mode === "auto")} onClick={() => setTriggerMode(mode)}>
                {title}
              </button>
            ))}
          </div>
        </SettingRow>
        {needsAccessibility && (
          <div className="selection-accessibility-hint">
            <p>
              需要辅助功能权限才能读取选中文本。若已开启仍无效，删掉列表里的
              DesktopFairy / Electron 后重新勾选应用，再完全退出后打开。
            </p>
            <Button variant="outline" size="sm" onClick={() => {
                api.invoke("selection:prompt_accessibility").then(() => {
                  setTimeout(refreshAccessibility, 500);
                });
              }}>
              打开辅助功能设置
            </Button>
          </div>
        )}
        {hookMissing && (
          <div className="selection-accessibility-hint">
            <p>
              划词模块未加载
              {hookLoadFailed ? `（${accessibility?.hookLoadError}）` : ""}
              ，请重新安装应用。
            </p>
          </div>
        )}
        {api.isWindows && settings.selectionEnabled && (
          <div className="selection-accessibility-hint">
            <p>通过 Windows 辅助功能读取选区，不会模拟复制。部分应用或以管理员身份运行的窗口可能无法读取。</p>
            {accessibility?.hookAvailable && accessibility.hookStarted === false && (
              <Button variant="outline" size="sm" onClick={() => {
                void api.invoke("selection:retry_hook").then(refreshAccessibility).catch(refreshAccessibility);
              }}>重新启动划词服务</Button>
            )}
          </div>
        )}
        {!api.isWindows && isAutoMode &&
          accessibility?.trusted &&
          accessibility?.hookStarted &&
          accessibility?.lastSelectionFiredAt == null && (
            <div className="selection-accessibility-hint">
              <p>
                {accessibility.lastMouseEventAt == null
                  ? "没收到鼠标事件，多半是辅助功能授权失效。关掉再打开 DesktopFairy 的权限，然后完全退出应用再打开。"
                  : "已收到鼠标，但没识别到划词。试着在文本里拖选，或双击选词。"}
              </p>
              <Button variant="outline" size="sm" onClick={() => {
                  api.invoke("selection:prompt_accessibility").then(() => {
                    setTimeout(refreshAccessibility, 500);
                  });
                }}>
                打开辅助功能设置
              </Button>
            </div>
          )}
        <SettingRow label="选中后自动发送" hint="点击工具栏动作后直接发送到对话。">
          <Switch
            checked={settings.selectionAutoSend}
            onCheckedChange={(checked) => onChange({ selectionAutoSend: checked })}
            disabled={!settings.selectionEnabled}
            aria-label="选中后自动发送"
          />
        </SettingRow>
        <SettingRow label="最大选词长度" htmlFor="selection-max-length" hint="超过这个字数不弹出工具栏。">
          <Input id="selection-max-length" type="number" min={50} max={5000} value={normalizeSelectionMaxLength(settings.selectionMaxLength)} onChange={(e) => {
            const raw = e.target.value;
            if (raw === "") return;
            onChange({
              selectionMaxLength: normalizeSelectionMaxLength(raw),
            });
          }} onBlur={(e) => {
            onChange({
              selectionMaxLength: normalizeSelectionMaxLength(e.target.value),
            });
          }} placeholder="500" disabled={!settings.selectionEnabled} />
        </SettingRow>
        <SettingRow label="搜索引擎" htmlFor="selection-search-engine" hint="名称和网址用 | 分隔，搜索词用 {{queryString}} 代替。">
          <Input id="selection-search-engine" type="text" value={settings.searchEngine} onChange={(e) => onChange({ searchEngine: e.target.value })} placeholder="Google|https://www.google.com/search?q={{queryString}}" disabled={!settings.selectionEnabled} />
        </SettingRow>
      </div>
      <div className="selection-actions">
        <div className="settings-list-title">
          <FieldHead hint="工具栏上显示的动作。可改名称对应的提示词，或单独覆盖搜索引擎。">
            工具栏动作
          </FieldHead>
          <Button variant="ghost" size="sm" onClick={resetActions}>
            <RotateCcw size={14} />恢复默认
          </Button>
        </div>
        <ul className="settings-rows">
          {settings.selectionActions.map((action) => (
            <li key={action.id} className="setting-row selection-action-row">
              <span className="selection-action-name">
                <NamedIcon name={action.icon as never} size={15} />{action.name}
              </span>
              {action.id === "search" ? (
                <Input aria-label={action.name + "搜索引擎"} value={action.searchEngine || settings.searchEngine} onChange={(e) =>
                    updateAction(action.id, { searchEngine: e.target.value })
                  } placeholder="搜索引擎 URL" disabled={!settings.selectionEnabled || !action.enabled} />
              ) : action.prompt !== undefined ? (
                <Input aria-label={action.name + "提示词"} value={action.prompt} onChange={(e) =>
                    updateAction(action.id, { prompt: e.target.value })
                  } placeholder="Prompt（{{text}}）" disabled={!settings.selectionEnabled || !action.enabled} />
              ) : null}
              <Switch
                aria-label={action.name}
                checked={action.enabled}
                disabled={!settings.selectionEnabled}
                onCheckedChange={(enabled) => updateAction(action.id, { enabled })}
              />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
