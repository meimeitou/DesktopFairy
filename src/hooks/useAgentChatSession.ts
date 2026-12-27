/**
 * useAgentChatSession — 智能体会话的 React 薄封装。
 *
 * 职责：
 *  - 提交请求并登记事件路由
 *  - 订阅 chat:stream:* / agent:stream:tool / citations / knowledge_error
 *  - chunkBuffer 合帧后调 agentSession 状态机
 *  - attach / detach / legacy 回放
 *
 * 状态转移本体在 src/shared/agentSession.ts（纯函数、可测）。
 * 宿主通过 patchState(key, updater) 写状态（同 React setState 的 updater
 * 语义——hook 内部用最新状态跑状态机），hook 按 requestId 路由。
 */
import { useCallback, useEffect, useRef } from "react";
import {
  attachTopicStream,
  replayLegacyStreamEvents,
  type LegacyStreamHandlers,
  type StreamAttachResult,
} from "../services/aiTransport/IpcChatTransport";
import {
  applyChunks,
  applyContextCheckpoint,
  applyInputMessages,
  emptyAgentSessionState,
  applyCitations,
  applyDone,
  applyError,
  applyKnowledgeError,
  applyToolEvent,
  type AgentSessionState,
  type AgentToolEvent,
  type ChatChunkEvent,
  type ChatDoneEvent,
  type ChatErrorEvent,
  type CitationsEvent,
  type KnowledgeErrorEvent,
} from "../shared/agentSession";
import { submitAgentRequest, type AgentRequestOptions } from "../services/aiTransport/submitAgentRequest";
import { createStreamChunkBuffer } from "./createStreamChunkBuffer";

const api = window.electronAPI;

export interface AgentSessionEvents {
  /** done/error 落盘。 */
  onPersist?: (key: string) => void;
  /** 工具行更新（节流落盘用）。 */
  onToolEvent?: (key: string) => void;
  /** maxTurns 到顶（done 非 abort、非 compact）。 */
  onMaxTurnsReached?: (key: string) => void;
  /** compact 结束（含 aborted）。 */
  onCompactSettled?: (key: string, aborted: boolean) => void;
  /** done（非 abort、非 compact）。 */
  onDone?: (key: string) => void;
  /** done 且 aborted。 */
  onAborted?: (key: string) => void;
  /** error 事件。 */
  onError?: (key: string) => void;
  /** 工具进入 running。 */
  onToolRunning?: (key: string) => void;
}

export interface UseAgentChatSessionOptions {
  patchState: (
    key: string,
    updater: (prev: AgentSessionState) => AgentSessionState,
  ) => void;
  events?: AgentSessionEvents;
}

