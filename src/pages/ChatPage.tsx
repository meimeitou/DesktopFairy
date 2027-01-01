import { shortcutLabel } from "../shared/keyboardShortcuts";
import fairy from "../components/workbench/fairy.svg";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@cherrystudio/ui";
import { getChatAgents } from "../shared/settings";
import { Settings2, MessageSquare, AtSign, ChevronDown, Check, Ellipsis } from "lucide-react";
import type { WorkbenchMessage } from "../shared/workbench";
import MemoryProject, { HostMemoryHeader } from "../components/pi/MemoryProject";
import ConversationReference from "../components/chat/ConversationReference";
import {
  assertReferenceTarget, checkReferenceResume, checkReferenceTerminal, getReference, pruneReferences, putReference,
  referenceChannel, removeReference, subscribeReferences,
} from "../shared/conversationReference";
import { getWorkspaceTabs } from "../shared/workspaceTabs";
import { locatingTopic, registerChatTarget, TerminalTopicContext } from "../shared/terminalBlockNavigation";
import AgentPendingInputs from "../components/chat/AgentPendingInputs";
import { resolveKnowledgeBaseIds } from "../shared/knowledgeSelection";
import { useAgentInputs } from "../hooks/useAgentInputs";
import { getMemoryQuestion } from "../components/chat/agentTools/askUserQuestionParse";
import AgentInteractionPanel from "../components/chat/AgentInteractionPanel";
import { getPendingInteractions } from "../components/chat/agentTools/interactionState";
import { hasReferenceTask, retainedReferences } from "../shared/composerReferences";
import { Button, error, warning } from "@cherrystudio/ui";
import { PanelLeftClose, PanelLeftOpen, SquarePen } from "lucide-react";

import "../pages/ChatPage.css";
import { useConfirm } from "../hooks/useConfirm";
import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  useSyncExternalStore,
  type MutableRefObject,
} from "react";
import ChatInputBar from "../components/chat/ChatInputBar";
import AgentChatSidebar from "../components/chat/AgentChatSidebar";
import AgentSettingsModal from "../components/agents/AgentSettingsModal";
import MessageList, {
  type MessageListHandle,
} from "../components/chat/MessageList";
import { ToolCancelContext } from "../components/chat/agentTools/ToolCancelContext";
import { useToolApproval } from "../hooks/useToolApproval";
import { useAgentChatSession } from "../hooks/useAgentChatSession";
import type { ChatAttachment } from "../shared/chatAttachments";
import MaxTurnsCard from "../components/chat/MaxTurnsCard";
import {
  type ChatMsg,
  buildAgentApiMessages,
  filterForAgentHistory,
  findLastAssistantReplyIndex,
} from "../shared/chatMessages";
import {
  attachLiveRequest,
  clearMessages as clearSessionMessages,
  emptyAgentSessionState,
  genSessionId,
  toggleClearMarker,
  type AgentSessionState,
} from "../shared/agentSession";
import {
  estimateAgentSystemPromptTokens,
  estimateContextUsage,
  type ContextUsageResult,
  resolveActiveModelName,
  resolveContextWindow,
} from "../shared/contextUsage";
import {
  buildChatSession,
  normalizeChatSession,
  trimSessionForStorage,
  generateTopicTitle,
  isAgentRailTopic,
  isChatPageTopic,
  requireTopicCatalog,
  type ChatTopic,
} from "../shared/chatSession";
import {
  getChatApiConfig,
  getAgentBackendGuidance,
  updateAgentInSettings,
  appendAgentToSettings,
  removeAgentFromSettings,
  type AppSettings,
} from "../shared/settings";
import {
  findAgentById,
  PERSONAL_ASSISTANT_ID,
  type AgentConfig,
} from "../shared/agent";
import AgentAvatar from "../components/AgentAvatar";
import {
  getSettingsSnapshot,
  setSettings,
  useSettings,
  flushSettingsSave,
} from "../shared/settingsStore";
import { stashKnowledgeReveal } from "../shared/panelHandoff";
import { notifyLive2DScene } from "../shared/live2dReactions";
import { publishWorkspaceStatus } from "../shared/workspaceStatus";
import { getWorkspaceNav, openCreatedChatTopic, publishChatRail, requestEditAgent, subscribeWorkspaceNav } from "../shared/workspaceNav";
import DiagnosisActions from "../components/chat/DiagnosisActions";
import { type Verification, terminalFollowUps, listenForDiagnosis, assertDiagnosisTarget, type DiagnosisInput } from "../shared/terminalDiagnosis";
import { subscribeTerminalSessions, getTerminalSessionId, waitForTerminalSession } from "../shared/terminalSessionRegistry";
import { boundTerminalHostInfo, formatBoundTerminalHost } from "../shared/hostWorkspace";
import { saveChatMode } from "../services/saveChatMode";
import type { ChatMode } from "../shared/chatMode";
import type { ReasoningEffort } from "../shared/reasoningEffort";
import type { AgentSkillDescriptor } from "../shared/agent";
import {
  type SlashCommand,
  getBuiltinCommands,
  buildSkillCommands,
  parseSlashCommand,
  COMPACT_PROMPT,
} from "../shared/slashCommands";
import {
  detachTopicStream,
  abortTopicStream,
} from "../services/aiTransport/IpcChatTransport";
import { coldTopicEntries, mergeRefTopicStates } from "../shared/topicStateSync";

import { prepareSkillInvocation, type SkillResendOptions } from "../shared/skillInvocation";

import { failure, pinResource, talk } from "../components/resources/actions";
import { resourceData, kindName } from "../shared/resources";
import { changeResourceScope, expiredTerminalTarget, resourceForRequest, resourceSelection } from "../shared/agentResourceScope";

type SendResendOptions = SkillResendOptions & {
  resendAttachments?: ChatAttachment[];
};

const api = window.electronAPI;
const SESSION_SAVE_DEBOUNCE_MS = 400;

type TopicPageState = AgentSessionState & {
  sessionLoadFailed?: boolean;
  attachments: ChatAttachment[];
  invalidAttachmentPaths: Set<string>;
};

function emptyTopicState(): TopicPageState {
  return {
    ...emptyAgentSessionState(),
    attachments: [],
    invalidAttachmentPaths: new Set(),
  };
}

async function collectInvalidAttachmentPaths(
  messages: ChatMsg[],
): Promise<Set<string>> {
  const paths = new Set<string>();
  for (const msg of messages) {
    for (const attachment of msg.attachments ?? []) {
      paths.add(attachment.path);
    }
  }
  const invalid = new Set<string>();
  await Promise.all(
    [...paths].map(async (filePath) => {
      try {
        // file:stat_path 在文件不存在时抛错；成功返回即视为存在。
        await api.invoke("file:stat_path", filePath);
      } catch {
        invalid.add(filePath);
      }
    }),
  );
  return invalid;
}

// Persist settings and alert the user if the on-disk write failed — otherwise
// the renderer would silently assume success (data loss on restart).
function persistSettingsWithAlert(settings: AppSettings): void {
  setSettings(settings);
}

/** 同一时刻只建一条会话，避免重复点击或重复监听留下两个空对话。 */
let chatTopicCreateInFlight: Promise<string | null> | null = null;

