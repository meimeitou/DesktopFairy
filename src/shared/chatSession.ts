import { normalizeSelectedHosts, type SelectedHost } from "./hostSelection";
import { type ChatMode, normalizeChatMode } from "./chatMode";
import type { ChatAttachment } from "./chatAttachments";
import type { ChatMsg } from "./chatMessages";
import { normalizeContextCheckpoint } from './contextCheckpoint';

export const CHAT_SESSION_VERSION = 2 as const;
export type ChatSessionVersion = 1 | typeof CHAT_SESSION_VERSION;

export const MAX_STORED_MESSAGES = 500;
export const MAX_SESSION_BYTES = 4 * 1024 * 1024;
export const TOOL_RESULT_INLINE_PREVIEW_MAX = 16 * 1024;
export const TOOL_RESULT_STORAGE_PREVIEW_MAX = 4 * 1024;

export interface ChatSessionServerUsage {
  promptTokens: number;
  completionTokens?: number;
  messageCount: number;
}

export interface ChatSession {
  version: ChatSessionVersion;
  updatedAt: number;
  messages: ChatMsg[];
  draftInput?: string;
  draftSelectedSkillIds?: string[];
  draftSelectedHosts?: SelectedHost[];
  draftAttachments?: ChatAttachment[];
  /** Last API usage snapshot for context meter calibration (not sent to model). */
  lastServerUsage?: ChatSessionServerUsage;
}

export const CHAT_TOPICS_VERSION = 1 as const;

/** Host-conversation state: default host, per-host grants, per-host cwd. */
export interface HostTopicState {
  hostId: string;
  /** hostId -> host fingerprint at grant time. */
  grants: Record<string, string>;
  /** hostId -> { identity fingerprint, path absolute cwd }. */
  cwdByHost: Record<string, { identity: string; path: string }>;
}

export type TerminalBinding =
  | { kind: "local" }
  | { kind: "unassigned" }
  | { kind: "ssh"; hostId: string; hostName: string; hostFingerprint: string }
  | { kind: "quick"; user: string; host: string; port: number };

export interface ChatTopic {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  orderKey: number;
  /** Owning agent for grouping. */
  agentId: string;
  /** Session-level conversation mode. */
  chatMode: ChatMode;
  knowledgeBaseIds?: string[];
  /** Missing follows the agent; [] explicitly disables MCP for this topic. */
  mcpServerIds?: string[];
  /** Present only for host conversations (Terminal page host-chat view). */
  host?: HostTopicState;
  /**
   * 会话归属界面。`"terminal"` = 终端页会话，
   * 不进智能体列表；缺省则属于聊天页（智能体）列表。
   */
  origin?: "terminal";
  /** 绑定的终端标签。连接主机后，左侧对话用它找到右侧终端会话。 */
  terminalTabId?: string;
  terminalBinding?: TerminalBinding;
  hasHistory?: boolean;
}

export function isBoundTerminalTopic(topic: Pick<ChatTopic, "terminalTabId">) {
  return typeof topic.terminalTabId === "string" && Boolean(topic.terminalTabId.trim());
}

export function isAgentRailTopic(topic: ChatTopic) {
  return !topic.host && topic.origin !== "terminal" && !isBoundTerminalTopic(topic);
}

export function isChatPageTopic(topic: ChatTopic) {
  return !topic.host && (isBoundTerminalTopic(topic) || topic.origin !== "terminal");
}

/** Only a complete catalog can authorize removing restored tabs and drafts. */
export function requireTopicCatalog(value: unknown): ChatTopicsStore {
  const store = value as ChatTopicsStore;
  if (!Array.isArray(store?.topics) || !store.topics.every(t => typeof t?.id === "string" && t.id)) {
    throw new Error("无效的会话清单");
  }
  return store;
}

export interface ChatTopicsStore {
  version: typeof CHAT_TOPICS_VERSION;
  activeId: string | null;
  /** Active topic within the host-chat view (independent of activeId). */
  activeHostId: string | null;
  topics: ChatTopic[];
  /** Drawer streams have terminal:<tabId> keys, not sidebar topics. */
  terminalMcpServerIds?: Record<string, string[]>;
}

