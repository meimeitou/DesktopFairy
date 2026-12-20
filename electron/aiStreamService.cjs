const inputRuntime = require('./ai/agentInputRuntime.cjs');
const { toPiUserContent } = require('./ai/piMessages.cjs');
const { normalizeTerminalContext, withTerminalContext, acceptTerminalSnapshot } = require('./ai/terminalContext.cjs');
const { manager } = require('./ai/streamManager/AiStreamManager.cjs');
const { createChunkBridge } = require('./ai/chunkBridge.cjs');
const { broadcastToTopic, sendToWebContents } = require('./ai/topicBroadcast.cjs');
const {
  createAgentTextStream,
} = require('./ai/prepareAgentStream.cjs');
const settingsSnapshot = require('./settingsSnapshot.cjs');
const { getConfiguredDecisionModel } = require('./decisionModelRouting.mjs');

function registerAiStreamHandlers(ipcMain, deps) {
  const { getWindows, getParentWindow } = deps;
  ipcMain.handle('terminal:context:reply', (event, payload) => acceptTerminalSnapshot(event.sender, payload));

  function isTerminalTopic(topicId) {
    if (String(topicId).startsWith('terminal:')) return true;
    const topic = deps.hostConversationService?.getTopic(topicId);
    return Boolean(topic?.host || topic?.origin === 'terminal' || topic?.terminalTabId);
  }

  function assertHttpUrl(raw) {
    let u;
    try {
      u = new URL(String(raw));
    } catch {
      throw new Error('URL 无效');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error(`不支持的协议: ${u.protocol}（仅允许 http/https）`);
    }
    return u.href;
  }

  ipcMain.handle('ai:terminal:clear_sudo', (_event, { tabId } = {}) => {
    if (typeof tabId === 'string') {
      const topicId = `terminal:${tabId}`;
      manager.abort(topicId);
      inputRuntime.queue.clear(topicId);
      const { terminalChatSessionPath } = require('./chatSessionService.cjs');
      const { piChatPath } = require('./ai/piChatPaths.cjs');
      const sessionFile = terminalChatSessionPath(piChatPath('views'), topicId);
      if (sessionFile) require('node:fs').rmSync(sessionFile, { force: true });
      require('./ai/piSessionHistory.cjs').deletePiSession(topicId);
      require('./sudoPasswordCache.cjs').clearTopic(topicId);
    }
  });

  const publishInputs = (topicId, sender) => {
    const payload = { topicId, items: inputRuntime.queue.snapshot(topicId) };
    // Queue snapshots are authoritative; don't add them to the stream's replay buffer.
    const recipients = new Set([
      ...(manager.activeStreams.get(topicId)?.listeners || []),
      ...(manager.pendingListeners?.get(topicId) || []),
    ]);
    if (sender) recipients.add(sender);
    for (const listener of recipients) sendToWebContents(listener, 'agent:input:updated', payload);
    return payload;
  };
  ipcMain.handle('ai:stream_enqueue', (event, { topicId, requestId, input } = {}) => {
    if (typeof topicId !== 'string' || !topicId) throw new Error('Invalid topicId');
    const entry = manager.activeStreams.get(topicId);
    if (!entry || entry.requestId !== requestId || entry.status !== 'streaming' ||
        entry.controller.signal.aborted || entry.acceptingInput === false) return { mode: 'inactive' };
    toPiUserContent(input?.apiMessage?.content);
    const terminalContext = normalizeTerminalContext(input.terminalContext, entry.terminalSessionId);
    if (terminalContext) {
      const service = terminalContext.sessionId.startsWith('ssh_') ? require('./sshService.cjs') : require('./ptyService.cjs');
      service.getOwnedSession(terminalContext.sessionId, event.sender);
    }
    inputRuntime.queue.enqueue(topicId, { ...input, terminalContext });
    return { mode: 'queued', ...publishInputs(topicId, event.sender) };
  });
  ipcMain.handle('ai:stream_withdraw', (event, { topicId, messageId } = {}) => {
    if (typeof topicId !== 'string' || !topicId) throw new Error('Invalid topicId');
    const message = inputRuntime.queue.withdraw(topicId, messageId);
    publishInputs(topicId, event.sender);
    return { message };
  });
  ipcMain.handle('ai:stream_inputs', (_event, { topicId } = {}) => {
    if (typeof topicId !== 'string' || !topicId) throw new Error('Invalid topicId');
    return { topicId, items: inputRuntime.queue.snapshot(topicId) };
  });
  ipcMain.handle('ai:stream_inputs_clear', (event, { topicId } = {}) => {
    if (typeof topicId !== 'string' || !topicId) throw new Error('Invalid topicId');
    if (manager.isTopicStreaming(topicId)) throw new Error('请先停止当前执行');
    inputRuntime.queue.clear(topicId);
    publishInputs(topicId, event.sender);
  });

  ipcMain.handle('ai:stream_open', async (event, payload) => {
    const {
      topicId,
      requestId,
      messages,
      terminalSessionId,
      knowledgeBaseIds: rawKnowledgeBaseIds,
    } = payload || {};

    if (!topicId || !requestId || !Array.isArray(messages)) {
      throw new Error('ai:stream_open invalid payload');
    }

    const existing = manager.activeStreams?.get(topicId);
    if (existing?.status === 'streaming') return { mode: 'blocked', requestId: existing.requestId };

    // Authoritative resolve from main snapshot — ignore stale renderer apiConfig/model.
    const resolved = settingsSnapshot.resolveForSend({
      agentConfig: payload?.agentConfig,
      apiConfig: payload?.apiConfig,
    });
    if (!resolved.ok || !resolved.apiConfig || !resolved.agentConfig) {
      throw new Error(resolved.error || 'ai:stream_open invalid apiConfig');
    }
    const apiConfig = resolved.apiConfig;
    const selected = require('./hostSelection.cjs').validateSelectedHosts(payload?.selectedHosts, settingsSnapshot.getSnapshot()?.sshHosts || []);
    if (selected.hosts.length) {
      if (!isTerminalTopic(topicId)) {
        selected.errors.selection = '此聊天入口不支持选择机器，请使用终端页。';
      }
    }
    if (Object.keys(selected.errors).length) {
      return { mode: 'invalid_hosts', requestId, hostErrors: selected.errors };
    }
    const selectedSkills = await require('./agentSkillService.cjs').loadSelectedSkills(payload?.selectedSkillIds);
    if (Object.keys(selectedSkills.errors).length) {
      return { mode: 'invalid_skills', requestId, skillErrors: selectedSkills.errors };
    }
    // Another request can claim this topic while the skill preflight loads Pi.
    const active = manager.activeStreams?.get(topicId);
    if (active?.status === 'streaming') return { mode: 'blocked', requestId: active.requestId };

    const requestedMode = resolved.agentConfig.chatMode;
    const smartConfigured = requestedMode === 'smart' && getConfiguredDecisionModel(settingsSnapshot.getSnapshot());
    const agentConfig = {
      ...resolved.agentConfig,
      chatMode: smartConfigured || ['plan', 'full-auto'].includes(requestedMode) ? requestedMode : 'normal',
      mcpServerIds: [...(deps.getTopicMcpServerIds?.(topicId)
        ?? deps.hostConversationService?.getTopic(topicId)?.mcpServerIds
        ?? resolved.agentConfig.mcpServerIds ?? [])],
      enabledSkillIds: [...new Set([...(resolved.agentConfig.enabledSkillIds || []), ...selectedSkills.ids])],
    };
    // Keep prompt/tool policies aligned with the servers that can actually load.
    // This array belongs to the request snapshot; later topic edits cannot change it.
    if (agentConfig.mcpServerIds.length) {
      agentConfig.mcpServerIds = require('./mcpServerService.cjs').getServersByIds(agentConfig.mcpServerIds)
        .map((server) => server.id);
    }
    assertHttpUrl(apiConfig.apiHost);

    const sender = event.sender;
    const parentWindow = getParentWindow?.() || null;
    const legacySend = (channel, data) => {
      broadcastToTopic(manager, topicId, sender, channel, data);
    };

    const knowledgeBaseIds = require('./knowledge/vaultService.cjs').validIds(
      Array.isArray(rawKnowledgeBaseIds) ? rawKnowledgeBaseIds : agentConfig.knowledgeBaseIds,
    );
    const apiMessages = (messages || []).filter((m) => m.role !== 'system');

    const maxTurns = Math.max(1, Number(agentConfig.maxTurns) || 30);
    const bridge = createChunkBridge({ requestId, safeSend: legacySend });
    // A new manual send joins existing pending inputs in FIFO order.
    // Hoist the candidate message BEFORE calling enqueue so the duplicate-ID
    // guard can run before the pop — a stale ID in the queue must not cause the
    // user's latest message to be silently dropped from both apiMessages and the queue.
    const lastApiMsg = apiMessages.at(-1);
    const boundTopic = deps.hostConversationService?.getTopic(topicId);
    const boundTerminalId = terminalSessionId && !selected.hosts.length && !payload.compact
      && (topicId.startsWith('terminal:') || topicId.startsWith('legacy:') || boundTopic?.terminalTabId)
      ? terminalSessionId : undefined;
    const terminalContext = normalizeTerminalContext(payload.terminalContext, boundTerminalId);
    if (terminalContext) {
      const service = boundTerminalId.startsWith('ssh_') ? require('./sshService.cjs') : require('./ptyService.cjs');
      service.getOwnedSession(boundTerminalId, sender);
    }
    let queuedInitialInput = false;
    if (inputRuntime.queue.pending(topicId).length && payload.userMessage && lastApiMsg?.role === 'user' &&
        !inputRuntime.queue.pending(topicId).some((r) => r.message.id === payload.userMessage.id)) {
      apiMessages.pop();
      queuedInitialInput = true;
      inputRuntime.queue.enqueue(topicId, { message: payload.userMessage, apiMessage: lastApiMsg, terminalContext });
      publishInputs(topicId, sender);
    } else if (!payload.continue && terminalContext && lastApiMsg?.role === 'user') {
      apiMessages[apiMessages.length - 1] = withTerminalContext(lastApiMsg, terminalContext, boundTerminalId);
    }
    const streamCtx = {
      compact: payload.compact === true,
      continueRun: payload.continue === true,
      contextEpoch: typeof payload.contextEpoch === 'string' ? payload.contextEpoch : '',
      rewindMessageId: typeof payload.rewindMessageId === 'string' ? payload.rewindMessageId : undefined,
      userMessageId: payload.userMessage?.id,
      queuedInitialInput,
      manager,
      topicId,
      requestId,
      terminalSessionId,
      sender,
      terminalContext,
      terminalContextEnabled: boundTerminalId && payload.terminalContextEnabled === true,
      agentConfig,
      selectedSkillsPrompt: selectedSkills.prompt,
      selectedSkillIds: selectedSkills.ids,
      selectedHosts: selected.hosts,
      apiConfig,
      apiMessages,
      knowledgeBaseIds,
      maxTurns,
      bridge,
      legacySend,
      getWindows,
      parentWindow,
      hostConversationService: deps.hostConversationService,
      protectedDir: deps.protectedDir,
    };

    streamCtx.inputs = {
      hasPending: () => inputRuntime.queue.pending(topicId).length > 0,
      consume: () => {
        const items = inputRuntime.queue.consume(topicId, requestId, { selectedHosts: selected.hosts, selectedSkillIds: selectedSkills.ids });
        if (items.length) publishInputs(topicId, sender);
        return { items: items.map((row) => row.message), messages: items.map((row) => ({
          role: 'user',
          content: toPiUserContent(withTerminalContext(row.apiMessage, row.terminalContext, boundTerminalId).content),
          timestamp: row.message.timestamp,
        })) };
      },
      seal: () => {
        const entry = manager.activeStreams?.get(topicId);
        if (entry?.requestId === requestId) entry.acceptingInput = false;
      },
    };
    const startResult = manager.startStream({
      topicId,
      requestId,
      chatMode: agentConfig.chatMode,
      terminalSessionId: boundTerminalId,
      createStream: createAgentTextStream(streamCtx),
      onChunk: (chunk) => {
        if (chunk.type === 'agent-input') {
          legacySend('agent:stream:input', { requestId, items: chunk.items });
        } else bridge.handleChunk(chunk);
      },
      onDone: (donePayload) => {
        legacySend('chat:stream:done', {
          requestId,
          isCompact: streamCtx.compact,
          aborted: donePayload.status === 'aborted' || undefined,
          maxTurnsReached: donePayload.maxTurnsReached || undefined,
          tools: bridge.getToolSnapshot(),
          usage: donePayload.usage || undefined,
        });
      },
      onError: (errPayload) => {
        if (errPayload.aborted) {
          legacySend('chat:stream:done', {
            requestId,
            isCompact: streamCtx.compact,
            aborted: true,
            tools: bridge.getToolSnapshot(),
          });
        } else {
          legacySend('chat:stream:error', { requestId, message: errPayload.message });
        }
      },
    });

    if (startResult.mode === 'blocked') {
      return startResult;
    }

    manager.attach(topicId, sender);
    return startResult;
  });

  ipcMain.handle('ai:stream_attach', async (event, payload) => {
    const { topicId } = payload || {};
    if (!topicId) return { attached: false, chunks: [], legacyEvents: [] };
    return { ...manager.attach(topicId, event.sender), inputs: inputRuntime.queue.snapshot(topicId) };
  });

  ipcMain.handle('ai:stream_detach', async (event, payload) => {
    const { topicId } = payload || {};
    if (!topicId) return;
    manager.detach(topicId, event.sender);
  });

  ipcMain.handle('ai:stream_abort', async (_event, payload) => {
    const { topicId, requestId } = payload || {};
    if (topicId) return manager.abort(topicId);
    if (requestId) {
      for (const [tid, entry] of manager.activeStreams.entries()) {
        if (entry.requestId === requestId) return manager.abort(tid);
      }
    }
    return false;
  });

  ipcMain.handle('ai:tool:allow_for_task', (event, { topicId, requestId, approvalId } = {}) => {
    if (typeof topicId !== 'string' || typeof requestId !== 'string' || !requestId) return false;
    const entry = manager.activeStreams.get(topicId);
    if (entry?.requestId !== requestId || entry.status !== 'streaming' ||
        !entry.listeners.has(event.sender) || entry.controller.signal.aborted) return false;
    if (entry.chatMode !== 'normal' && !(entry.chatMode === 'smart' && isTerminalTopic(topicId))) return false;

    const { isPendingRequestApproval, approveRequestApprovals } = require('./agentToolApproval.cjs');
    if (!isPendingRequestApproval(requestId, approvalId)) return false;

    entry.taskAuto = true;
    broadcastToTopic(manager, topicId, event.sender, 'agent:stream:task_auto', { requestId });
    approveRequestApprovals(requestId);
    return true;
  });
}

function abortAllAiStreams() {
  for (const topicId of manager.activeStreams.keys()) {
    manager.abort(topicId);
  }
}

module.exports = {
  registerAiStreamHandlers,
  manager,
  abortAllAiStreams,
};
