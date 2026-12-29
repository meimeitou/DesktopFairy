import { Keyboard, TextSelect } from "lucide-react";
import SettingRow from "./SettingRow";
import { Input, error } from "@cherrystudio/ui";

import { type AppSettings } from "../../shared/settings";

const api = window.electronAPI;

interface Props {
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
}

export default function ShortcutSettingsSection({ settings, onChange }: Props) {
  const isAutoMode = settings.selectionTriggerMode === "auto";

  return (
    <section>
      <div className="settings-rows">
        <SettingRow icon={Keyboard} label="显示 / 隐藏伴侣" htmlFor="chat-shortcut">
          <Input
            type="text"
            id="chat-shortcut"
            value={settings.chatShortcut}
            onChange={(e) => onChange({ chatShortcut: e.target.value })}
            onBlur={async () => {
              const ok = await api.setChatShortcut(settings.chatShortcut);
              if (!ok) error("快捷键注册失败，可能已被占用");
            }}
            placeholder="Command+R"
          />
        </SettingRow>
        <SettingRow icon={TextSelect} label="划词触发" htmlFor="selection-shortcut"
          hint={isAutoMode ? "自动模式下不生效。" : "仅在快捷键模式下生效。"}>
          <Input
            type="text"
            id="selection-shortcut"
            value={settings.selectionShortcut}
            onChange={(e) => onChange({ selectionShortcut: e.target.value })}
            onBlur={async () => {
              const ok = await api.setShortcut(settings.selectionShortcut);
              if (!ok) error("快捷键注册失败，可能已被占用");
            }}
            placeholder="Command+Shift+C"
            disabled={!settings.selectionEnabled}
          />
        </SettingRow>
      </div>
      <p className="settings-note">全局快捷键可在任何应用中触发。格式如 Command+R、Command+Shift+C、Alt+Space。</p>
    </section>
  );
}