function normalizeHostTopicState(raw: unknown): HostTopicState | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const data = raw as Partial<HostTopicState>;
  if (typeof data.hostId !== "string" || !data.hostId.trim()) return undefined;
  const grants: Record<string, string> = {};
  if (data.grants && typeof data.grants === "object") {
    for (const [k, v] of Object.entries(data.grants)) {
      if (typeof v === "string") grants[k] = v;
    }
  }
  const cwdByHost: Record<string, { identity: string; path: string }> = {};
  if (data.cwdByHost && typeof data.cwdByHost === "object") {
    for (const [k, raw] of Object.entries(data.cwdByHost)) {
      if (
        raw &&
        typeof raw === "object" &&
        "identity" in raw &&
        "path" in raw &&
        typeof raw.identity === "string" &&
        typeof raw.path === "string"
      ) {
        cwdByHost[k] = { identity: raw.identity, path: raw.path };
      }
    }
  }
  return { hostId: data.hostId, grants, cwdByHost };
}

export function emptyChatTopicsStore(): ChatTopicsStore {
  return {
    version: CHAT_TOPICS_VERSION,
    activeId: null,
    activeHostId: null,
    topics: [],
  };
}
export function normalizeChatTopicsStore(
  raw: unknown,
  defaultAgentId: string = "personal-assistant",
): ChatTopicsStore {
  if (!raw || typeof raw !== "object") return emptyChatTopicsStore();
  const data = raw as Partial<ChatTopicsStore>;
  const topics = Array.isArray(data.topics)
    ? data.topics
        .filter(
          (t): t is ChatTopic =>
            !!t &&
            typeof (t as ChatTopic).id === "string" &&
            typeof (t as ChatTopic).createdAt === "number",
        )
        .map((t): ChatTopic => ({
          ...t,
          agentId:
            typeof (t as ChatTopic).agentId === "string" &&
            (t as ChatTopic).agentId.trim()
              ? (t as ChatTopic).agentId
              : defaultAgentId,
          chatMode: normalizeChatMode((t as ChatTopic).chatMode),
          mcpServerIds: Array.isArray(t.mcpServerIds)
            ? [...new Set(t.mcpServerIds.filter((id) => typeof id === "string" && id.trim()))]
            : undefined,
          knowledgeBaseIds: Array.isArray(t.knowledgeBaseIds)
            ? t.knowledgeBaseIds.filter(
                (id): id is string => typeof id === "string",
              )
            : undefined,
          host: normalizeHostTopicState((t as ChatTopic).host),
          origin:
            (t as ChatTopic).origin === "terminal" ? "terminal" : undefined,
          terminalTabId:
            typeof (t as ChatTopic).terminalTabId === "string" &&
            (t as ChatTopic).terminalTabId!.trim()
              ? (t as ChatTopic).terminalTabId!.trim()
              : undefined,
        }))
    : [];
  const hostTopicIds = new Set(
    topics.filter((t) => t.host).map((t) => t.id),
  );
  return {
    version: CHAT_TOPICS_VERSION,
    activeId:
      typeof data.activeId === "string"
        ? data.activeId
        : (topics[0]?.id ?? null),
    activeHostId:
      typeof data.activeHostId === "string" &&
      hostTopicIds.has(data.activeHostId)
        ? data.activeHostId
        : null,
    topics,
    terminalMcpServerIds: Object.fromEntries(Object.entries(data.terminalMcpServerIds || {})
      .filter(([key, ids]) => /^terminal:[\w-]{1,128}$/.test(key) && Array.isArray(ids))
      .map(([key, ids]) => [key, [...new Set(ids.filter((id) => typeof id === "string" && id.trim()))]])),
  };
}

export function createChatTopic(
  id?: string,
  name?: string,
  agentId: string = "personal-assistant",
): ChatTopic {
  const now = Date.now();
  return {
    id:
      id ??
      (typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `topic-${now}-${Math.random().toString(36).slice(2, 10)}`),
    name: name ?? "",
    createdAt: now,
    updatedAt: now,
    orderKey: now,
    agentId,
    chatMode: "normal",
  };
}

export function generateTopicTitle(firstUserMessage: string): string {
  const trimmed = firstUserMessage.trim();
  if (!trimmed) return "新对话";
  return trimmed.length > 25 ? trimmed.slice(0, 25) + "..." : trimmed;
}

export function createEmptyChatSession(): ChatSession {
  return {
    version: CHAT_SESSION_VERSION,
    updatedAt: Date.now(),
    messages: [],
    draftInput: "",
    draftAttachments: [],
  };
}

export function emptyChatSession(): ChatSession {
  return createEmptyChatSession();
}

const STALE_TOOL_STATUSES = new Set([
  "streaming",
  "running",
  "awaiting_approval",
  "awaiting_input",
]);