export default function ChatPage({
  embedded = false,
  isActive = true,
  visible = isActive,
  hideSidebar = false,
  splitActive = false,
  paneTopicId,
  owner = true,
  workbenchMessage,
  consumeWorkbenchMessage,
  clearRef,
  onMetaChange,
}: {
  embedded?: boolean;
  isActive?: boolean;
  visible?: boolean;
  hideSidebar?: boolean;
  splitActive?: boolean;
  paneTopicId?: string | null;
  owner?: boolean;
  workbenchMessage?: WorkbenchMessage | null;
  consumeWorkbenchMessage?: (message: null) => void;
  clearRef?: MutableRefObject<(() => void) | null>;
  onMetaChange?: (meta: { streaming: boolean; hasMessages: boolean }) => void;
}) {
  const [topicStates, setTopicStates] = useState<
    Record<string, TopicPageState>
  >({});
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [activeTopicId, setActiveTopicId] = useState<string | null>(paneTopicId ?? null);
  const paneTopicIdRef = useRef(paneTopicId);
  useEffect(() => {
    paneTopicIdRef.current = paneTopicId;
  }, [paneTopicId]);
  const [topics, setTopics] = useState<ChatTopic[]>([]);
  const topicsRef = useRef<ChatTopic[]>([]);
  const agentInputs = useAgentInputs(activeTopicId);
  const [catalogState, setCatalogState] = useState<"loading" | "unavailable" | "ready">("loading");
  const topicsLoaded = catalogState !== "loading";
  const [skills, setSkills] = useState<AgentSkillDescriptor[]>([]);
  const chatSettings = useSettings();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [inputFocusSignal, setInputFocusSignal] = useState(0);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [browserResume, setBrowserResume] = useState<{ topicId: string; tabId: string } | null>(null);

  const activeState = topicStates[activeTopicId ?? ""] ?? emptyTopicState();
  const activePin = resourceData(chatSettings).pins[activeTopicId];
  const activeSessionReady = activeState.sessionReady;
  const { messages, input, attachments, streaming, invalidAttachmentPaths } =
    activeState;
  const { selected: selectedResource, target: composerTarget, once } = resourceSelection(
    { resourceDraft: activeState.resourceDraft, messages, streaming }, activePin,
  );

  const messageListRef = useRef<MessageListHandle>(null);
  const scrollToBottom = useCallback(() => {
    messageListRef.current?.scrollToBottom();
  }, []);
  const activeTopicIdRef = useRef<string | null>(null);
  const topicStatesRef = useRef(topicStates);
  const savedTopics = useRef(new WeakMap<TopicPageState, number>());
  const saveTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );
  const handleSendRef = useRef<
    (text?: string, options?: SendResendOptions) => void
  >(() => {});
  const handleClearContextRef = useRef<() => void>(() => {});
  const agentSendLockRef = useRef(new Set<string>());
  const pendingInserts = useRef(new Map<string, string[]>());
  /**
   * Frozen snapshots of contextMessages / contextUsage while streaming.
   * Token estimation is O(n) over all messages; recomputing every RAF frame
   * during streaming is wasteful — the bar only needs to update once per turn.
   */
  const frozenContextMessagesRef = useRef<ChatMsg[] | null>(null);
  const frozenContextUsageRef = useRef<ContextUsageResult | null>(null);

  useEffect(() => {
    // Keep ref in sync without clobbering live stream progress.
    // Stream patches are ref-first (ref leads, React state catches up), so a
    // streaming topic's ref entry is always the accumulation truth — never
    // roll it back to committed state, or chunks landed between render and
    // this effect would be permanently dropped.
    const merged = mergeRefTopicStates(topicStatesRef.current, topicStates);
    if (merged !== topicStatesRef.current) {
      topicStatesRef.current = merged;
    }
  }, [topicStates]);

  useEffect(() => {
    topicsRef.current = topics;
  }, [topics]);

  useEffect(() => {
    activeTopicIdRef.current = activeTopicId;
  }, [activeTopicId]);

  useEffect(() => {
  }, [messages]);

  useEffect(() => {
  }, [activeState.requestId]);

  const [streamingTopicIds, setStreamingTopicIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [maxTurnsPendingTopics, setMaxTurnsPendingTopics] = useState<
    Set<string>
  >(() => new Set());

  const syncStreamingFlag = useCallback(
    (topicId: string, streaming: boolean) => {
      setStreamingTopicIds((prev) => {
        const has = prev.has(topicId);
        if (streaming === has) return prev;
        const next = new Set(prev);
        if (streaming) next.add(topicId);
        else next.delete(topicId);
        return next;
      });
    },
    [],
  );

  /** Patch topic state; background streams update the ref only (no React re-render). */
  const patchTopicState = useCallback(
    (
      topicId: string,
      updater: (state: TopicPageState) => TopicPageState,
      opts?: { forceReact?: boolean },
    ) => {
      const prev = topicStatesRef.current[topicId];
      if (!prev) return;
      const next = updater(prev);
      if (next === prev) return;
      topicStatesRef.current = { ...topicStatesRef.current, [topicId]: next };
      if (prev.streaming !== next.streaming) {
        syncStreamingFlag(topicId, next.streaming);
      }
      if (topicId === (activeTopicIdRef.current ?? "") || opts?.forceReact) {
        setTopicStates((s) => ({ ...s, [topicId]: next }));
      } else if (prev.streaming !== next.streaming) {
        // done/error 翻转 streaming 时后台 topic 也写一次 React（活页要反映终态）。
        setTopicStates((s) => ({ ...s, [topicId]: next }));
      }
    },
    [syncStreamingFlag],
  );

  // Reconcile restored pins at startup and release expired selections in background chats too.
  useEffect(() => {
    const reconcile = () => {
      setSettings(prev => {
        const data = prev.workspaceResources;
        if (!data?.pins) return prev;
        const stale = Object.keys(data.pins).filter(id => expiredTerminalTarget(data.pins[id], getTerminalSessionId));
        if (!stale.length) return prev;
        const pins = { ...data.pins };
        for (const id of stale) delete pins[id];
        return { ...prev, workspaceResources: { ...data, pins } };
      });
      for (const [id, state] of Object.entries(topicStatesRef.current)) {
        if (expiredTerminalTarget(state.resourceDraft, getTerminalSessionId)) {
          patchTopicState(id, prev => ({ ...prev, resourceDraft: undefined }), { forceReact: true });
        }
      }
    };
    reconcile();
    return subscribeTerminalSessions(reconcile);
  }, [chatSettings.workspaceResources?.pins, patchTopicState]);

  /** Active chat agent (falls back to first non-terminal agent). */
  const activeAgent =
    findAgentById(chatSettings.agents, chatSettings.activeChatAgentId) ?? null;
  const fallbackAgent = chatSettings.agents[0];
  const currentAgent: AgentConfig | null = activeAgent ?? fallbackAgent ?? null;
  /** Topic owning agent: the active topic's agentId, else active agent. */
  const activeTopic = topics.find((t) => t.id === activeTopicId) ?? null;
  const activeSession = useSyncExternalStore(subscribeTerminalSessions, () => getTerminalSessionId(activeTopic?.terminalTabId));
  const pendingInputs = agentInputs.pending.map(row => ({
    ...row, historical: row.terminalSessionId ? row.terminalSessionId !== activeSession : !!(activeSession ?? activeTopic?.terminalTabId)?.startsWith("ssh_"),
  }));
  const hasPending = pendingInputs.some(row => !row.historical);
  const topicAgent =
    (activeTopic
      ? findAgentById(chatSettings.agents, activeTopic.agentId)
      : undefined) ?? (activeTopic?.terminalTabId ? null : currentAgent);
  const workspaceNav = useSyncExternalStore(subscribeWorkspaceNav, getWorkspaceNav, getWorkspaceNav);
  const boundHost = boundTerminalHostInfo(activeTopic?.terminalTabId, workspaceNav.terminal.groups);
  const boundHostLabel = formatBoundTerminalHost(boundHost);
  const boundTerminal = activeTopic?.terminalTabId
    ? workspaceNav.terminal.sessions?.find(t => t.id === activeTopic.terminalTabId)?.title || boundHost?.label || ""
    : undefined;
  const pair = getWorkspaceTabs().split;
  const showHostHeader = boundHost && splitActive && pair &&
    [pair.leftTabId, pair.rightTabId].includes("terminal:" + activeTopic?.terminalTabId);
  /** Session-level chat mode for the active topic. */
  const activeChatMode: ChatMode =
    activeTopic?.chatMode ?? currentAgent?.chatMode ?? "normal";

  const contextMessages = useMemo(() => {
    // During streaming every chunk produces a new messages array; re-filtering
    // the full list each frame is O(n) work for a bar that doesn't need 60 fps.
    // Freeze the snapshot at stream-start and recompute once streaming ends.
    if (streaming && frozenContextMessagesRef.current !== null) {
      return frozenContextMessagesRef.current;
    }
    const result = filterForAgentHistory(messages);
    frozenContextMessagesRef.current = result;
    return result;
  }, [messages, streaming]);

  const contextUsage = useMemo(() => {
    if (streaming && frozenContextUsageRef.current !== null) {
      return frozenContextUsageRef.current;
    }
    if (!topicAgent) { frozenContextUsageRef.current = null; return null; }
    const contextWindow = resolveContextWindow(
      resolveActiveModelName(topicAgent),
      chatSettings.providers.find(p => p.id === topicAgent.providerId)?.modelContextWindows?.[topicAgent.modelName],
    );
    const systemTokens = estimateAgentSystemPromptTokens(topicAgent);
    const result = estimateContextUsage({
      messages: contextMessages,
      input,
      attachments,
      systemTokens,
      contextWindow,
      lastPromptTokens: activeState.lastPromptTokens,
      lastCompletionTokens: activeState.lastCompletionTokens,
      lastUsageMessageCount: activeState.lastUsageMessageCount,
    });
    frozenContextUsageRef.current = result;
    return result;
  }, [
    streaming,
    topicAgent,
    chatSettings.providers,
    contextMessages,
    input,
    attachments,
    activeState.lastPromptTokens,
    activeState.lastCompletionTokens,
    activeState.lastUsageMessageCount,
  ]);

  const persistSession = useCallback(async (topicId?: string) => {
    const tid = topicId ?? activeTopicIdRef.current;
    if (!tid) return;
    const state = topicStatesRef.current[tid];
    if (!state?.sessionReady) return;
    const session = trimSessionForStorage(
      buildChatSession(
        state.messages,
        state.input,
        state.attachments,
        state.lastPromptTokens != null &&
          state.lastPromptTokens > 0 &&
          state.lastUsageMessageCount != null
          ? {
              promptTokens: state.lastPromptTokens,
              completionTokens: state.lastCompletionTokens,
              messageCount: state.lastUsageMessageCount,
            }
          : undefined,
        state.selectedSkillIds,
      ),
    );
    const saved = await api.invoke("chat:session:save", { topicId: tid, session }) as { ok?: boolean; historyChanged?: boolean };
    if (saved?.historyChanged) window.dispatchEvent(new CustomEvent("chat:topics-changed"));
    // A trimmed save is not a complete replacement for the live conversation.
    if (!saved?.ok || state.streaming || session.messages.length !== state.messages.length ||
        session.messages.some((message, i) => message !== state.messages[i])) return;
    savedTopics.current.set(state, Date.now());
    const cold = coldTopicEntries(topicStatesRef.current, savedTopics.current, activeTopicIdRef.current);
    if (cold.length) {
      setTopicStates(prev => {
        const next = { ...prev };
        for (const [id, snapshot] of cold) {
          if (next[id] === snapshot && id !== activeTopicIdRef.current &&
              !agentSendLockRef.current.has(id) && !saveTimersRef.current.has(id)) delete next[id];
        }
        return next;
      });
    }
  }, []);

  const scheduleTopicSave = useCallback(
    (topicId: string) => {
      const state = topicStatesRef.current[topicId];
      if (!state?.sessionReady) return;
      const timers = saveTimersRef.current;
      const existing = timers.get(topicId);
      if (existing) clearTimeout(existing);
      timers.set(
        topicId,
        setTimeout(() => {
          timers.delete(topicId);
          void persistSession(topicId);
        }, SESSION_SAVE_DEBOUNCE_MS),
      );
    },
    [persistSession],
  );

  const flushSessionSave = useCallback(
    (topicId?: string) => {
      const tid = topicId ?? activeTopicIdRef.current;
      if (!tid) return;
      const timers = saveTimersRef.current;
      const existing = timers.get(tid);
      if (existing) {
        clearTimeout(existing);
        timers.delete(tid);
      }
      void persistSession(tid);
    },
    [persistSession],
  );

  const flushAllSessionSaves = useCallback(() => {
    const timers = saveTimersRef.current;
    for (const [topicId, timer] of timers) {
      clearTimeout(timer);
      void persistSession(topicId);
    }
    timers.clear();
  }, [persistSession]);

  const loadSessionForTopic = useCallback(async (topicId: string) => {
    setTopicStates((prev) => ({
      ...prev,
      [topicId]: {
        ...(prev[topicId] ?? emptyTopicState()),
        sessionReady: false,
        sessionLoadFailed: false,
      },
    }));
    try {
      const raw = await api.invoke("chat:session:load", topicId) as { messages?: unknown[] };
      if (!Array.isArray(raw?.messages)) throw new Error("无效的会话历史");
      const session = normalizeChatSession(raw);
      const invalid = await collectInvalidAttachmentPaths(session.messages);
      setTopicStates((prev) => ({
        ...prev,
        [topicId]: {
          messages: session.messages,
          input: session.draftInput ?? "",
          selectedSkillIds: session.draftSelectedSkillIds ?? [],
          attachments: session.draftAttachments ?? [],
          streaming: false,
          requestId: null,
          sessionReady: true,
          invalidAttachmentPaths: invalid,
          lastPromptTokens: session.lastServerUsage?.promptTokens,
          lastCompletionTokens: session.lastServerUsage?.completionTokens,
          lastUsageMessageCount: session.lastServerUsage?.messageCount,
        },
      }));
    } catch {
      // A failed read must never authorize a flush of an empty session on tab switch.
      setTopicStates(prev => !prev[topicId] ? prev : ({
        ...prev,
        [topicId]: { ...prev[topicId], sessionReady: false, sessionLoadFailed: true },
      }));
    }
  }, []);

  // Only a successful catalog read can retire tabs, references or in-flight topic state.
  useEffect(() => {
    let latest = 0;
    const refreshTopicList = async (initial = false) => {
      const request = ++latest;
      try {
        const store = requireTopicCatalog(await api.invoke("chat:topics:list"));
        if (request !== latest) return;
        const sorted = store.topics.filter(isChatPageTopic).sort((a, b) => b.orderKey - a.orderKey);
        const remaining = new Set(sorted.map(topic => topic.id));
        if (!initial) {
          for (const id of pendingInserts.current.keys()) {
            if (!remaining.has(id)) pendingInserts.current.delete(id);
          }
          for (const [topicId, state] of Object.entries(topicStatesRef.current)) {
            if (remaining.has(topicId) || !state.requestId) continue;
            abortTopicStream(topicId, state.requestId);
            void api.invoke("agent:abort", { requestId: state.requestId });
          }
          setTopicStates(prev => {
            const next = { ...prev };
            for (const topicId of Object.keys(next)) {
              if (topicId && !remaining.has(topicId)) delete next[topicId];
            }
            return next;
          });
        }
        setTopics(sorted);
        const preferred = initial ? paneTopicIdRef.current : activeTopicIdRef.current;
        const draft = !initial && !preferred && topicStatesRef.current[""];
        const keepDraft = draft && (draft.resourceDraft || draft.input || draft.attachments.length || draft.selectedSkillIds?.length);
        const nextId = keepDraft ? null : preferred && remaining.has(preferred) ? preferred
          : remaining.has(store.activeId) ? store.activeId : (sorted.find(isAgentRailTopic)?.id ?? null);
        setActiveTopicId(nextId);
        // Keep a live draft or stream intact during refresh, including after a failed first read.
        if (nextId && (initial || !topicStatesRef.current[nextId])) await loadSessionForTopic(nextId);
        if (request === latest) setCatalogState("ready");
      } catch {
        // Let the editor render without treating a failed read as an empty catalog.
        if (request === latest) {
          setCatalogState(current => current === "loading" ? "unavailable" : current);
        }
      }
    };
    void refreshTopicList(true);
    const onChanged = () => { void refreshTopicList(); };
    window.addEventListener("chat:topics-changed", onChanged);
    return () => {
      latest++;
      window.removeEventListener("chat:topics-changed", onChanged);
    };
  }, [loadSessionForTopic]);

  const handleSelectTopic = useCallback(
    (topicId: string) => {
      if (topicId === activeTopicIdRef.current) return;
      const oldTopicId = activeTopicIdRef.current;
      if (oldTopicId) {
        flushSessionSave(oldTopicId);
      }
      activeTopicIdRef.current = topicId;
      setActiveTopicId(topicId);
      setEditingMsgId(null);
      const latest = topicStatesRef.current[topicId];
      if (latest && !latest.sessionLoadFailed) {
        // Hydrate React state from ref (may be ahead after background streaming).
        setTopicStates((prev) => ({ ...prev, [topicId]: latest }));
      } else {
        void loadSessionForTopic(topicId);
      }
    },
    [flushSessionSave, loadSessionForTopic],
  );

  const handleCreateTopic = useCallback(async (agentId?: string) => {
    if (chatTopicCreateInFlight) return chatTopicCreateInFlight;
    const pending = (async () => {
      const currentActive = activeTopicIdRef.current;
      if (currentActive) {
        flushSessionSave(currentActive);
      }
      const settings = getSettingsSnapshot();
      const agent = agentId
        ? findAgentById(settings.agents, agentId)
        : findAgentById(settings.agents, settings.activeChatAgentId) ??
          settings.agents[0];
      if (!agent) return null;
      // 给非当前 agent 建会话：切换选中，让新会话立即可见高亮
      if (agent.id !== settings.activeChatAgentId) {
        setSettings((prev: AppSettings) => ({
          ...prev,
          activeChatAgentId: agent.id,
        }));
      }
      const currentTopic = currentActive
        ? topicsRef.current.find((topic) => topic.id === currentActive)
        : null;
      const currentState = currentActive ? topicStatesRef.current[currentActive] : null;
      if (
        currentTopic
        && currentTopic.agentId === agent.id
        && !currentTopic.host
        && !currentTopic.terminalTabId
        && !(currentTopic.name || "").trim()
        && currentState?.sessionReady
        && !resourceSelection(currentState, resourceData(settings).pins[currentTopic.id]).selected
        && currentState.messages.length === 0
        && !currentState.input
        && !currentState.attachments.length
        && !currentState.selectedSkillIds?.length
        && !getReference(currentTopic.id)
        && !currentState.streaming
      ) {
        openCreatedChatTopic(currentTopic);
        return currentTopic.id;
      }
      try {
        const result = (await api.invoke("chat:topics:create", {
          name: "",
          agentId: agent.id,
          chatMode: agent.chatMode,
          ...(agent.knowledgeBaseIds.length > 0
            ? { knowledgeBaseIds: agent.knowledgeBaseIds }
            : {}),
        })) as { ok?: boolean; topic?: ChatTopic; error?: string };
        if (!result?.ok || !result.topic) {
          console.warn("Failed to create topic:", result?.error);
          return null;
        }
        const topic = result.topic;
        const draft = currentActive ? null : topicStatesRef.current[""];
        const { resourceDraft, pin } = changeResourceScope(draft?.resourceDraft, { kind: "created" }, topic.id);
        const nextState = {
          ...emptyTopicState(),
          sessionReady: true,
          input: draft?.input ?? "",
          attachments: draft?.attachments ?? [],
          selectedSkillIds: draft?.selectedSkillIds,
          resourceDraft,
        };
        if (pin) pinResource(topic.id, pin);
        const nextRef = { ...topicStatesRef.current, [topic.id]: nextState };
        if (!currentActive) delete nextRef[""];
        topicStatesRef.current = nextRef;
        activeTopicIdRef.current = topic.id;
        topicsRef.current = [...topicsRef.current, topic];
        setTopics((prev) => [...prev, topic]);
        setTopicStates((prev) => {
          const next = { ...prev, [topic.id]: nextState };
          if (!currentActive) delete next[""];
          return next;
        });
        setActiveTopicId(topic.id);
        openCreatedChatTopic(topic);
        window.dispatchEvent(new CustomEvent("chat:topics-changed"));
        return topic.id;
      } catch (e) {
        console.warn("Failed to create topic:", e);
        return null;
      }
    })();
    chatTopicCreateInFlight = pending;
    try {
      return await pending;
    } finally {
      if (chatTopicCreateInFlight === pending) chatTopicCreateInFlight = null;
    }
  }, [flushSessionSave]);

  const handleFork = useCallback(async (msgId: string) => {
    const topicId = activeTopicIdRef.current;
    const state = topicId ? topicStatesRef.current[topicId] : null;
    if (!topicId || !state?.sessionReady) {
      console.warn("Fork skipped: active topic not ready");
      return;
    }
    const idx = state.messages.findIndex((m) => m.id === msgId);
    if (idx === -1) {
      console.warn("Fork skipped: message not found");
      return;
    }
    const forkMessages = state.messages.slice(0, idx + 1);
    try {
      const result = (await api.invoke("chat:topics:fork", {
        sourceTopicId: topicId,
        uptoMessageId: msgId,
        messages: forkMessages,
      })) as { ok?: boolean; topic?: ChatTopic; error?: string };
      if (!result?.ok || !result.topic) {
        console.warn("Failed to fork topic:", result?.error);
        return;
      }
      const topic = result.topic;
      setTopics((prev) => [...prev, topic]);
      // 不直接灌内存 forkMessages：主进程已把 toolResultRef 改写为新话题前缀，
      // 从磁盘读回才能拿到改写后的消息；否则首次 persistSession 会把源前缀
      // ref 写回磁盘，删源话题后 fork 丢失完整工具结果。
      await loadSessionForTopic(topic.id);
      setActiveTopicId(topic.id);
      setEditingMsgId(null);
      window.dispatchEvent(new CustomEvent("chat:topics-changed"));
    } catch (e) {
      console.warn("Failed to fork topic:", e);
    }
  }, [loadSessionForTopic]);

  const ensureDraftTopicState = useCallback(() => {
    if (topicStatesRef.current[""]) return;
    const draft = { ...emptyTopicState(), sessionReady: true };
    topicStatesRef.current = { ...topicStatesRef.current, "": draft };
    setTopicStates((prev) => (prev[""] ? prev : { ...prev, "": draft }));
  }, []);

  useEffect(() => {
    if (!topicsLoaded || activeTopicId) return;
    ensureDraftTopicState();
  }, [topicsLoaded, activeTopicId, ensureDraftTopicState]);

  const handleDeleteTopic = useCallback(
    async (topicId: string) => {
      const state = topicStatesRef.current[topicId];
      if (state?.requestId) {
        abortTopicStream(topicId, state.requestId);
        void api.invoke("agent:abort", { requestId: state.requestId });
      }

      const result = (await api.invoke("chat:topics:delete", topicId)) as {
        ok: boolean;
        activeId: string | null;
        autoCreated?: ChatTopic | null;
      };
      if (!result.ok) return;
      if (resourceData(getSettingsSnapshot()).pins[topicId]) pinResource(topicId);
      void api.invoke("browser:ui", { action: "discard", topicId });

      setTopicStates((prev) => {
        const next = { ...prev };
        delete next[topicId];
        return next;
      });

      const replacement = result.autoCreated;
      setTopics((prev) => {
        const filtered = prev.filter((t) => t.id !== topicId);
        return replacement ? [...filtered, replacement] : filtered;
      });

      const nextActiveId = result.activeId;
      if (nextActiveId) {
        if (nextActiveId !== activeTopicIdRef.current) {
          setActiveTopicId(nextActiveId);
          if (!topicStatesRef.current[nextActiveId]) {
            await loadSessionForTopic(nextActiveId);
          }
        }
      } else {
        const deletedAgentId = topicsRef.current.find((topic) => topic.id === topicId)?.agentId;
        if (deletedAgentId) {
          setSettings((prev: AppSettings) => ({
            ...prev,
            activeChatAgentId: deletedAgentId,
          }));
        }
        activeTopicIdRef.current = null;
        setActiveTopicId(null);
        ensureDraftTopicState();
      }
      window.dispatchEvent(new CustomEvent("chat:topics-changed"));
    },
    [ensureDraftTopicState, loadSessionForTopic],
  );

  useEffect(() => {
    const onBeforeUnload = () => {
      flushAllSessionSaves();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      flushAllSessionSaves();
    };
  }, [flushAllSessionSaves]);

  useEffect(() => {
    if (owner) notifyLive2DScene("chatOpen");
  }, [owner]);

  const setActiveInput = useCallback(
    (value: string) => {
      const topicId = activeTopicIdRef.current;
      if (!topicId) {
        ensureDraftTopicState();
        patchTopicState("", (state) => ({ ...state, input: value }), { forceReact: true });
        return;
      }
      patchTopicState(topicId, (state) => ({ ...state, input: value }));
      scheduleTopicSave(topicId);
    },
    [ensureDraftTopicState, patchTopicState, scheduleTopicSave],
  );

  const setActiveAttachments = useCallback(
    (value: ChatAttachment[]) => {
      const topicId = activeTopicIdRef.current;
      if (!topicId) {
        ensureDraftTopicState();
        patchTopicState("", (state) => ({ ...state, attachments: value }), { forceReact: true });
        return;
      }
      patchTopicState(topicId, (state) => ({ ...state, attachments: value }));
      scheduleTopicSave(topicId);
    },
    [ensureDraftTopicState, patchTopicState, scheduleTopicSave],
  );

  useEffect(() => {
    return api.onChatPrefill((payload) => {
      const topicId = activeTopicIdRef.current ?? "";
      if (!topicId) ensureDraftTopicState();
      const p =
        typeof payload === "string"
          ? { text: payload, autoSend: false }
          : payload;
      setTopicStates((prev) => {
        const state = prev[topicId] ?? emptyTopicState();
        const next = {
          ...state,
          input: typeof p.text === "string" ? p.text : state.input,
          attachments: p.attachments?.length
            ? p.attachments
            : state.attachments,
        };
        // Mirror into the ref: prefill can arrive mid-stream, and stream
        // patches rebuild React state from the ref — a state-only write
        // would be dropped on the next patch.
        topicStatesRef.current = {
          ...topicStatesRef.current,
          [topicId]: next,
        };
        return { ...prev, [topicId]: next };
      });
      if (p.autoSend && p.text?.trim()) {
        setTimeout(() => handleSendRef.current(p.text), 0);
      } else if (typeof p.text === "string" && p.text.trim()) {
        setInputFocusSignal((n) => n + 1);
      }
    });
  }, [ensureDraftTopicState]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = (await api.invoke(
          "agent:skills:scan",
        )) as AgentSkillDescriptor[];
        if (!cancelled) setSkills(list);
      } catch {
        /* no skills */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 智能体会话：流事件路由 / chunk 合帧 / 工具行 upsert / citations 全部走共享 hook。
  const { attachManually, submitRequest } = useAgentChatSession({
    patchState: (topicId, updater) => patchTopicState(topicId, (state) => ({ ...state, ...updater(state) })),
    events: {
      onPersist: (topicId) => flushSessionSave(topicId),
      onToolEvent: (topicId) => scheduleTopicSave(topicId),
      onMaxTurnsReached: (topicId) =>
        setMaxTurnsPendingTopics((prev) => new Set([...prev, topicId])),
      onAborted: (topicId) => {
        if (topicId === activeTopicIdRef.current)
          notifyLive2DScene("replyError");
      },
      onCompactSettled: (topicId, aborted) => {
        if (!aborted && topicId === activeTopicIdRef.current)
          notifyLive2DScene("replyDone");
      },
      onDone: (topicId) => {
        if (topicId !== activeTopicIdRef.current) return;
        const list = topicStatesRef.current[topicId]?.messages ?? [];
        const assistantIdx = findLastAssistantReplyIndex(list);
        const assistantText =
          assistantIdx >= 0 && !list[assistantIdx].error
            ? list[assistantIdx].content
            : undefined;
        notifyLive2DScene("replyDone", assistantText);
      },
      onError: (topicId) => {
        if (topicId === activeTopicIdRef.current)
          notifyLive2DScene("replyError");
      },
      onToolRunning: (topicId) => {
        if (topicId === activeTopicIdRef.current)
          notifyLive2DScene("toolRunning");
      },
    },
  });

  useEffect(() => {
    if (!activeTopicId || !activeSessionReady) return;

    void (async () => {
      const result = await attachManually(activeTopicId, activeTopicId, (attached) => {
        if (attached.attached && attached.status === "streaming" && attached.requestId) {
          patchTopicState(activeTopicId, (state) =>
            attachLiveRequest(state, attached.requestId!, attached.taskAuto), { forceReact: true });
        }
      });
      if (
        result.attached &&
        result.status === "streaming" &&
        result.requestId
      ) {
        syncStreamingFlag(activeTopicId, true);
      }
    })();

    return () => {
      detachTopicStream(activeTopicId);
    };
    // attachManually / patchTopicState / syncStreamingFlag 恒稳定。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTopicId, activeSessionReady]);

  useEffect(() => {
    if (!activeTopicId || !activeSessionReady || !activeTopic) return;
    return registerChatTarget(activeTopicId, link => {
      const list = messageListRef.current;
      const el = list?.getContainer();
      if (!list || !el?.clientHeight || getComputedStyle(el).visibility !== "visible") return "pending";
      if ("messageId" in link) return list.revealMessage(link.messageId);
      if (link.tabId !== activeTopic.terminalTabId) return "missing";
      return list.revealTool(link.tool);
    });
  }, [activeTopicId, activeTopic, activeSessionReady]);

  // Switching topics returns to that conversation's bottom.
  useEffect(() => {
    if (!locatingTopic(activeTopicId)) scrollToBottom();
  }, [activeTopicId, scrollToBottom]);

  /** Session-level chat mode: persisted on the topic. */
  const handleChatModeChange = useCallback(async (mode: ChatMode) => {
    const topicId = activeTopicIdRef.current ?? await handleCreateTopic();
    if (!topicId || !await saveChatMode(topicId, mode)) {
      error("权限模式切换失败，请核对当前模式后重试。");
      return;
    }
    setTopics((prev) =>
      prev.map((t) => (t.id === topicId ? { ...t, chatMode: mode } : t)),
    );
  }, [handleCreateTopic]);

  const handleReasoningEffortChange = useCallback((value: ReasoningEffort) => {
    const current = getSettingsSnapshot();
    const agentId =
      topicsRef.current.find((t) => t.id === activeTopicIdRef.current)
        ?.agentId ?? current.activeChatAgentId;
    persistSettingsWithAlert(
      updateAgentInSettings(current, agentId, { reasoningEffort: value }),
    );
  }, []);

  const handleSelectAgent = useCallback((agentId: string) => {
    const latest = [...topicsRef.current]
      .filter((t) => t.agentId === agentId && isAgentRailTopic(t))
      .sort((a, b) => b.orderKey - a.orderKey)[0];
    setSettings((prev: AppSettings) => ({
      ...prev,
      activeChatAgentId: agentId,
    }));
    if (!latest) {
      const current = activeTopicIdRef.current;
      if (current) flushSessionSave(current);
      const draft = { ...emptyTopicState(), sessionReady: true };
      topicStatesRef.current = { ...topicStatesRef.current, "": draft };
      setTopicStates((prev) => ({ ...prev, "": draft }));
      activeTopicIdRef.current = null;
      setActiveTopicId(null);
      setEditingMsgId(null);
      return;
    }
    handleSelectTopic(latest.id);
  }, [ensureDraftTopicState, flushSessionSave, handleSelectTopic]);

  const handleDuplicateAgent = useCallback((agent: AgentConfig) => {
    const current = getSettingsSnapshot();
    const copy: AgentConfig = {
      ...agent,
      id:
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `agent-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      builtinRole: undefined,
      name: `${agent.name}副本`,
    };
    persistSettingsWithAlert(appendAgentToSettings(current, copy));
    setEditingAgentId(copy.id);
  }, []);

  const handleDeleteAgent = useCallback(
    async (agent: AgentConfig) => {
      if (agent.id === PERSONAL_ASSISTANT_ID) return;
      const doomed = topicsRef.current.filter((t) => t.agentId === agent.id && isAgentRailTopic(t));
      for (const t of doomed) {
        await handleDeleteTopic(t.id);
      }
      const current = getSettingsSnapshot();
      persistSettingsWithAlert(removeAgentFromSettings(current, agent.id));
    },
    [handleDeleteTopic],
  );

  const {
    submittingApprovalId,
    handleApproveTool,
    handleDenyTool,
    handleAllowForTask,
    submitToolAnswer,
  } = useToolApproval(activeTopicId, activeState.requestId);

  const slashCommands = useMemo(
    () => [...getBuiltinCommands(), ...buildSkillCommands(skills, topicAgent?.enabledSkillIds)],
    [skills, topicAgent?.enabledSkillIds],
  );

  const loadAttachmentPayloads = useCallback(
    async (files: ChatAttachment[]) => {
      const textFiles: { name: string; text: string }[] = [];
      const images: { name: string; dataUrl: string }[] = [];

      for (const file of files) {
        const data = (await api.invoke("file:read", file)) as {
          kind: string;
          text?: string;
          dataUrl?: string;
          name: string;
        };
        if (data.kind === "image" && data.dataUrl) {
          images.push({ name: data.name, dataUrl: data.dataUrl });
        } else if (data.kind === "text" && data.text != null) {
          textFiles.push({ name: data.name, text: data.text });
        } else {
          throw new Error(`不支持的文件类型：${file.name}`);
        }
      }

      return { textFiles, images };
    },
    [],
  );

  const [diagnosisDrafts, setDiagnosisDrafts] = useState<Record<string, DiagnosisInput & { question: string }>>({});
  const draft = activeTopicId ? diagnosisDrafts[activeTopicId] : undefined;
  const staleDraft = draft && draft.sessionId !== activeSession;
  const reference = useSyncExternalStore(subscribeReferences, () => getReference(activeTopicId));
  const staleReference = reference && (reference.agentId !== topicAgent?.id ||
    reference.tabId !== activeTopic?.terminalTabId || reference.sessionId !== activeSession);

  useEffect(() => {
    if (owner && catalogState === "ready") pruneReferences(topics);
  }, [owner, topics, catalogState]);

  useEffect(() => {
    if (!isActive || !activeTopicId || !activeSessionReady) return;
    return referenceChannel.listen(activeTopicId, async (task) => {
      const check = () => {
        assertReferenceTarget(task);
        const state = topicStatesRef.current[task.topicId];
        if (task.topicId !== activeTopicIdRef.current || !state?.sessionReady ||
          !findAgentById(getSettingsSnapshot().agents, task.agentId)) throw Error("目标对话或智能体已变化");
        if (task.returnTo && (task.returnTo.topicId !== task.topicId || task.returnTo.agentId !== task.agentId ||
          !state.messages.some(m => m.id === task.returnTo?.messageId && m.role === "assistant" && !m.type))) {
          throw Error("原消息已删除，请手动选择引用目标");
        }
        if (state.streaming || agentSendLockRef.current.has(task.topicId) || hasPending ||
          getPendingInteractions(state.messages).length) throw Error("请先结束目标对话的当前任务");
        if (draft || editingMsgId || state.attachments.length) throw Error("请先处理目标对话中的附件或编辑内容");
        return state;
      };
      check();
      const old = getReference(task.topicId);
      if (old && !await confirm({title:"替换引用？", content:"保留已填写的问题，替换引用内容。", okText:"替换"})) return;
      await checkReferenceTerminal(task);
      const state = check();
      if (getReference(task.topicId) !== old) throw Error("引用已变化，请重新选择");
      const prompt = task.returnTo ? "请结合执行结果继续分析。" : task.tabId ? "请结合当前终端分析引用内容，先给出建议，不修改系统。" : "请整理引用内容，提取关键结论。";
      putReference({...task, prompt:state.input ? undefined : prompt});
      setInputFocusSignal(n => n + 1);
    });
  }, [isActive, activeTopicId, activeSessionReady, hasPending, draft, editingMsgId, confirm]);
  const forgetDiagnosis = useCallback((task: DiagnosisInput) => {
    setDiagnosisDrafts((prev) => {
      if (prev[task.topicId]?.diagnosis?.evidenceId !== task.diagnosis?.evidenceId) return prev;
      const next = { ...prev };
      delete next[task.topicId];
      return next;
    });
  }, []);
  const diagnosisTarget = messages.findLast((message) => message.role === "user" || message.type === "clear")?.diagnosisTarget;
  const lastTurn = messages.findLast(message => message.role === "user" || message.type === "clear")?.diagnosisTurn;
  const verificationId = lastTurn?.verification?.id ?? lastTurn?.verificationId;
  const lastTurnId = lastTurn?.requestId;
  const saveVerification = useCallback((value: Verification) => {
    if (!activeTopicId || !lastTurnId) return;
    patchTopicState(activeTopicId, state => ({
      ...state,
      messages: state.messages.map(m => m.diagnosisTurn?.requestId === lastTurnId
        ? { ...m, diagnosisTurn: { ...m.diagnosisTurn, verification: { ...value, candidates: [] },
              history: [...(m.diagnosisTurn.history ?? []), ...(m.diagnosisTurn.verification && m.diagnosisTurn.verification.id !== value.id ?
                [m.diagnosisTurn.verification] : [])].slice(-9) } } : m),
    }), { forceReact: true });
    scheduleTopicSave(activeTopicId);
  }, [activeTopicId, lastTurnId, patchTopicState, scheduleTopicSave]);
  const submitTerminalDiagnosis = useCallback(async (task: DiagnosisInput) => {
    const { topicId, sessionId, tabId, label, diagnosis, diagnosisFollowUp, verificationId, planAttempt } = task;
    const state = topicStatesRef.current[topicId];
    if (!state?.sessionReady || state.streaming || agentSendLockRef.current.has(topicId) || hasPending) {
      throw new Error("请等当前任务结束并处理待发消息后重试");
    }
    agentSendLockRef.current.add(topicId);
    try {
      await flushSettingsSave();
      const settings = getSettingsSnapshot();
      const topic = topicsRef.current.find((t) => t.id === topicId);
      if (topic?.terminalTabId !== tabId || activeTopicIdRef.current !== topicId) throw new Error("绑定对话已切换");
      const agent = findAgentById(settings.agents, topic.agentId);
      const apiConfig = agent && getChatApiConfig(settings, agent);
      if (!agent || !apiConfig?.apiHost || !apiConfig.modelName) {
        if (agent) requestEditAgent(agent.id);
        throw new Error("请先为当前智能体配置模型");
      }
      if ((planAttempt || verificationId) && (document.hidden ||
          (topic.chatMode ?? agent.chatMode) === "plan")) throw new Error("当前终端不可执行，请重新核对模式");
      assertDiagnosisTarget(task);
      const result = await submitRequest({
        request: { topicId, apiConfig, agentConfig: { ...agent, chatMode: topic.chatMode ?? agent.chatMode },
          terminalSessionId: sessionId, terminalContextEnabled: task.fileReference || (!!diagnosisFollowUp && !planAttempt), diagnosis, diagnosisFollowUp, verificationId, planAttempt },
        input: { kind: "message", text: label, rawText: label, resend: false },
        submitted: state,
        read: () => topicStatesRef.current[topicId],
        patch: (update) => patchTopicState(topicId, update, { forceReact: true }),
        onStart: scrollToBottom,
      });
      if (result.status !== "accepted") throw new Error(result.status === "rejected" ? result.error : "当前对话已变化");
      if (diagnosis || task.fileReference) forgetDiagnosis(task);
      scheduleTopicSave(topicId);
    } finally {
      agentSendLockRef.current.delete(topicId);
    }
  }, [hasPending, forgetDiagnosis, patchTopicState, scheduleTopicSave, submitRequest, scrollToBottom]);

  useEffect(() => {
    if (!owner || !activeTopicId || !activeSessionReady) return;
    return terminalFollowUps.listen(activeTopicId, async (task) => {
      if (task.topicId !== activeTopicIdRef.current || diagnosisDrafts[task.topicId] || getReference(task.topicId)) {
        throw Error("请先处理绑定对话中的草稿或引用");
      }
      patchTopicState(task.topicId, state => ({
        ...state,
        input: [state.input, task.question].filter(Boolean).join("\n"),
        selectedSkillIds: task.skillId ? [...new Set([...(state.selectedSkillIds ?? []), task.skillId])] : state.selectedSkillIds,
      }));
      scheduleTopicSave(task.topicId);
      setInputFocusSignal(n => n + 1);
    });
  }, [owner, activeTopicId, activeSessionReady, diagnosisDrafts, patchTopicState, scheduleTopicSave]);

  useEffect(() => {
    if (!owner || !activeTopicId || !activeSessionReady) return;
    return listenForDiagnosis(activeTopicId, async (task) => {
      assertDiagnosisTarget(task);
      if (getReference(task.topicId)) throw Error("请先处理对话中的引用");
      if (task.topicId !== activeTopicIdRef.current) throw new Error("绑定对话已切换");
      const session = topicStatesRef.current[task.topicId];
      if (session?.streaming || agentSendLockRef.current.has(task.topicId)) throw new Error("当前任务进行中，请结束后再排障");
      const old = diagnosisDrafts[task.topicId];
      if (old && (task.fileReference || old.fileReference)) throw new Error("请先处理已有附件");
      if (old && old.diagnosis?.evidenceId !== task.diagnosis?.evidenceId) {
        const replace = await confirm({ title: "替换排障附件？", content: "保留已填写的问题，换成这次选择的证据。", okText: "替换附件" });
        if (!replace) throw new Error("已保留原草稿");
        assertDiagnosisTarget(task);
        if (old.diagnosis) void api.invoke("terminal:diagnosis:prepare", { topicId: old.topicId, tabId: old.tabId,
          sessionId: old.sessionId, cancel: old.diagnosis.evidenceId }).catch(() => {});
      }
      setDiagnosisDrafts((prev) => ({
        ...prev,
        [task.topicId]: { ...task, question: prev[task.topicId]?.question ?? task.question ?? "请分析问题原因，并给出排查建议。" },
      }));
      setInputFocusSignal((n) => n + 1);
    });
  }, [owner, activeTopicId, activeSessionReady, diagnosisDrafts, confirm]);

  // Bind before settings or attachment I/O. A later login must never inherit a send.
  const pinSession = useCallback((id: string) => {
    const tab = topicsRef.current.find(t => t.id === id)?.terminalTabId;
    const session = getTerminalSessionId(tab);
    return { session, valid: () => {
      const current = topicsRef.current.find(t => t.id === id)?.terminalTabId;
      return tab === current && (!tab || (!!session && getTerminalSessionId(tab) === session));
    }};
  }, []);
  const handleContinue = useCallback(
    async (topicId: string) => {
      setMaxTurnsPendingTopics((prev) => {
        const next = new Set(prev);
        next.delete(topicId);
        return next;
      });

      const pinned = pinSession(topicId);
      if (!pinned.valid()) { warning("终端已断开，请重新连接后再发送"); return; }
      const state = topicStatesRef.current[topicId];
      if (!state || state.streaming) return;
      if (agentSendLockRef.current.has(topicId)) return;
      agentSendLockRef.current.add(topicId);

      try {
        await flushSettingsSave();
        const settings = getSettingsSnapshot();
        const topic = topicsRef.current.find((t) => t.id === topicId);
        const agent = topic && findAgentById(settings.agents, topic.agentId);
        if (!agent) return warning("对话或智能体已删除，请重新选择");
        const apiConfig = getChatApiConfig(settings, agent);
        if (!apiConfig?.apiHost || !apiConfig.modelName) return;
        const { source: last, resourceTarget, terminalSessionId } = resourceForRequest(
          state, { kind: "continue" }, pinned.session,
        );
        if (last?.referenceTurn?.limited) {
          try {
            await checkReferenceResume({ topicId, agentId: agent.id, tabId: topic?.terminalTabId, sessionId: terminalSessionId },
              last.referenceTurn.sessionId);
          } catch (e) { warning((e as Error).message); return; }
        }
        if (!pinned.valid()) {
          warning("终端已断开，请重新连接后再发送");
          return;
        }

        const result = await submitRequest({
          request: {
            topicId,
            apiConfig,
            resourceTarget,
            agentConfig: { ...agent, chatMode: topic?.chatMode ?? agent.chatMode },
            knowledgeBaseIds: resolveKnowledgeBaseIds(topic?.knowledgeBaseIds, agent.knowledgeBaseIds),
            ...(terminalSessionId ? { terminalSessionId, terminalContextEnabled: true } : {}),
          },
          input: { kind: "continue" },
          submitted: state,
          read: () => topicStatesRef.current[topicId],
          patch: (update) => patchTopicState(topicId, update, { forceReact: true }),
          failure: "record",
          onStart: () => {
            scrollToBottom();
            notifyLive2DScene("thinking");
          },
        });
        if (result.status === "rejected") {
          notifyLive2DScene("replyError");
          flushSessionSave(topicId);
        }
      } finally {
        agentSendLockRef.current.delete(topicId);
      }
    },
    [flushSessionSave, patchTopicState, pinSession, scrollToBottom, submitRequest],
  );

  const handleSend = useCallback(
    async (overrideText?: string, options?: SendResendOptions) => {
      let topicId = activeTopicIdRef.current;
      if (!topicId) {
        topicId = await handleCreateTopic();
        if (!topicId) return;
      }
      const pinned = pinSession(topicId);
      if (!pinned.valid()) { warning("终端已断开，请重新连接后再发送"); return; }
      const state = topicStatesRef.current[topicId];
      if (!state?.sessionReady) return;
      if (agentSendLockRef.current.has(topicId)) return;
      const ref = overrideText === undefined ? getReference(topicId) : undefined;
      if (ref && (state.streaming || hasPending || getPendingInteractions(state.messages).length)) {
        warning("请先结束当前任务，再发送引用");
        return;
      }
      if (state.streaming) {
        if (resourceSelection(state).target) {
          warning("请等待当前指定对象的任务完成后再发送");
          return;
        }
        if (state.messages.findLast((message) => message.role === "user")?.diagnosisTarget) {
          warning("排障期间请等待当前回复结束");
          return;
        }
        if (overrideText !== undefined || !state.requestId || (!state.input.trim() && !state.attachments.length)) return;
        agentSendLockRef.current.add(topicId);
        try {
          if (state.selectedSkillIds?.length) { warning('执行中补充暂不支持切换技能，请先移除技能选择。'); return; }
          const payloads = await loadAttachmentPayloads(state.attachments);
          const apiMessage = buildAgentApiMessages([], state.input.trim(), payloads).at(-1)!;
          if (!pinned.valid()) { warning("终端已切换，请核对后重新发送"); return; }
          const queued = await agentInputs.enqueue(state.requestId, { message: {
            id: genSessionId(), role: 'user', content: state.input.trim(), attachments: state.attachments, timestamp: Date.now(),
          }, apiMessage });
          if (!queued) {
            if (pinned.session?.startsWith("ssh_")) warning("请求已结束，请核对终端后重新发送");
            else setTimeout(() => handleSendRef.current(), 0);
            return;
          }
          patchTopicState(topicId, (live) => ({ ...live,
            input: live.input === state.input ? '' : live.input,
            attachments: live.attachments === state.attachments ? [] : live.attachments,
          }));
          scheduleTopicSave(topicId);
          scrollToBottom();
        } catch (e) { warning(`补充发送失败：${String(e)}`); }
        finally { agentSendLockRef.current.delete(topicId); }
        return;
      }

      const isResend = overrideText !== undefined;
      const sendAttachments = isResend
        ? (options?.resendAttachments ?? [])
        : state.attachments;

      const text = (overrideText ?? (state.input || ref?.prompt || "")).trim();
      if (!text && sendAttachments.length === 0) return;

      const isCompactRequest = overrideText === COMPACT_PROMPT;

      const invocation = prepareSkillInvocation(text,
        isResend ? (options?.selectedSkillIds || []) : (state.selectedSkillIds || []),
        skills.map((s) => s.id));
      if (!isCompactRequest && invocation.selectedSkillIds.length && !hasReferenceTask(invocation.rawText, invocation.selectedSkillIds)) {
        warning("请输入要使用技能完成的任务。");
        return;
      }
      const { source: previous, resourceTarget, terminalSessionId } = resourceForRequest(
        state,
        isCompactRequest ? { kind: "compact" } : {
          kind: "message", pin: resourceData(getSettingsSnapshot()).pins[topicId], rewindMessageId: options?.resendMessageId,
        },
        pinned.session,
      );
      if (resourceTarget?.kind === "terminal" && (!resourceTarget.sessionId || getTerminalSessionId(resourceTarget.id) !== resourceTarget.sessionId)) {
        warning("终端已断开或会话已切换，请重新选择");
        return;
      }
      if (!isCompactRequest && !overrideText) {
        const parsed = parseSlashCommand(text);
        if (parsed?.command === "clear") {
          handleClearContextRef.current();
          const tid = activeTopicIdRef.current;
          if (tid) {
            setTopicStates((prev) => ({
              ...prev,
              [tid]: { ...(prev[tid] ?? emptyTopicState()), input: "" },
            }));
          }
          return;
        }
      }

      agentSendLockRef.current.add(topicId);
      try {
        // Always resolve from the latest store snapshot.
        await flushSettingsSave();
        const settings = getSettingsSnapshot();
        const topic = topicsRef.current.find((t) => t.id === topicId);
        const agent = topic && findAgentById(settings.agents, topic.agentId);
        if (!agent) return warning("对话或智能体已删除，请重新选择");
        const apiConfig = getChatApiConfig(settings, agent);

        {
          const guidance = getAgentBackendGuidance(settings, agent);
          if (!guidance && (!apiConfig?.apiHost || !apiConfig.modelName)) {
            // apiConfig missing falls through to same inline error path
          }
          const configError = guidance ?? (!apiConfig?.apiHost || !apiConfig.modelName
            ? "智能体尚未配置后端 Provider 或模型，请在智能体设置中完成配置。"
            : null);
          if (configError) {
            // Inject the error directly into the conversation so the user
            // can see it in context and click "修改模型设置".
            const errorMsgId = genSessionId();
            patchTopicState(topicId, (s) => ({
              ...s,
              messages: [
                ...s.messages,
                {
                  id: errorMsgId,
                  role: "assistant" as const,
                  content: configError,
                  error: true,
                  errorKind: "model_config" as const,
                  timestamp: Date.now(),
                },
              ],
            }));
            return;
          }
        }

        if (!apiConfig?.apiHost || !apiConfig.modelName) {
          // already handled above — this branch is dead but keeps type-safety
          return;
        }

        let files: Parameters<typeof buildAgentApiMessages>[2] | undefined;
        try {
          if (sendAttachments.length > 0) files = await loadAttachmentPayloads(sendAttachments);
        } catch (e) {
          error(e instanceof Error ? e.message : "读取附件失败");
          return;
        }

        if (previous?.reference?.source?.kind === "message" && previous.reference.source.surface === "desktop") {
          try {
            await checkReferenceResume({ topicId, agentId: agent.id, tabId: topic?.terminalTabId, sessionId: pinned.session },
              previous.referenceTurn?.sessionId);
          } catch (e) { warning((e as Error).message); return; }
        }
        if (ref) {
          try {
            await checkReferenceTerminal(ref);
            assertReferenceTarget(ref);
            if (agent.id !== ref.agentId || activeTopicIdRef.current !== topicId || getReference(topicId) !== ref ||
              topicStatesRef.current[topicId]?.input !== state.input) throw Error("对话或草稿已变化，请重新确认");
          } catch (e) { warning((e as Error).message); return; }
        }
        if (!pinned.valid()) {
          warning("终端尚未就绪或已断开，请稍后再发送");
          return;
        }

        const result = await submitRequest({
          request: {
            topicId,
            apiConfig,
            resourceTarget,
            agentConfig: { ...agent, chatMode: topic?.chatMode ?? agent.chatMode },
            selectedSkillIds: invocation.selectedSkillIds,
            knowledgeBaseIds: resolveKnowledgeBaseIds(topic?.knowledgeBaseIds, agent.knowledgeBaseIds),
            ...(terminalSessionId ? { terminalSessionId, terminalContextEnabled: true } : {}),
          },
          input: isCompactRequest ? { kind: "compact" } : {
            kind: "message",
            text: invocation.text,
            rawText: invocation.rawText,
            reference: ref ?? previous?.reference,
            attachments: sendAttachments,
            files,
            rewindMessageId: options?.resendMessageId,
            resend: isResend,
          },
          submitted: state,
          read: () => topicStatesRef.current[topicId],
          patch: (update) => patchTopicState(topicId, update, { forceReact: true }),
          onStart: () => {
            scrollToBottom();
            notifyLive2DScene("userSend");
          },
        });
        if (result.status === "stale") return;
        scheduleTopicSave(topicId);
        if (result.status === "rejected") {
          warning(result.error);
          return;
        }
        if (ref) removeReference(ref);
        if (state.messages.length === 0 && !resourceData(settings).pins[topicId]) {
          const autoTitle = generateTopicTitle(text);
          void api.invoke("chat:topics:rename", { topicId, name: autoTitle }).then(() => {
            if (topic?.terminalTabId) window.dispatchEvent(new CustomEvent("chat:topics-changed"));
            setTopics((prev) => prev.map((t) => t.id === topicId
              ? { ...t, name: autoTitle, updatedAt: Date.now() }
              : t));
          });
        }
        setSidebarCollapsed(false);
      } finally {
        agentSendLockRef.current.delete(topicId);
      }
    },
    [
      skills,
      hasPending,
      pinSession,
      agentInputs,
      patchTopicState,
      loadAttachmentPayloads,
      scheduleTopicSave,
      scrollToBottom,
      submitRequest,
      handleCreateTopic,
    ],
  );

  useEffect(() => {
    handleSendRef.current = (text?: string, options?: SendResendOptions) => {
      void handleSend(text, options);
    };
  }, [handleSend]);

  // Only the owning pane can accept the initial message, once its session has
  // loaded. Do not send to whichever chat happens to be active after SSH login.
  const acceptedMessage = useRef<WorkbenchMessage | null>(null);
  useEffect(() => {
    const message = workbenchMessage;
    if (!message || message === acceptedMessage.current || !owner) return;
    if (getWorkspaceTabs().activeTabId !== "chat:" + message.topicId) {
      consumeWorkbenchMessage?.(null);
      return;
    }
    if (!activeSessionReady || activeTopicId !== message.topicId || !activeTopic ||
        activeTopic.terminalTabId !== message.tabId) return;
    acceptedMessage.current = message;
    consumeWorkbenchMessage?.(null);
    const { topicId, text, attachments, tabId } = message;
    patchTopicState(topicId, state => ({ ...state, input: text, attachments }));
    scheduleTopicSave(topicId);
    void (async () => {
      const session = tabId ? await waitForTerminalSession(tabId) : undefined;
      const state = topicStatesRef.current[topicId];
      if (activeTopicIdRef.current !== topicId || getWorkspaceTabs().activeTabId !== "chat:" + topicId ||
          !state || state.input !== text || state.attachments !== attachments || state.streaming) return;
      if (tabId && (!session || getTerminalSessionId(tabId) !== session)) {
        warning("终端尚未连接，消息已保留在输入框中");
        return;
      }
      handleSendRef.current();
    })();
  }, [workbenchMessage, owner, activeSessionReady, activeTopicId, activeTopic, consumeWorkbenchMessage, patchTopicState, scheduleTopicSave]);

  useEffect(() => api.onBrowserResume?.((task) => {
    if (!topicsRef.current.some((topic) => topic.id === task.topicId)) return;
    void (async () => {
      if (!topicStatesRef.current[task.topicId]?.sessionReady) await loadSessionForTopic(task.topicId);
      setActiveTopicId(task.topicId);
      setBrowserResume(task);
    })();
  }), [loadSessionForTopic]);

  useEffect(() => {
    if (!browserResume || activeTopicId !== browserResume.topicId || !activeState.sessionReady || streaming) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setBrowserResume(null);
      void api.invoke("browser:ui", { action: "discard", topicId: browserResume.topicId });
      handleSendRef.current(`继续之前的浏览器任务。用户已手动接管过页面，请先用 browser_tabs 确认标签页，再重新读取标签页 ${browserResume.tabId} 的快照，根据当前页面继续；不要重放之前的提交动作。`);
    });
    return () => { cancelled = true; };
  }, [browserResume, activeTopicId, activeState.sessionReady, streaming]);

  const handleStop = useCallback(() => {
    const topicId = activeTopicIdRef.current;
    if (!topicId) return;
    const state = topicStatesRef.current[topicId];
    if (!state?.requestId) return;
    abortTopicStream(topicId, state.requestId);
    void api.invoke("agent:abort", { requestId: state.requestId });
  }, []);

  const handleCancelTool = useCallback((toolCallId: string) => {
    void api.invoke("agent:tool:cancel", { toolCallId });
  }, []);

  const handleClearContext = useCallback(() => {
    const topicId = activeTopicIdRef.current;
    if (!topicId) return;
    const state = topicStatesRef.current[topicId];
    if (!state || state.streaming || state.messages.length === 0) return;

    setTopicStates((prev) => {
      const s = prev[topicId] ?? emptyTopicState();
      return {
        ...prev,
        [topicId]: { ...s, ...toggleClearMarker(s) },
      };
    });
    scheduleTopicSave(topicId);
    scrollToBottom();
  }, [scheduleTopicSave, scrollToBottom]);

  useEffect(() => {
    handleClearContextRef.current = handleClearContext;
  }, [handleClearContext]);

  const handleSlashCommand = useCallback(
    (cmd: SlashCommand) => {
      if (cmd.group === "builtin" && cmd.id === "clear") {
        setActiveInput("");
        handleClearContext();
        return;
      }
      if (cmd.group === "builtin" && cmd.id === "compact") {
        setActiveInput("");
        void handleSend(COMPACT_PROMPT);
        return;
      }
    },
    [handleSend, setActiveInput, handleClearContext],
  );

  const handleClearMessages = useCallback(async () => {
    const topicId = activeTopicIdRef.current;
    if (!topicId) return;
    const state = topicStatesRef.current[topicId];
    if (!state || state.streaming || state.messages.length === 0) return;
    const ok = await confirm({
      title: "清空消息",
      okText: "清空",
      content: "确定清空所有消息吗？",
    });
    if (!ok) return;
    await api.invoke('ai:stream_inputs_clear', { topicId });
    setTopicStates((prev) => ({
      ...prev,
      [topicId]: {
        ...(prev[topicId] ?? emptyTopicState()),
        ...clearSessionMessages(prev[topicId] ?? emptyTopicState()),
        attachments: [],
        invalidAttachmentPaths: new Set(),
      } as TopicPageState,
    }));
    flushSessionSave(topicId);
  }, [flushSessionSave, confirm]);

  const resendFromUserMessage = useCallback(
    (msgId: string, newText: string) => {
      const topicId = activeTopicIdRef.current;
      if (!topicId) return;
      const state = topicStatesRef.current[topicId];
      if (!state || state.streaming) return;
      const idx = state.messages.findIndex((m) => m.id === msgId);
      if (idx === -1) return;
      const target = state.messages[idx];
      if (target.role !== "user") return;
      if (target.diagnosisTarget) {
        warning("请从原终端重新选择要排查的内容");
        setEditingMsgId(null);
        return;
      }
      const trimmed = newText.trim();
      const resendAttachments = target.attachments ?? [];
      if (!trimmed && resendAttachments.length === 0) return;
      setEditingMsgId(null);
      const references = retainedReferences(trimmed, target.selectedSkillIds);
      void handleSend(trimmed, { resendAttachments, selectedSkillIds: references.skillIds, resendMessageId: msgId });
    },
    [handleSend],
  );

  // 重试用户消息：删除该消息及其后所有消息，用原始文本重新发送
  const handleRetry = useCallback(
    (msgId: string) => {
      const topicId = activeTopicIdRef.current;
      if (!topicId) return;
      const state = topicStatesRef.current[topicId];
      if (!state || state.streaming) return;
      const idx = state.messages.findIndex((m) => m.id === msgId);
      if (idx === -1) return;
      const target = state.messages[idx];
      if (target.role !== "user") return;
      resendFromUserMessage(msgId, target.content);
    },
    [resendFromUserMessage],
  );

  const handleStartEdit = useCallback((msgId: string) => {
    setEditingMsgId(msgId);
  }, []);

  const handleCancelEdit = useCallback(() => {
    setEditingMsgId(null);
  }, []);

  const handleConfirmEdit = useCallback(
    (msgId: string, newText: string) => {
      resendFromUserMessage(msgId, newText);
    },
    [resendFromUserMessage],
  );

  // 删除消息：删除该消息；若是用户消息，同时删除紧跟其后的助手回复
  const handleDeleteMessage = useCallback(
    (msgId: string) => {
      const topicId = activeTopicIdRef.current;
      if (!topicId) return;
      const state = topicStatesRef.current[topicId];
      if (!state || state.streaming) return;
      const idx = state.messages.findIndex((m) => m.id === msgId);
      if (idx === -1) return;
      const target = state.messages[idx];
      let end = idx + 1;
      if (target.role === "user") {
        while (
          end < state.messages.length &&
          state.messages[end].role !== "user"
        ) {
          end++;
        }
      } else if (target.role === "assistant") {
        while (
          end < state.messages.length &&
          state.messages[end].type === "tool"
        ) {
          end++;
        }
      }
      const nextMessages = state.messages
        .slice(0, idx)
        .concat(state.messages.slice(end));
      setTopicStates((prev) => ({
        ...prev,
        [topicId]: {
          ...(prev[topicId] ?? emptyTopicState()),
          messages: nextMessages,
        },
      }));
      scheduleTopicSave(topicId);
    },
    [scheduleTopicSave],
  );

  useEffect(() => {
    onMetaChange?.({
      streaming: activeState.streaming,
      hasMessages: activeState.messages.length > 0,
    });
  }, [activeState.streaming, activeState.messages.length, onMetaChange]);

  const awaitingTopicIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [topicId, state] of Object.entries(topicStates)) {
      if (getPendingInteractions(state.messages).length > 0) ids.add(topicId);
    }
    return ids;
  }, [topicStates]);

  // A terminal can select a branch before its saved draft has finished loading.
  const flushInsert = useCallback((topicId: string) => {
    const texts = pendingInserts.current.get(topicId);
    if (!texts || !topicStatesRef.current[topicId]?.sessionReady) return;
    pendingInserts.current.delete(topicId);
    patchTopicState(topicId, state => ({
      ...state, input: [state.input, ...texts].filter(Boolean).join("\n"),
    }), { forceReact: true });
    scheduleTopicSave(topicId);
  }, [patchTopicState, scheduleTopicSave]);

  useEffect(() => {
    for (const id of pendingInserts.current.keys()) flushInsert(id);
  }, [topicStates, flushInsert]);

  useEffect(() => {
    const onSelect = (event: Event) => {
      const topicId = (event as CustomEvent<string>).detail;
      const paneId = paneTopicIdRef.current;
      if (paneId && topicId !== paneId) {
        // Leaving a split dispatches the selection before React clears the old pane id.
        const { activeTabId, split } = getWorkspaceTabs();
        if (activeTabId !== "chat:" + topicId || split?.leftTabId === activeTabId || split?.rightTabId === activeTabId) return;
      }
      if (topicId) handleSelectTopic(topicId);
    };
    const onSelectAgent = (event: Event) => {
      const agentId = (event as CustomEvent<string>).detail;
      if (agentId) handleSelectAgent(agentId);
    };
    const onCreateTopic = (event: Event) => {
      const agentId = (event as CustomEvent<string>).detail;
      void handleCreateTopic(agentId || undefined);
    };
    const onCreateAgent = () => {
      if (!hideSidebar) setCreatingAgent(true);
    };
    const onEditAgent = (event: Event) => {
      if (hideSidebar) return;
      const agentId = (event as CustomEvent<string>).detail;
      if (agentId) setEditingAgentId(agentId);
    };
    const onDeleteTopic = (event: Event) => {
      const topicId = (event as CustomEvent<string>).detail;
      if (topicId) void handleDeleteTopic(topicId);
    };
    const onInsertInput = (event: Event) => {
      const { text, topicId } = (event as CustomEvent<{ text: string; topicId: string }>).detail;
      if (!topicId || !text) return;
      pendingInserts.current.set(topicId, [...(pendingInserts.current.get(topicId) ?? []), text]);
      flushInsert(topicId);
    };
    if (!owner) return;
    window.addEventListener("chat:select-topic", onSelect);
    window.addEventListener("chat:insert-input", onInsertInput);
    window.addEventListener("chat:select-agent", onSelectAgent);
    window.addEventListener("chat:create-topic", onCreateTopic);
    window.addEventListener("chat:create-agent", onCreateAgent);
    window.addEventListener("chat:edit-agent", onEditAgent);
    window.addEventListener("chat:delete-topic", onDeleteTopic);
    return () => {
      window.removeEventListener("chat:select-topic", onSelect);
      window.removeEventListener("chat:select-agent", onSelectAgent);
      window.removeEventListener("chat:create-topic", onCreateTopic);
      window.removeEventListener("chat:create-agent", onCreateAgent);
      window.removeEventListener("chat:edit-agent", onEditAgent);
      window.removeEventListener("chat:delete-topic", onDeleteTopic);
      window.removeEventListener("chat:insert-input", onInsertInput);
    };
  }, [handleSelectTopic, handleSelectAgent, handleCreateTopic, handleDeleteTopic, hideSidebar, owner, flushInsert]);

  useEffect(() => {
    if (!paneTopicId || !topicsLoaded) return;
    if (paneTopicId !== activeTopicId) handleSelectTopic(paneTopicId);
  }, [paneTopicId, topicsLoaded, handleSelectTopic, activeTopicId]);

  useEffect(() => {
    if (!owner) return;
    publishChatRail({
      topics: topics
        .filter((topic) => isChatPageTopic(topic))
        .map((topic) => ({
          id: topic.id,
          name: topic.name,
          agentId: topic.agentId,
          updatedAt: topic.updatedAt,
          orderKey: topic.orderKey,
          hasHistory: topic.hasHistory,
          ...(topic.terminalTabId ? { terminalTabId: topic.terminalTabId, terminalBinding: topic.terminalBinding } : {}),
        })),
      activeTopicId,
      loadingTopicIds: [...streamingTopicIds],
      awaitingTopicIds: [...awaitingTopicIds],
      ready: catalogState === "ready",
    });
  }, [topics, activeTopicId, streamingTopicIds, awaitingTopicIds, catalogState, owner]);

  useEffect(() => {
    if (!isActive) return;
    const runningTools = messages.filter((msg) => msg.type === "tool" && (msg.toolStatus === "running" || msg.toolStatus === "streaming")).length;
    publishWorkspaceStatus({
      modelName: topicAgent ? resolveActiveModelName(topicAgent) : "",
      contextLabel: contextUsage ? `上下文 ${Math.round(contextUsage.percent)}%` : "",
      runningTools,
      character: getPendingInteractions(messages).length > 0
        ? "listening"
        : streaming
          ? "thinking"
          : messages.length > 0
            ? "done"
            : "idle",
    });
  }, [isActive, messages, streaming, topicAgent, contextUsage]);

  useEffect(() => {
    if (!clearRef) return;
    clearRef.current = handleClearMessages;
    return () => {
      clearRef.current = null;
    };
  }, [clearRef, handleClearMessages]);

  const changeChatAgent = (id: string) => {
    if (topicAgent?.id === id) return;
    if (activePin) {
      void talk({ ...activePin, meta:"" },id).catch(failure);
    } else void handleCreateTopic(id);
  };
  const loadingTopicIds = streamingTopicIds;

  const emptyContent = useMemo(
    () => (
      <div className="chat-empty resource-welcome">
        <img src={fairy} alt="" className="resource-crest" />
        <p>和{topicAgent?.name || currentAgent?.name || "智能体"}开始对话</p>
        <small>
          {selectedResource ? <>{kindName[selectedResource.kind]} · {selectedResource.name}<br />{[selectedResource.host?.name || "本机", selectedResource.path || selectedResource.host?.host].filter(Boolean).join(" · ")}</> : boundHostLabel
            ? `已绑定 ${boundHostLabel}，输入消息，或用 / 唤起命令、${shortcutLabel("⌘V")} 粘贴图片、拖入文件`
            : "输入 @ 选择主机、项目或现有终端。"}
        </small>
        {!boundHostLabel && <div className="df-res">
          <button className="weak" onClick={e => {
            if (!selectedResource) e.currentTarget.closest(".chat-main-area")?.querySelector<HTMLButtonElement>(".resource-trigger")?.click();
            else handleSendRef.current(selectedResource.kind === "project" ? "确认项目目录" : selectedResource.kind === "terminal" ? "查看当前目录" : "查看主机资源");
          }}>{selectedResource ? <MessageSquare size={15} /> : <AtSign size={15} />}{selectedResource ? selectedResource.kind === "project" ? "确认项目目录" : selectedResource.kind === "terminal" ? "查看当前目录" : "查看主机资源" : "选择主机、项目或终端"}</button>
        </div>}
      </div>
    ),
    [boundHostLabel, currentAgent, topicAgent, selectedResource],
  );

  const handleSendClick = useCallback(() => {
    void handleSend();
  }, [handleSend]);

  const handleCompactClick = useCallback(() => {
    void handleSend(COMPACT_PROMPT);
  }, [handleSend]);

  const pendingInteractions = getPendingInteractions(messages);
  const firstPending = pendingInteractions[0];
  const interactionPanel = (
    <AgentInteractionPanel sessionId={`chat:${activeTopicId}`} messages={messages} visible={visible}
      submittingApprovalId={submittingApprovalId} onApprove={handleApproveTool}
      onDeny={handleDenyTool} onAllowForTask={(activeChatMode === "normal" || activeChatMode === "smart") && !activeState.taskAuto ? handleAllowForTask : undefined} onAnswer={submitToolAnswer} />
  );
  const inlineTool = getMemoryQuestion(firstPending)
    ? { id: firstPending.id, content: interactionPanel }
    : undefined;

  return (
    <div className={`chat-page${embedded ? " chat-page-embedded" : ""}`}>
      {topicsLoaded && !hideSidebar && (
        <AgentChatSidebar
          settings={chatSettings}
          topics={topics}
          activeTopicId={activeTopicId}
          onSelectTopic={handleSelectTopic}
          onCreateTopic={handleCreateTopic}
          onDeleteTopic={handleDeleteTopic}
          onEditAgent={setEditingAgentId}
          onCreateAgent={() => setCreatingAgent(true)}
          onDuplicateAgent={handleDuplicateAgent}
          onDeleteAgent={handleDeleteAgent}
          onSelectAgent={handleSelectAgent}
          loadingTopicIds={loadingTopicIds}
          awaitingTopicIds={awaitingTopicIds}
          collapsed={sidebarCollapsed}
        />
      )}
      <div className="chat-main-area">
        {topicsLoaded && (
          <header className="chat-agent-header">
            {!hideSidebar && (
              <Button variant="ghost" size="sm" className="chat-sidebar-toggle" title={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"} onClick={() => setSidebarCollapsed((v) => !v)}>{sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}</Button>
            )}
            {topicAgent && showHostHeader ? (
              <HostMemoryHeader topicId={activeTopic.id} terminalId={activeTopic.terminalTabId} host={boundHost}
                create={() => void handleCreateTopic(topicAgent.id)} settings={() => requestEditAgent(topicAgent.id)}/>
            ) : topicAgent && (
              <>
                <div className="chat-agent-header-main">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button type="button" className="chat-agent-picker" title="切换智能体">
                        <AgentAvatar avatar={topicAgent.avatar} seed={topicAgent.id} tile className="chat-agent-header-avatar" />
                        <strong title={topicAgent.description}>{topicAgent.name}</strong><ChevronDown size={13} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="workspace-create-menu" align="start" collisionPadding={8}>
                      <DropdownMenuLabel>切换智能体</DropdownMenuLabel>
                      {getChatAgents(chatSettings).map(a => <DropdownMenuItem key={a.id} onSelect={() => changeChatAgent(a.id)}>
                        <AgentAvatar avatar={a.avatar} seed={a.id} tile className="app-rail-avatar" />
                        {a.name}{a.id === topicAgent.id && <Check size={14} />}
                      </DropdownMenuItem>)}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {(pendingInteractions.length > 0 || streaming) && <small>{pendingInteractions.length ? "在听" : "在想"}</small>}
                </div>
                {activeTopicId && <MemoryProject topicId={activeTopicId}/>}
                {boundHostLabel && (
                  <span className="chat-agent-header-host" title={`已绑定 ${boundHostLabel}`}>
                    已绑定 {boundHostLabel}
                  </span>
                )}
                {!hideSidebar && !splitActive && (
                  <Button variant="ghost" size="sm" title="在旁边打开终端" onClick={() => window.dispatchEvent(new CustomEvent("workspace:split-terminal"))}>终端</Button>
                )}
                <Button variant="ghost" size="sm" className="chat-agent-header-settings" title="智能体设置" aria-label="智能体设置" onClick={() => requestEditAgent(topicAgent.id)}><Settings2 size={17} /></Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" className="chat-agent-header-settings" title="智能体菜单" aria-label="智能体菜单"><Ellipsis size={17} /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="workspace-create-menu" align="end">
                    <DropdownMenuItem onSelect={() => void handleCreateTopic(topicAgent.id)}><SquarePen size={15} />新建对话</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => requestEditAgent(topicAgent.id)}><Settings2 size={15} />智能体设置</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
          </header>
        )}
        <TerminalTopicContext.Provider value={activeTopic}>
        <ToolCancelContext.Provider value={handleCancelTool}>
          <MessageList
            key={activeTopicId}
            ref={messageListRef}
            inlineTool={inlineTool}
            topics={topics}
            pendingContent={<AgentPendingInputs pending={pendingInputs} streaming={streaming} withdraw={agentInputs.withdraw}
              onContinue={() => { if (activeTopicId) void handleContinue(activeTopicId); }}
              onRestore={(message) => {
                if (!activeTopicId) return;
                patchTopicState(activeTopicId, (s) => ({ ...s, input: [s.input, message.content].filter(Boolean).join('\n'),
                  attachments: [...s.attachments, ...(message.attachments || []).filter((a) => !s.attachments.some((b) => b.path === a.path))] }));
                scheduleTopicSave(activeTopicId);
              }} />}
            messages={messages}
            streaming={streaming}
            invalidAttachmentPaths={invalidAttachmentPaths}
            onRetry={streaming ? undefined : handleRetry}
            onStartEdit={streaming ? undefined : handleStartEdit}
            onFork={streaming ? undefined : handleFork}
            onConfirmEdit={handleConfirmEdit}
            onCancelEdit={handleCancelEdit}
            editingMsgId={editingMsgId}
            onDelete={handleDeleteMessage}
            onOpenCitation={(citation) => {
              stashKnowledgeReveal({
                baseId: citation.baseId,
                itemId: citation.itemId,
              });
              window.dispatchEvent(new CustomEvent("knowledge:reveal"));
            }}
            onEditAgent={topicAgent ? () => requestEditAgent(topicAgent.id) : undefined}
            agentName={topicAgent?.name}
            agentAvatar={topicAgent?.avatar}
            agentSeed={topicAgent?.id}
            emptyContent={emptyContent}
          />
        </ToolCancelContext.Provider>
        </TerminalTopicContext.Provider>

        {activeTopicId &&
          maxTurnsPendingTopics.has(activeTopicId) &&
          !streaming && (
            <MaxTurnsCard
              maxTurns={topicAgent?.maxTurns ?? 30}
              onContinue={() => void handleContinue(activeTopicId)}
              onCancel={() =>
                setMaxTurnsPendingTopics((prev) => {
                  const next = new Set(prev);
                  next.delete(activeTopicId);
                  return next;
                })
              }
            />
          )}

        {reference && <ConversationReference key={"reference:" + reference.topicId} content={reference} stale={staleReference} onRemove={() => removeReference(reference)}/>}
        {draft && <div className="diagnosis-followup diagnosis-draft">
          <span title={draft.label}>{draft.fileReference ? (staleDraft ? "原终端已断开，请重新引用文件" : draft.label) : staleDraft ? "原终端已断开，排障证据已失效" : draft.label+" · 仅分析，发送前可补充问题"}</span>
          {staleDraft && <Button variant="ghost" size="sm" onClick={() => {
            setActiveInput([activeState.input, draft.question].filter(Boolean).join("\n"));
            forgetDiagnosis(draft);
          }}>取回问题</Button>}
          <Button variant="ghost" size="sm" onClick={() => {
            forgetDiagnosis(draft);
            if (!draft.fileReference) void api.invoke("terminal:diagnosis:prepare", { topicId: draft.topicId, tabId: draft.tabId,
              sessionId: draft.sessionId, cancel: draft.diagnosis?.evidenceId }).catch(() => {});
          }}>{draft.fileReference ? "移除引用" : "取消排障"}</Button>
        </div>}
        {!draft && !reference && diagnosisTarget && activeTopicId && activeTopic?.terminalTabId && (
          <DiagnosisActions key={JSON.stringify([activeTopicId,activeTopic.terminalTabId,diagnosisTarget.sessionId,diagnosisTarget.requestId])}
            target={{topicId:activeTopicId,tabId:activeTopic.terminalTabId,sessionId:diagnosisTarget.sessionId,rootRequestId:diagnosisTarget.requestId}}
            mode={activeChatMode} visible={isActive} streaming={streaming} host={boundHostLabel} submit={submitTerminalDiagnosis}
            awaiting={pendingInteractions.length > 0}
            preflight={() => {
              const state = topicStatesRef.current[activeTopicId];
              if (activeTopicIdRef.current !== activeTopicId || !state?.sessionReady || state.streaming ||
                  agentSendLockRef.current.has(activeTopicId) || hasPending)
                throw new Error("请回到当前对话并处理待发消息后重试");
            }}
            reveal={() => messageListRef.current?.revealDiagnosis(lastTurnId ?? diagnosisTarget.requestId)}
            storedId={verificationId} save={saveVerification}/>
        )}
        {activeState.sessionLoadFailed && activeTopicId ? (
          <Button variant="ghost" onClick={() => void loadSessionForTopic(activeTopicId)}>会话读取失败，点击重试</Button>
        ) : draft ? <ChatInputBar key={draft.diagnosis?.evidenceId}
          boundTerminal={boundTerminal}
          input={draft.question}
          onInputChange={(question) => setDiagnosisDrafts((prev) => prev[draft.topicId]?.diagnosis === draft.diagnosis
            ? { ...prev, [draft.topicId]: { ...draft, question } } : prev)}
          attachments={[]} attachmentsEnabled={false} onAttachmentsChange={() => {}}
          focusSignal={inputFocusSignal} autoFocus={isActive}
          streaming={streaming} hasMessages={messages.length > 0}
          chatMode={draft.fileReference ? activeChatMode : "plan"} showModeSelector={false} onChatModeChange={() => {}}
          reasoningEffort={topicAgent?.reasoningEffort ?? "default"} onReasoningEffortChange={handleReasoningEffortChange}
          modelName={topicAgent ? resolveActiveModelName(topicAgent) : ""}
          onStop={handleStop}
          onSend={() => {
            if (staleDraft) return warning("请取回问题并重新选择附件");
            if (!draft.question.trim()) return;
            void submitTerminalDiagnosis({ ...draft, label: draft.label + "\n" + draft.question.trim() })
              .catch((e) => warning(e.message));
          }} /> : <ChatInputBar key={activeTopicId}
          boundTerminal={boundTerminal}
          selection={activeTopic?.terminalTabId || activeTopic?.host || activeTopic?.origin === "terminal" ? undefined : {
            target: composerTarget,
            once,
            change: (choice) => {
              if (!activeTopicId) ensureDraftTopicState();
              const id = activeTopicId ?? "";
              const { resourceDraft, pin } = changeResourceScope(topicStatesRef.current[id]?.resourceDraft, choice, activeTopicId);
              if (activeTopicId && pin !== undefined) pinResource(activeTopicId, pin ?? undefined);
              patchTopicState(id, prev => ({ ...prev, resourceDraft }), { forceReact: true });
            },
          }}
          terminalOffline={Boolean(activeTopic?.terminalTabId && !activeSession)}
          mcp={activeTopicId && topicAgent ? { topicId: activeTopicId, defaultServerIds: topicAgent.mcpServerIds, streaming } : undefined}
          awaitingInteraction={pendingInteractions.length > 0}
          interactionPanel={inlineTool ? undefined : interactionPanel}
          selectedSkillIds={activeState.selectedSkillIds} skillErrors={activeState.skillErrors}
          onSelectedSkillIdsChange={(ids) => {
            if (!activeTopicId) return;
            setTopicStates((prev) => ({ ...prev, [activeTopicId]: { ...(prev[activeTopicId] ?? emptyTopicState()), selectedSkillIds: ids, skillErrors: undefined } }));
            scheduleTopicSave(activeTopicId);
          }}
          input={input || reference?.prompt || ""}
          onInputChange={value => {
            if (reference?.prompt && getReference(reference.topicId) === reference) {
              putReference({ ...reference, prompt: undefined });
            }
            setActiveInput(value);
          }}
          attachments={attachments}
          onAttachmentsChange={setActiveAttachments}
          streaming={streaming}
          editingMessage={!!editingMsgId}
          hasMessages={messages.length > 0}
          focusSignal={inputFocusSignal}
          autoFocus={isActive}
          chatMode={activeChatMode}
          taskAuto={activeState.taskAuto}
          onChatModeChange={handleChatModeChange}
          showModeSelector={true}
          reasoningEffort={topicAgent?.reasoningEffort ?? "default"}
          onReasoningEffortChange={handleReasoningEffortChange}
          onSend={handleSendClick}
          onStop={handleStop}
          onNewConversation={topicAgent ? undefined : () => void handleCreateTopic()}
          onClearContext={handleClearContext}
          onClearMessages={handleClearMessages}
          onCompact={handleCompactClick}
          slashCommands={slashCommands}
          onSlashCommand={handleSlashCommand}
          contextUsage={contextUsage}
          modelName={topicAgent ? resolveActiveModelName(topicAgent) : ""}
          knowledgeBaseIds={
            resolveKnowledgeBaseIds(topics.find((t) => t.id === activeTopicId)?.knowledgeBaseIds, topicAgent?.knowledgeBaseIds)
          }
          onKnowledgeBaseIdsChange={(ids) => {
            if (!activeTopicId) return;
            setTopics((prev) =>
              prev.map((t) =>
                t.id === activeTopicId ? { ...t, knowledgeBaseIds: ids } : t,
              ),
            );
            void api.invoke("chat:topics:updateMeta", {
              topicId: activeTopicId,
              knowledgeBaseIds: ids,
            });
          }}
        />}
      </div>
      {!hideSidebar && (
        <AgentSettingsModal
          open={!!editingAgentId || creatingAgent}
          agentId={editingAgentId}
          creating={creatingAgent ? {} : undefined}
          onClose={() => {
            setEditingAgentId(null);
            setCreatingAgent(false);
          }}
        />
      )}
      {confirmDialog}
    </div>
  );
}