export function useAgentChatSession(options: UseAgentChatSessionOptions) {
  // 全部选项走 ref：宿主重建回调不应重挂 IPC 订阅。
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const requests = useRef(new Map<string, { key: string; compact: boolean }>());
  const registerRequest = useCallback((key: string, requestId: string, compact: boolean) => {
    requests.current.set(requestId, { key, compact });
    return () => { requests.current.delete(requestId); };
  }, []);
  const forgetRequestsForKey = useCallback((key: string) => {
    for (const [requestId, request] of requests.current) {
      if (request.key === key) requests.current.delete(requestId);
    }
  }, []);
  const submitRequest = useCallback(<State extends AgentSessionState>(request: AgentRequestOptions<State>) =>
    submitAgentRequest(request, registerRequest), [registerRequest]);

  const handlersRef = useRef<LegacyStreamHandlers>({});

  useEffect(() => {
    const chunkBuffer = createStreamChunkBuffer(
      (requestId, parts, reasoning) => {
        const { patchState } = optionsRef.current;
        const key = requests.current.get(requestId)?.key;
        if (!key) return;
        patchState(key, (prev) => applyChunks(prev, parts, reasoning));
      },
    );

    const handleChunk = (event: ChatChunkEvent) => {
      const key = requests.current.get(event.requestId)?.key;
      if (!key) return;
      if (event.snapshot && event.delta) {
        chunkBuffer.flushRequest(event.requestId);
        optionsRef.current.patchState(key, (prev) =>
          applyChunks(prev, [{ partId: event.partId, text: event.delta!, snapshot: true }], ""));
        return;
      }
      if (event.checkpoint) {
        chunkBuffer.flushRequest(event.requestId);
        optionsRef.current.patchState(key, (prev) => applyContextCheckpoint(prev, event.checkpoint!));
        optionsRef.current.events?.onPersist?.(key);
        return;
      }
      chunkBuffer.push(
        event.requestId,
        event.partId,
        event.delta,
        event.reasoning,
      );
    };

    const handleDone = (event: ChatDoneEvent) => {
      chunkBuffer.flushRequest(event.requestId);
      const { patchState } = optionsRef.current;
      const request = requests.current.get(event.requestId);
      if (!request) return;
      const { key } = request;
      const isCompact = event.isCompact || request.compact;
      requests.current.delete(event.requestId);
      const applyTo = (prev: AgentSessionState) =>
        applyDone(prev, event, { isCompact });
      patchState(key, (prev) => applyTo(prev).state);
      const { meta } = applyTo(emptyAgentSessionState());
      const ev = optionsRef.current.events;
      if (meta.persist) ev?.onPersist?.(key);
      if (isCompact) {
        ev?.onCompactSettled?.(key, Boolean(event.aborted));
        if (!event.aborted) return;
      }
      if (event.aborted) {
        ev?.onAborted?.(key);
        return;
      }
      if (meta.maxTurnsReached) ev?.onMaxTurnsReached?.(key);
      ev?.onDone?.(key);
    };

    const handleError = (event: ChatErrorEvent) => {
      chunkBuffer.flushRequest(event.requestId);
      const { patchState } = optionsRef.current;
      const key = requests.current.get(event.requestId)?.key;
      if (!key) return;
      requests.current.delete(event.requestId);
      patchState(key, (prev) => applyError(prev, event).state);
      const ev = optionsRef.current.events;
      ev?.onPersist?.(key);
      ev?.onError?.(key);
    };

    const handleTool = (raw: Record<string, unknown>) => {
      const event = raw as unknown as AgentToolEvent;
      chunkBuffer.flushRequest(event.requestId);
      const { patchState } = optionsRef.current;
      const key = requests.current.get(event.requestId)?.key;
      if (!key) return;
      patchState(key, (prev) => applyToolEvent(prev, event));
      const ev = optionsRef.current.events;
      ev?.onToolEvent?.(key);
      if (event.status === "running") ev?.onToolRunning?.(key);
    };

    const handleCitations = (event: CitationsEvent) => {
      const { patchState } = optionsRef.current;
      const key = requests.current.get(event.requestId)?.key;
      if (!key) return;
      patchState(key, (prev) => applyCitations(prev, event));
    };

    const handleKnowledgeError = (event: KnowledgeErrorEvent) => {
      const { patchState } = optionsRef.current;
      const key = requests.current.get(event.requestId)?.key;
      if (!key) return;
      patchState(key, (prev) => applyKnowledgeError(prev, event));
    };

    const handleInput = (event: import('../shared/agentInputs').AgentInputEvent) => {
      chunkBuffer.flushRequest(event.requestId);
      const { patchState, events } = optionsRef.current;
      const key = requests.current.get(event.requestId)?.key;
      if (!key) return;
      patchState(key, (prev) => applyInputMessages(prev, event.items));
      events?.onPersist?.(key);
    };

    handlersRef.current = {
      onAgentInput: handleInput,
      onChatChunk: handleChunk,
      onChatDone: handleDone,
      onChatError: handleError,
      onAgentTool: handleTool,
    };

    const offTaskAuto = api.onAgentTaskAuto?.(({ requestId }) => {
      const key = requests.current.get(requestId)?.key;
      if (!key) return;
      optionsRef.current.patchState(key, (state) =>
        state.requestId === requestId && state.streaming ? { ...state, taskAuto: true } : state);
    });
    const offInput = api.onAgentStreamInput?.(handleInput);
    const offChunk = api.onChatStreamChunk(handleChunk);
    const offDone = api.onChatStreamDone(handleDone);
    const offError = api.onChatStreamError(handleError);
    const offTool = api.onAgentStreamTool?.(handleTool);
    const offCitations = api.onChatStreamCitations?.(handleCitations);
    const offKbError = api.onChatStreamKnowledgeError?.(handleKnowledgeError);

    return () => {
      chunkBuffer.dispose();
      offTaskAuto?.();
      offInput?.();
      offChunk?.();
      offDone?.();
      offError?.();
      offTool?.();
      offCitations?.();
      offKbError?.();
    };
  }, []);

  /** 手动 attach（宿主需要控制 hydrate→attach 顺序时用）。 */
  const attachManually = useCallback(async (topicId: string, key: string, beforeReplay?: (result: StreamAttachResult) => void) => {
    const result = await attachTopicStream(topicId);
    if (result.requestId && !requests.current.has(result.requestId)) {
      registerRequest(key, result.requestId, false);
    }
    try {
      beforeReplay?.(result);
      replayLegacyStreamEvents(result.legacyEvents, handlersRef.current);
    } finally {
      // The prior document may have consumed the done event. A completed
      // replay will never send another one to unregister this request.
      if (result.requestId && result.status !== "streaming") requests.current.delete(result.requestId);
    }
    return result;
  }, [registerRequest]);

  return { submitRequest, forgetRequestsForKey, attachManually };
}
