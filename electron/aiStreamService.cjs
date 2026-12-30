const diagnosis = require('./ai/terminalDiagnosis.cjs');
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
  diagnosis.registerDiagnosis(ipcMain, deps.hostConversationService);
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
    if (entry.terminalSessionId?.startsWith('ssh_')) require('./sshService.cjs').getOwnedSession(entry.terminalSessionId, event.sender);
    inputRuntime.queue.enqueue(topicId, { ...input, terminalContext }, entry.terminalSessionId);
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

    if (!topicId || typeof requestId !== 'string' || !requestId || requestId.includes('::') || !Array.isArray(messages)) {
      throw new Error('ai:stream_open invalid payload');
    }

    const diagnostic = payload.diagnosis != null;
    const followUp = payload.diagnosisFollowUp;
    let heldEvidence, verification, plan;
    if (payload.planAttempt && (payload.verificationId || !followUp || diagnostic)) throw new Error('请单独提交计划步骤');
    if (payload.verificationId && (!followUp || diagnostic)) throw new Error('验证需要绑定排障请求');
    const scoped = diagnostic || followUp != null;
    const checkTarget = () => diagnosis.boundSession(event.sender, deps.hostConversationService, topicId, terminalSessionId);
    if (scoped) {
      checkTarget();
      if ((diagnostic && followUp) || payload.compact || payload.continue || payload.rewindMessageId ||
          payload.selectedHosts?.length || payload.selectedSkillIds?.length || payload.terminalContext ||
          payload.userMessage?.attachments?.length || messages.at(-1)?.role !== 'user') {
        throw new Error('请单独提交排障请求');
      }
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
    let resourceTarget;
    if (payload.resourceTarget != null) {
      const topic = deps.hostConversationService?.getTopic(topicId);
      if (!topic || topic.terminalTabId || topic.host || topic.origin === 'terminal' || diagnostic || followUp ||
          payload.selectedHosts?.length || payload.compact || payload.terminalContext)
        throw new Error('当前请求无法切换操作对象');
      resourceTarget = require('./resourceTarget.cjs').resolveResourceTarget(payload.resourceTarget, settingsSnapshot.getSnapshot(), terminalSessionId);
      if (resourceTarget.kind === 'terminal') {
        const service = terminalSessionId.startsWith('ssh_') ? require('./sshService.cjs') : require('./ptyService.cjs');
        const session = service.getOwnedSession(terminalSessionId, event.sender);
        require('./terminalSessionState.cjs').assertTab(session, resourceTarget.id);
        if ((session.savedHostId || 'local') !== resourceTarget.hostId || (!!resourceTarget.host !== terminalSessionId.startsWith('ssh_')))
          throw new Error('终端与所属主机不匹配');
      }
    }
    const selected = require('./hostSelection.cjs').validateSelectedHosts(payload?.selectedHosts, settingsSnapshot.getSnapshot()?.sshHosts || []);
    if (selected.hosts.length) {
      if (terminalSessionId || deps.hostConversationService?.getTopic(topicId)?.terminalTabId) {
        selected.errors.selection = '当前对话已绑定终端，请单独打开主机对话选机。';
      } else if (!isTerminalTopic(topicId)) {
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

    // Pending approvals, answers and renderer event routing are keyed by requestId.
    for (const live of manager.activeStreams.values()) {
      if (live.requestId === requestId) throw new Error('请求标识已使用，请重新发送');
    }
    const boundTopic = deps.hostConversationService?.getTopic(topicId);
    const savedMode = boundTopic?.chatMode;
    if (savedMode && payload.agentConfig?.chatMode != null && payload.agentConfig.chatMode !== savedMode) {
      throw new Error('会话权限模式已变化，请重新打开会话并核对后再发送');
    }
    const requestedMode = savedMode ?? resolved.agentConfig.chatMode;
    const smartConfigured = requestedMode === 'smart' && getConfiguredDecisionModel(settingsSnapshot.getSnapshot());
    const agentConfig = {
      ...resolved.agentConfig,
      chatMode: smartConfigured || ['plan', 'full-auto'].includes(requestedMode) ? requestedMode : 'normal',
      mcpServerIds: [...(deps.getTopicMcpServerIds?.(topicId)
        ?? boundTopic?.mcpServerIds
        ?? resolved.agentConfig.mcpServerIds ?? [])],
      enabledSkillIds: [...new Set([...(resolved.agentConfig.enabledSkillIds || []), ...selectedSkills.ids])],
    };
    // Keep prompt/tool policies aligned with the servers that can actually load.
    // This array belongs to the request snapshot; later topic edits cannot change it.
    if (scoped) {
      if (diagnostic) agentConfig.chatMode = 'plan';
      agentConfig.mcpServerIds = [];
      agentConfig.enabledSkillIds = [];
      agentConfig.knowledgeBaseIds = [];
    }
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

    const knowledgeBaseIds = scoped ? [] : require('./knowledge/vaultService.cjs').validIds(
      Array.isArray(rawKnowledgeBaseIds) ? rawKnowledgeBaseIds : agentConfig.knowledgeBaseIds,
    );
    const apiMessages = (messages || []).filter((m) => m.role !== 'system');

    const maxTurns = Math.max(1, Number(agentConfig.maxTurns) || 30);
    const bridge = createChunkBridge({ requestId, safeSend: legacySend });
    // A new manual send joins existing pending inputs in FIFO order.
    // Hoist the candidate message BEFORE calling enqueue so the duplicate-ID
    // guard can run before the pop — a stale ID in the queue must not cause the
    // user's latest message to be silently dropped from both apiMessages and the queue.
    if (scoped) {
      if (inputRuntime.queue.pending(topicId, terminalSessionId).length) throw new Error('请先处理当前话题的待发消息');
      const target = checkTarget();
      if (diagnostic) {
        const question = payload.userMessage?.content;
        if (typeof question !== 'string' || !question.trim()) throw new Error('请填写排障问题');
        // startStream is synchronous. Keep the one-shot reference until it accepts.
        heldEvidence = diagnosis.reserve(target, topicId, payload.diagnosis);
        const evidence = heldEvidence.text;
        apiMessages[apiMessages.length - 1] = { role: 'user', content: question.trim() + '\n\n' + evidence };
      } else if (!followUp?.requestId || target.lastDiagnosis?.topicId !== topicId ||
          target.lastDiagnosis.requestId !== followUp.requestId || followUp.sessionId !== terminalSessionId) {
        throw new Error('原排障会话已变化，请重新发起排障');
      } else if (payload.planAttempt) {
        const item = require('./ai/diagnosisCase.cjs').activeCase(target, { topicId, rootRequestId: followUp.requestId });
        const topic = () => deps.hostConversationService.getTopic(topicId);
        const initialMode = topic()?.chatMode;
        if (initialMode && initialMode !== requestedMode) throw new Error('执行模式已变更');
        plan = item.plan.reserve(payload.planAttempt, requestId, requestedMode,
          () => checkTarget().liveCase === item && topic()?.chatMode === initialMode && !sender.isDestroyed?.(),
          () => { if (manager.activeStreams.get(topicId)?.requestId === requestId) manager.abort(topicId); });
        apiMessages[apiMessages.length - 1] = { role: 'user', content:
          '只调用一次 Terminal，按原文执行以下已确认的单步命令，不改写、不追加、不重试。结束后简述结果并等待用户决定。\n' + JSON.stringify(plan.command) };
      } else if (payload.verificationId) {
        verification = require('./ai/terminalVerification.cjs').current(target, topicId, followUp.requestId, payload.verificationId);
        const commands = verification.checks.filter((_, i) => verification.snapshot().results[i].state === 'pending').map(c => c.command).filter(Boolean);
        if (!commands.length) throw new Error('请手动核对人工检查项');
        apiMessages[apiMessages.length - 1] = { role: 'user', content: String(payload.userMessage?.content || '') +
          '\n仅允许逐条执行以下已确认的验证命令，每条一次。不要改写或补充命令，分别报告观察结果，不能代替用户确认恢复。\n' + JSON.stringify(commands) };
      }
    }
    const lastApiMsg = apiMessages.at(-1);
    if (boundTopic?.terminalTabId && boundTopic.agentId && boundTopic.agentId !== agentConfig.id)
      throw new Error('绑定智能体已变化，请重新选择');
    const boundTerminalId = terminalSessionId && !selected.hosts.length && !payload.compact
      && (topicId.startsWith('terminal:') || topicId.startsWith('legacy:') || boundTopic?.terminalTabId || resourceTarget?.kind === 'terminal')
      ? terminalSessionId : undefined;
    if (boundTopic?.terminalTabId && !selected.hosts.length && !payload.compact && !boundTerminalId)
      throw new Error('终端已断开，请重新连接后再发送');
    const checkSsh = () => {
      if (!boundTerminalId?.startsWith('ssh_')) return;
      const session = require('./sshService.cjs').getOwnedSession(boundTerminalId, sender);
      if (boundTopic?.terminalTabId) require('./terminalSessionState.cjs').assertTab(session, boundTopic.terminalTabId);
    };
    checkSsh();
    const terminalContext = normalizeTerminalContext(payload.terminalContext, boundTerminalId);
    if (terminalContext) {
      const service = boundTerminalId.startsWith('ssh_') ? require('./sshService.cjs') : require('./ptyService.cjs');
      service.getOwnedSession(boundTerminalId, sender);
    }
    let queuedInitialInput = false;
    if (inputRuntime.queue.pending(topicId, boundTerminalId).length && payload.userMessage && lastApiMsg?.role === 'user' &&
        !inputRuntime.queue.pending(topicId, boundTerminalId).some((r) => r.message.id === payload.userMessage.id)) {
      apiMessages.pop();
      queuedInitialInput = true;
      inputRuntime.queue.enqueue(topicId, { message: payload.userMessage, apiMessage: lastApiMsg, terminalContext }, boundTerminalId);
      publishInputs(topicId, sender);
    } else if (!payload.continue && terminalContext && lastApiMsg?.role === 'user') {
      apiMessages[apiMessages.length - 1] = withTerminalContext(lastApiMsg, terminalContext, boundTerminalId);
    }
    const streamCtx = {
      resourceTarget,
      diagnostic,
      diagnosisGuard: scoped ? checkTarget : undefined,
      planPreflight: plan?.preflight,
      authorizeCommand: plan ? plan.authorize : verification ? (command, callId) => {
        const current = require('./ai/terminalVerification.cjs').current(checkTarget(), topicId, followUp.requestId, payload.verificationId);
        current.authorize(requestId, command, callId);
      } : undefined,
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
      terminalContextEnabled: !plan && !diagnostic && boundTerminalId && payload.terminalContextEnabled === true,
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
      hasPending: () => inputRuntime.queue.pending(topicId, boundTerminalId).length > 0,
      consume: () => {
        checkSsh();
        const items = inputRuntime.queue.consume(topicId, requestId, { selectedHosts: selected.hosts, selectedSkillIds: selectedSkills.ids }, boundTerminalId);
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
        plan?.finish(donePayload.status !== 'aborted' && !donePayload.maxTurnsReached);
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
        plan?.finish(false);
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

    if (scoped) {
      const entry = manager.activeStreams.get(topicId);
      if (entry?.requestId === requestId) entry.acceptingInput = false;
      if (diagnostic) {
        heldEvidence.commit();
        const target = checkTarget();
        target.liveCase?.dispose();
        target.liveCase = heldEvidence.explain ? undefined : require('./ai/diagnosisCase.cjs').createCase(
          target, topicId, requestId, payload.userMessage.content, heldEvidence.evidence);
        target.lastDiagnosis = { topicId, requestId };
        delete target.verification;
      } else {
        if (plan) plan.commit();
        else if (checkTarget().liveCase?.plan.snapshot().continuous) checkTarget().liveCase.plan.stop('pause');
        if (!verification) delete checkTarget().verification;
      }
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
    if (topicId) {
      if (requestId && manager.activeStreams.get(topicId)?.requestId !== requestId) return false;
      return manager.abort(topicId);
    }
    if (requestId) {
      for (const [tid, entry] of manager.activeStreams.entries()) {
        if (entry.requestId === requestId) return manager.abort(tid);
      }
    }
    return false;
  });

  ipcMain.handle('ai:tool:allow_for_task', (event, payload) => {
    const { pendingTaskApproval, approveRequestApprovals } = require('./agentToolApproval.cjs');
    const entry = pendingTaskApproval(manager, event.sender, payload);
    if (!entry || (entry.chatMode !== 'normal' && entry.chatMode !== 'smart')) return false;

    const { topicId, requestId } = payload;
    entry.taskAuto = true;
    broadcastToTopic(manager, topicId, event.sender, 'agent:stream:task_auto', { requestId });
    approveRequestApprovals(requestId, { includeForced: true });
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