function normalizeToolFields(m: ChatMsg): ChatMsg {
  return {
    id: m.id,
    role: m.role,
    content: typeof m.content === "string" ? m.content : "",
    type: "tool",
    error: m.error,
    attachments: m.attachments,
    agentInputContent: (typeof m.agentInputContent === 'string' || Array.isArray(m.agentInputContent))
      ? m.agentInputContent : undefined,
    timestamp: m.timestamp,
    toolName: typeof m.toolName === "string" ? m.toolName : undefined,
    toolCallId: typeof m.toolCallId === "string" ? m.toolCallId : undefined,
    terminalFact: m.terminalFact,
    toolRequestId: typeof m.toolRequestId === "string" ? m.toolRequestId : undefined,
    toolArgs: typeof m.toolArgs === "string" ? m.toolArgs : undefined,
    toolApprovalId:
      typeof m.toolApprovalId === "string" ? m.toolApprovalId : undefined,
    toolStatus: m.toolStatus,
    toolMessage: typeof m.toolMessage === "string" ? m.toolMessage : undefined,
    toolResultPreview:
      typeof m.toolResultPreview === "string" ? m.toolResultPreview : undefined,
    toolResultRef:
      typeof m.toolResultRef === "string" ? m.toolResultRef : undefined,
    toolResultBytes:
      typeof m.toolResultBytes === "number" &&
      Number.isFinite(m.toolResultBytes)
        ? m.toolResultBytes
        : undefined,
  };
}

function normalizeChatMessage(raw: unknown): ChatMsg | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as ChatMsg;
  if (
    typeof m.id !== "string" ||
    (m.role !== "user" && m.role !== "assistant") ||
    typeof m.content !== "string"
  ) {
    return null;
  }

  if (m.type === "tool") {
    let tool = normalizeToolFields(m);
    if (tool.toolStatus && STALE_TOOL_STATUSES.has(tool.toolStatus)) {
      tool = {
        ...tool,
        toolStatus: "error",
        toolMessage: tool.toolMessage || "会话恢复时工具未完成",
      };
    }
    return tool;
  }

  return {
    id: m.id,
    role: m.role,
    content: m.content,
    ...(m.role === "user" && !m.type && m.reference && typeof m.reference.text === "string" &&
      typeof m.reference.title === "string" && Array.isArray(m.reference.warnings)
      ? { reference: m.reference, referenceTurn: m.referenceTurn } : {}),
    diagnosisTurn: m.role === "user" ? m.diagnosisTurn : undefined,
    partId: typeof m.partId === "string" ? m.partId : undefined,
    resourceTarget: m.resourceTarget as import("./resources").ResourceTarget,
    selectedHosts: normalizeSelectedHosts(m.selectedHosts),
    rawText: typeof m.rawText === "string" ? m.rawText : undefined,
    selectedSkillIds: Array.isArray(m.selectedSkillIds) ? [...new Set(m.selectedSkillIds.filter((id) => typeof id === "string"))] : undefined,
    reasoning: typeof m.reasoning === "string" ? m.reasoning : undefined,
    type: m.type === "clear" ? "clear" : undefined,
    contextCheckpoint: m.type === 'clear' ? normalizeContextCheckpoint(m.contextCheckpoint) : undefined,
    error: m.error === true,
    attachments: m.attachments,
    agentInputContent: (typeof m.agentInputContent === 'string' || Array.isArray(m.agentInputContent))
      ? m.agentInputContent : undefined,
    timestamp: m.timestamp,
    knowledgeCitations: Array.isArray(m.knowledgeCitations)
      ? m.knowledgeCitations
      : undefined,
  };
}

function normalizeAttachments(value: unknown): ChatAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is ChatAttachment =>
      !!item &&
      typeof item === "object" &&
      typeof (item as ChatAttachment).id === "string" &&
      typeof (item as ChatAttachment).name === "string" &&
      typeof (item as ChatAttachment).path === "string",
  );
}

