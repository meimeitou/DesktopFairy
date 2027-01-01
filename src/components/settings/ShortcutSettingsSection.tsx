import { useState } from "react";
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
  const [draft, setDraft] = useState<Partial<Pick<AppSettings, "chatShortcut" | "selectionShortcut">>>({});
  const input = (key: "chatShortcut" | "selectionShortcut") => ({
    value: draft[key] ?? settings[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const value = event.target.value;
      if (api.isWindows) setDraft(prev => ({ ...prev, [key]: value }));
      else onChange({ [key]: value });
    },
    onBlur: async () => {
      const value = api.isWindows ? draft[key]?.trim() : settings[key];
      if (value === undefined) return;
      try {
        const ok = key === "chatShortcut" ? await api.setChatShortcut(value) : await api.setShortcut(value);
        if (!ok) error("快捷键格式无效或已被占用");
        else if (api.isWindows) onChange({ [key]: value });
      } catch {
        error("快捷键注册失败");
      } finally {
        if (api.isWindows) setDraft(prev => ({ ...prev, [key]: undefined }));
      }
    },
  });

  return (
    <section>
      <div className="settings-rows">
        <SettingRow icon={Keyboard} label={api.isWindows ? "显示 / 隐藏对话" : "显示 / 隐藏伴侣"} htmlFor="chat-shortcut">
          <Input
            type="text"
            id="chat-shortcut"
            {...input("chatShortcut")}
            placeholder={api.isWindows ? "Ctrl+Alt+R" : "Command+R"}
          />
        </SettingRow>
        <SettingRow icon={TextSelect} label="划词触发" htmlFor="selection-shortcut"
          hint={isAutoMode ? "自动模式下不生效。" : "仅在快捷键模式下生效。"}>
          <Input
            type="text"
            id="selection-shortcut"
            {...input("selectionShortcut")}
            placeholder={api.isWindows ? "Ctrl+Alt+C" : "Command+Shift+C"}
            disabled={!settings.selectionEnabled || (api.isWindows && isAutoMode)}
          />
        </SettingRow>
      </div>
      <p className="settings-note">全局快捷键可在任何应用中触发。格式如 {api.isWindows ? "Ctrl+Alt+R、Ctrl+Alt+C" : "Command+R、Command+Shift+C、Alt+Space"}。</p>
    </section>
  );
}
