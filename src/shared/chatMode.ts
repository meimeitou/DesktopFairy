import environmentPolicy from "../../electron/agentEnvironmentPolicy.json";

export type ChatMode = "normal" | "smart" | "plan" | "full-auto";

export interface ChatModeCard {
  mode: ChatMode;
  title: string;
  description: string;
  icon: string;
  /** Suffix appended to the system prompt when this mode is active. */
  promptSuffix: string;
  /** When true, non-safe tools (writes/shell/network) are hidden from the model. */
  readOnly: boolean;
  /** Tool approval override for non-safe tools. undefined keeps the agent's default. */
  toolApprovalOverride?: "auto" | "confirm";
  /** Visual accent color. */
  accent: string;
}

export const CHAT_MODE_CARDS: ChatModeCard[] = [
  {
    mode: "normal",
    title: "审批模式",
    description: "读取可直接进行，修改文件、执行命令和操作网页前需要审批。",
    icon: "chat-mode-normal",
    promptSuffix: "",
    readOnly: false,
    toolApprovalOverride: undefined,
    accent: "var(--persimmon)",
  },
  {
    mode: "smart",
    title: "智能模式",
    description: "决策模型评估整条命令和文件修改。低风险只读命令直接在目标环境执行，有风险或判断不明确时询问。",
    icon: "chat-mode-smart",
    promptSuffix: environmentPolicy.chatModeSuffixes.smart,
    readOnly: false,
    accent: "var(--persimmon)",
  },
  {
    mode: "plan",
    title: "只读模式",
    description: "可读取文件、知识库和已打开网页，分析现状并提出方案。",
    icon: "chat-mode-plan",
    promptSuffix: environmentPolicy.chatModeSuffixes.plan,
    readOnly: true,
    toolApprovalOverride: "confirm",
    accent: "var(--amber)",
  },
  {
    mode: "full-auto",
    title: "自动模式",
    description: "自动执行当前任务授权范围内的工具。",
    icon: "chat-mode-full-auto",
    promptSuffix: environmentPolicy.chatModeSuffixes["full-auto"],
    readOnly: false,
    toolApprovalOverride: "auto",
    accent: "var(--rust)",
  },
];

export const SMART_MODE_CONFIGURATION_HINT = "请在「设置 → 默认模型」配置可用的决策模型。";

export const DEFAULT_CHAT_MODE: ChatMode = "normal";

export function normalizeChatMode(value: unknown): ChatMode {
  if (value === "smart" || value === "plan" || value === "full-auto") {
    return value;
  }
  return DEFAULT_CHAT_MODE;
}

export function getChatModeCard(mode: ChatMode): ChatModeCard {
  return CHAT_MODE_CARDS.find((c) => c.mode === mode) ?? CHAT_MODE_CARDS[0];
}

/** Concatenates the agent's base instructions with the mode suffix (if any). */
export function buildModePrompt(
  baseInstructions: string | undefined,
  mode: ChatMode
): string | undefined {
  const card = getChatModeCard(mode);
  const base = typeof baseInstructions === "string" ? baseInstructions.trim() : "";
  const suffix = card.promptSuffix.trim();
  if (!suffix) return base || undefined;
  return base ? `${base}\n\n${suffix}` : suffix;
}