export function normalizeChatSession(raw: unknown): ChatSession {
  if (!raw || typeof raw !== "object") return emptyChatSession();
  const data = raw as Partial<ChatSession>;
  const messages = Array.isArray(data.messages)
    ? data.messages
        .map(normalizeChatMessage)
        .filter((m): m is ChatMsg => m !== null)
    : [];
  const version =
    data.version === CHAT_SESSION_VERSION || data.version === 1
      ? data.version
      : CHAT_SESSION_VERSION;
  let lastServerUsage: ChatSessionServerUsage | undefined;
  const rawUsage = (data as { lastServerUsage?: unknown }).lastServerUsage;
  if (rawUsage && typeof rawUsage === "object") {
    const u = rawUsage as Partial<ChatSessionServerUsage>;
    const promptTokens = Number(u.promptTokens);
    const messageCount = Number(u.messageCount);
    if (
      Number.isFinite(promptTokens) &&
      promptTokens > 0 &&
      Number.isFinite(messageCount) &&
      messageCount >= 0
    ) {
      const completionTokens = Number(u.completionTokens);
      lastServerUsage = {
        promptTokens,
        messageCount,
        ...(Number.isFinite(completionTokens) && completionTokens >= 0
          ? { completionTokens }
          : {}),
      };
    }
  }

  return {
    version,
    updatedAt:
      typeof data.updatedAt === "number" && Number.isFinite(data.updatedAt)
        ? data.updatedAt
        : Date.now(),
    messages,
    draftSelectedHosts: normalizeSelectedHosts(data.draftSelectedHosts),
    draftInput: typeof data.draftInput === "string" ? data.draftInput : "",
    draftSelectedSkillIds: Array.isArray(data.draftSelectedSkillIds) ? data.draftSelectedSkillIds.filter((id) => typeof id === "string") : [],
    draftAttachments: normalizeAttachments(data.draftAttachments),
    lastServerUsage,
  };
}

export function buildChatSession(
  messages: ChatMsg[],
  draftInput: string,
  draftAttachments: ChatAttachment[],
  lastServerUsage?: ChatSessionServerUsage,
  draftSelectedSkillIds?: string[],
  draftSelectedHosts?: SelectedHost[],
): ChatSession {
  return {
    version: CHAT_SESSION_VERSION,
    updatedAt: Date.now(),
    messages,
    draftInput,
    draftAttachments,
    draftSelectedSkillIds,
    draftSelectedHosts,
    ...(lastServerUsage ? { lastServerUsage } : {}),
  };
}

function trimToolPreviewForStorage(msg: ChatMsg): ChatMsg {
  if (msg.type !== "tool" || !msg.toolResultPreview) return msg;
  const max = msg.toolResultRef
    ? TOOL_RESULT_STORAGE_PREVIEW_MAX
    : TOOL_RESULT_INLINE_PREVIEW_MAX;
  if (msg.toolResultPreview.length <= max) return msg;
  return {
    ...msg,
    toolResultPreview: `${msg.toolResultPreview.slice(0, max)}…`,
  };
}

function sessionJsonSize(session: ChatSession): number {
  return JSON.stringify(session).length;
}

export function trimSessionForStorage(session: ChatSession): ChatSession {
  let messages = [...session.messages];
  const checkpointIndex = messages.findLastIndex((m) => m.type === 'clear' && m.contextCheckpoint);
  if (checkpointIndex >= 0) {
    // Checkpoint + its unsummarized suffix form one active window. Storage
    // limits may evict archived display history, never part of that window.
    const active = messages.slice(checkpointIndex);
    const next = { ...session, version: CHAT_SESSION_VERSION, messages: active, updatedAt: Date.now() };
    let remaining = MAX_SESSION_BYTES - sessionJsonSize(next);
    let start = checkpointIndex;
    while (start > 0 && messages.length - start < MAX_STORED_MESSAGES) {
      const size = JSON.stringify(messages[start - 1]).length + 1;
      if (size > remaining) break;
      remaining -= size;
      start--;
    }
    return { ...next, messages: messages.slice(start) };
  }
  if (messages.length > MAX_STORED_MESSAGES) {
    messages = messages.slice(messages.length - MAX_STORED_MESSAGES);
  }

  let next: ChatSession = {
    ...session,
    version: CHAT_SESSION_VERSION,
    messages,
    updatedAt: Date.now(),
  };

  const fits = () => sessionJsonSize(next) <= MAX_SESSION_BYTES;

  if (!fits()) {
    const trimmed = messages.map((m, i) =>
      i < messages.length - 3 ? trimToolPreviewForStorage(m) : m,
    );
    if (trimmed.some((m, i) => m !== messages[i])) {
      messages = trimmed;
      next = { ...next, messages };
    }
  }

  while (!fits() && messages.length > 1) {
    const dropIdx = messages.findIndex(
      (m) => m.role === "user" && m.type !== "clear",
    );
    if (dropIdx >= 0) {
      messages = messages.slice(0, dropIdx).concat(messages.slice(dropIdx + 1));
    } else {
      messages = messages.slice(1);
    }
    next = { ...next, messages };
  }

  while (!fits() && messages.length > 1) {
    messages = messages.slice(1);
    next = { ...next, messages };
  }

  return next;
}
