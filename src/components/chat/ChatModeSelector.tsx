import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@cherrystudio/ui";
import { Book, Brain, ChevronDown, Play, Sparkles, type LucideIcon } from "lucide-react";

import type { ChatMode } from "../../shared/chatMode";
import { CHAT_MODE_CARDS, getChatModeCard, SMART_MODE_CONFIGURATION_HINT } from "../../shared/chatMode";
import { useSettings } from "../../shared/settingsStore";
import { getConfiguredDecisionModel } from "../../../electron/decisionModelRouting.mjs";
import "./ChatModeSelector.css";

interface Props {
  mode: ChatMode;
  onChange: (mode: ChatMode) => void;
  disabled?: boolean;
  taskAuto?: boolean;
}

const MODE_ICON: Record<ChatMode, LucideIcon> = {
  normal: Sparkles,
  smart: Brain,
  plan: Book,
  "full-auto": Play,
};

/** 对话模式选择：Cherry 同款 DropdownMenu 单选列表（图标 + 名称 + 一行说明）。 */
export default function ChatModeSelector({ mode, onChange, disabled = false, taskAuto = false }: Props) {
  const smartAvailable = Boolean(getConfiguredDecisionModel(useSettings()));
  const effectiveMode = mode === "smart" && !smartAvailable ? "normal" : mode;
  const current = getChatModeCard(taskAuto ? "full-auto" : effectiveMode);

  const handleSelect = (next: string) => {
    if (next === mode || (next === "smart" && !smartAvailable)) return;
    if (next === "full-auto" && mode !== "full-auto") {
      const ok = window.confirm(
        "自动模式会批准所有已启用工具的操作，包括修改文件、执行 sudo 命令、访问其他已保存主机和运行扩展。\n继续开启？"
      );
      if (!ok) return;
    }
    onChange(next as ChatMode);
  };

  const TriggerIcon = MODE_ICON[current.mode] ?? Sparkles;

  return (
    <div className="chat-mode-selector">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className="chat-tool-btn"
            disabled={disabled}
            title={taskAuto ? "自动模式（仅本次任务）" : `当前模式：${current.title}`}
            aria-label={taskAuto ? "自动模式（仅本次任务）" : `当前模式：${current.title}`}
          >
            <TriggerIcon size={16} className="chat-mode-icon" />
            <span>{current.title}</span><ChevronDown size={12} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="top" className="chat-mode-menu">
          <DropdownMenuRadioGroup value={effectiveMode} onValueChange={handleSelect}>
            {CHAT_MODE_CARDS.map((card) => {
              const Icon = MODE_ICON[card.mode] ?? Sparkles;
              const needsModel = card.mode === "smart" && !smartAvailable;
              return (
                <DropdownMenuRadioItem key={card.mode} value={card.mode} disabled={disabled || needsModel}>
                  <Icon size={16} className="chat-mode-item-icon" />
                  <span className="chat-mode-item-title">{card.title}</span>
                  <span className="chat-mode-item-desc">{needsModel ? SMART_MODE_CONFIGURATION_HINT : card.description}</span>
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
