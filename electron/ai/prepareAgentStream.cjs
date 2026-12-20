const { resolveAgentEnvironment } = require('../agentEnvironment.cjs');
const { createPiAgentStream } = require('./piAgent.cjs');
const { getBuiltinTools, buildAgentToolDeps } = require('./agentStreamShared.cjs');
const {
  buildAgentSystemPrompt,
  getCurrentWebSearchConfig,
} = require('../agentService.cjs');
const { getServersByIds } = require('../mcpServerService.cjs');
const settingsSnapshot = require('../settingsSnapshot.cjs');
const { createTerminalContextTool } = require('./terminalContext.cjs');

function abortIfNeeded(signal) {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
}

/**
 * Create the Pi stream for the current topic and agent configuration.
 */
function createAgentTextStream(ctx) {
  return async () => {
    const {
      manager,
      topicId,
      requestId,
      terminalSessionId,
      sender,
      agentConfig,
      apiConfig,
      apiMessages,
      knowledgeBaseIds,
      maxTurns,
      bridge,
      legacySend,
      getWindows,
      parentWindow,
      hostConversationService,
      protectedDir,
    } = ctx;

    const entry = manager.activeStreams.get(topicId);
    const signal = entry?.controller?.signal;
    abortIfNeeded(signal);

    const environment = resolveAgentEnvironment({
      topicId,
      terminalSessionId,
      sender,
      hostConversationService,
      selectedHosts: ctx.selectedHosts,
    });
    const { context, hostRuntime } = environment;
    const readOnly = agentConfig.chatMode === "plan";
    const mcpServers = ctx.compact || readOnly ? [] : getServersByIds(agentConfig.mcpServerIds);

    const terminalState = environment.getTerminalState ? await environment.getTerminalState() : null;
    abortIfNeeded(signal);
    const builtinTools = getBuiltinTools(agentConfig, context, knowledgeBaseIds);

    const enabledToolNames = builtinTools.map((t) => t.function.name === 'TodoWrite' ? 'todo' : t.function.name);
    const hostInfo = hostRuntime?.hostId
      ? {
          defaultHostName: hostRuntime.hostName,
          defaultHostUser: hostRuntime.hostUser,
          cwd: hostRuntime.getCwd(hostRuntime.topicId, hostRuntime.hostId) || '',
        }
      : null;
    const baseSystemPrompt = buildAgentSystemPrompt(
      agentConfig,
      context,
      terminalState,
      enabledToolNames,
      settingsSnapshot.getSnapshot()?.sshHosts || [],
      hostInfo,
      knowledgeBaseIds.length
        ? require('../knowledge/vaultService.cjs').listBases()
          .filter((base) => knowledgeBaseIds.includes(base.id))
          .map((base) => ({ id: base.id, name: base.name }))
        : [],
    );

    const selectedHostsPrompt = require('../hostSelection.cjs').buildSelectedHostsPrompt(hostRuntime?.selectedHosts);
    const terminalContextTool = (context === 'terminal' || context === 'terminal-remote') && ctx.terminalContextEnabled && !ctx.compact
      ? createTerminalContextTool({
        sender, topicId, sessionId: terminalSessionId, assertValid: environment.assertValid,
        initialContext: ctx.queuedInitialInput ? undefined : ctx.terminalContext, runSignal: signal,
      })
      : undefined;
    const systemPrompt = [baseSystemPrompt, ctx.selectedSkillsPrompt, selectedHostsPrompt,
      terminalContextTool && '需要查看当前终端的最新输出时，可调用 terminal_context。'].filter(Boolean).join('\n\n');

    const toolDeps = buildAgentToolDeps({
      topicId,
      requestId,
      agentConfig,
      knowledgeBaseIds,
      signal,
      getWindows,
      parentWindow,
      sender,
      safeSend: (channel, data) => {
        if (channel === 'agent:stream:tool') bridge.recordApprovalOutcome(data);
        legacySend(channel, data);
      },
      getBypassApproval: () => entry?.taskAuto === true,
      onApprovalWaitStart: () => {
        const live = manager.activeStreams.get(topicId);
        if (live?.idle) manager.extendIdleForApproval(topicId, live.idle);
      },
      webSearchConfig: getCurrentWebSearchConfig(),
      terminalSessionId: context === 'host' ? undefined : terminalSessionId,
      suppressToolDoneEvent: true,
      onToolDenied: bridge.markDenied,
      onToolArgs: bridge.setToolArgs,
      context,
      hostRuntime,
      assertEnvironment: environment.assertValid,
      protectedDir,
      selectedSkillIds: ctx.selectedSkillIds,
    });

    return createPiAgentStream({
      messages: apiMessages,
      topicId,
      compact: ctx.compact,
      continueRun: ctx.continueRun,
      contextEpoch: ctx.contextEpoch,
      rewindMessageId: ctx.rewindMessageId,
      userMessageId: ctx.userMessageId,
      extensionSettings: !readOnly && context === 'local' ? settingsSnapshot.getSnapshot()?.piExtensions : undefined,
      queuedInitialInput: ctx.queuedInitialInput,
      inputs: ctx.inputs,
      systemPrompt,
      apiConfig,
      toolDefinitions: builtinTools,
      terminalContextTool,
      mcpServers,
      toolDeps,
      maxTurns,
      reasoningEffort: agentConfig.reasoningEffort,
      signal,
    });
  };
}

module.exports = {
  createAgentTextStream,
};
