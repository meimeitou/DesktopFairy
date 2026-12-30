const path = require('node:path');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { requestInlineToolApproval } = require('../agentTools.cjs');
const { registerToolAbort, unregisterToolAbort } = require('../agentToolAbort.cjs');
const { getTopicMcpTools } = require('./piMcp.cjs');
const { createPiLocalTools, PI_LOCAL_TOOL_NAMES } = require('./piLocalTools.cjs');
const { bindPiExtensionUi } = require('./piExtensionUi.cjs');
const { allowsDiagnosisTool } = require('./builtinToolScope.cjs');
const { buildToolSet } = require('./buildToolSet.cjs');
const { resolveContextWindow } = require('./contextWindow.cjs');
const { createToolResultStore } = require('./toolResultStore.cjs');
const { formatAnthropicHost, formatOllamaHost, formatOpenAIHost } = require('./providerModel.cjs');
const { ZERO_COST, toPiMessages } = require('./piMessages.cjs');
const { openPiHistory, retainPiSession } = require('./piSessionHistory.cjs');
const { CLAUDE_CODE_BUILTIN_TOOLS } = require('../agentBuiltinCatalog.cjs');

const PROVIDER = 'desktopfairy';
const TODO_PATH = path.join(__dirname, 'piTodoExtension.ts');

function providerConfig(apiConfig, contextWindow, thinkingLevel) {
  const { providerType, apiHost, modelName } = apiConfig;
  const api = providerType === 'anthropic' ? 'anthropic-messages'
    : providerType === 'openai-response' ? 'openai-responses' : 'openai-completions';
  const baseUrl = providerType === 'anthropic' ? formatAnthropicHost(apiHost).replace(/\/v1$/, '')
    : providerType === 'ollama' ? formatOpenAIHost(formatOllamaHost(apiHost)) : formatOpenAIHost(apiHost);
  return {
    api, baseUrl, apiKey: 'desktopfairy-managed-credentials',
    models: [{
      id: modelName, name: modelName, cost: ZERO_COST, input: ['text', 'image'],
      reasoning: api === 'openai-responses' || (providerType === 'openai' && thinkingLevel !== 'off'),
      contextWindow,
      maxTokens: Math.min(16384, Math.floor(contextWindow * 0.2)),
      ...(api === 'openai-completions' ? { compat: { supportsStore: false, supportsDeveloperRole: false } } : {}),
    }],
  };
}

function toolDefinitionsForPi(sdk, definitions, deps, contextWindow, displayResults) {
  const nativeTools = createPiLocalTools(sdk, deps);
  definitions = definitions.filter(({ function: { name } }) =>
    name !== 'TodoWrite' && (!PI_LOCAL_TOOL_NAMES.includes(name) || nativeTools.has(name)));
  const resultStore = createToolResultStore({ topicId: deps.topicId });
  const tools = buildToolSet(definitions, {
    ...deps, resultStore, contextWindow, nativeTools,
    onDisplayResult: (id, output) => displayResults.set(id, output),
  });
  return Object.entries(tools).map(([name, tool]) => ({
    ...nativeTools.get(name),
    // One interactive shell has a single input stream and command capture.
    ...(name === 'Terminal' ? { executionMode: 'sequential' } : {}),
    name,
    label: name,
    description: tool.description,
    parameters: tool.inputSchema,
    async execute(toolCallId, args, signal) {
      const output = await tool.execute(args, { toolCallId, abortSignal: signal });
      if (nativeTools.has(name) && Array.isArray(output.content)) {
        const text = output.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
        const preview = { ok: true, [name === 'bash' ? 'output' : 'content']: text };
        if (name === 'edit' && output.details?.diff) preview.diff = output.details.diff;
        displayResults.set(toolCallId, preview);
        return output;
      }
      return { content: [{ type: 'text', text: JSON.stringify(output) }], details: { output } };
    },
  }));
}

function approvalExtension(toolDeps, signal, appTools, extensionTools) {
  return (pi) => pi.on('tool_call', async (event) => {
    if (appTools.has(event.toolName) || (event.toolName === 'todo' && extensionTools.has('todo'))) return;
    if (!extensionTools.has(event.toolName)) return { block: true, reason: '该工具未由当前会话启用' };
    const call = { id: event.toolCallId, function: { name: event.toolName } };
    const controller = registerToolAbort(event.toolCallId);
    const mergedSignal = controller ? AbortSignal.any([signal, controller.signal]) : signal;
    try {
      const decision = await requestInlineToolApproval(
        call, { ...toolDeps, signal: mergedSignal }, event.input, JSON.stringify(event.input), { force: true },
      );
      if (decision === 'approved' && !mergedSignal.aborted) return;
      toolDeps.onToolDenied?.(event.toolCallId);
      return { block: true, reason: decision === 'denied' ? '用户拒绝执行' : '工具调用已取消' };
    } finally {
      unregisterToolAbort(event.toolCallId);
    }
  });
}

async function createPiAgentStream({
  messages, topicId, compact, continueRun, contextEpoch, rewindMessageId, userMessageId,
  extensionSettings, memoryContext, queuedInitialInput, inputs, systemPrompt, apiConfig,
  toolDefinitions, terminalContextTool, toolDeps, mcpServers = [], maxTurns, reasoningEffort, signal,
}) {
  const sdk = await import('@earendil-works/pi-coding-agent');
  signal?.throwIfAborted();
  const abort = new AbortController();
  const runSignal = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
  const usage = { promptTokens: 0, completionTokens: 0 };
  let finishUsage;
  const usagePromise = new Promise((resolve) => { finishUsage = resolve; });

  return { usagePromise, stream: new ReadableStream({
    async start(controller) {
      const push = (chunk) => {
        if (!runSignal.aborted) controller.enqueue(chunk);
      };
      let session;
      let scratch;
      const releaseSession = retainPiSession(topicId);
      const stop = () => { void session?.abort(); };
      try {
        scratch = await mkdtemp(path.join(tmpdir(), 'desktopfairy-pi-'));
        const contextWindow = resolveContextWindow(apiConfig.modelName, apiConfig.contextWindow);
        const thinkingLevel = ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(reasoningEffort) ? reasoningEffort : 'off';
        const { modelRuntime, model } = await createModel(sdk, scratch, apiConfig, contextWindow, thinkingLevel);

        const mcp = compact || toolDeps.diagnostic || toolDeps.diagnosisGuard ? undefined : await getTopicMcpTools(sdk, {
          topicId, servers: mcpServers, modelRuntime, model, deps: toolDeps, signal: runSignal,
        });
        toolDeps.getMcpTools = mcp ? () => mcp.names : undefined;
        const displayResults = new Map();
        const customTools = toolDeps.diagnostic ? [] : [
          ...toolDefinitionsForPi(sdk, toolDefinitions, toolDeps, contextWindow, displayResults)
            .filter((tool) => allowsDiagnosisTool(tool.name, toolDeps)),
          ...(terminalContextTool ? [terminalContextTool] : []),
          ...(mcp?.tools || []),
        ];
        const appTools = new Set(customTools.map((tool) => tool.name));
        const extensionTools = new Set();
        const todoEnabled = toolDefinitions.some((tool) => tool.function.name === 'TodoWrite');
        const entries = Array.isArray(extensionSettings) ? extensionSettings : [];
        const extensionFactories = [approvalExtension(toolDeps, runSignal, appTools, extensionTools)];
        if (memoryContext && !compact && !toolDeps.diagnostic && !toolDeps.diagnosisGuard) {
          const { loadMemory, createMemoryExtension } = require('./plugins/piMemory.cjs');
          const directory = path.join(scratch, 'memory');
          const library = await loadMemory(sdk, directory);
          extensionFactories.push(createMemoryExtension({ library, directory, context: memoryContext, deps: toolDeps, signal: runSignal }));
        }
        const selectedExtensions = entries
          .filter((entry) => entry?.enabled === true && typeof entry.path === 'string' && path.isAbsolute(entry.path))
          .map((entry) => entry.path);
        const settingsManager = sdk.SettingsManager.inMemory({
          compaction: {
            enabled: true,
            reserveTokens: Math.min(16384, Math.floor(contextWindow * 0.2)),
            keepRecentTokens: Math.min(20000, Math.floor(contextWindow * 0.3)),
          },
          retry: { enabled: true, maxRetries: 1 },
        });
        const { loadPiSkills } = require('../agentSkillService.cjs');
        const skillResources = toolDeps.diagnostic || toolDeps.diagnosisGuard
          ? { skills: [] } : loadPiSkills(sdk, toolDeps.sessionEnabledSkillIds);
        const nativeSkillReader = appTools.has('read') || appTools.has('bash');
        // Pi renders its catalog automatically when a local file reader is available.
        const skillCatalog = !nativeSkillReader && appTools.has('Skills')
          ? sdk.formatSkillsForPrompt(skillResources.skills, 'indirect').trim()
          : '';
        const prompt = skillCatalog
          ? [systemPrompt, '通过 Skills(action="load") 加载目录中的技能。', skillCatalog].join('\n\n')
          : systemPrompt;
        const resourceLoader = new sdk.DefaultResourceLoader({
          cwd: scratch, agentDir: scratch, settingsManager, systemPrompt: prompt,
          noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true,
          additionalSkillPaths: skillResources.skills.map(({ filePath }) => filePath),
          additionalExtensionPaths: [...new Set([...(todoEnabled ? [TODO_PATH] : []), ...selectedExtensions])],
          extensionFactories,
        });
        await resourceLoader.reload();
        const { extensions, errors } = resourceLoader.getExtensions();
        if (errors.length) throw new Error(`Pi 插件加载失败：${errors[0].error}`);
        const reserved = new Set([
          ...CLAUDE_CODE_BUILTIN_TOOLS.map(({ id }) => id), ...appTools, ...PI_LOCAL_TOOL_NAMES, 'powershell', 'terminal_context',
        ]);
        for (const extension of extensions) {
          for (const name of extension.tools.keys()) {
            if (name.startsWith('mcp__') || (name === 'todo' && extension.resolvedPath !== TODO_PATH) || reserved.has(name) || extensionTools.has(name)) throw new Error(`Pi 插件工具名称冲突：${name}`);
            extensionTools.add(name);
          }
        }
        const history = toPiMessages(messages, model);
        const latest = !compact && !continueRun && !queuedInitialInput && history.at(-1)?.role === 'user' ? history.pop() : null;
        const sessionManager = openPiHistory(sdk, { topicId, cwd: scratch, history, contextEpoch, rewindMessageId });
        ({ session } = await sdk.createAgentSession({
          cwd: scratch, agentDir: scratch, settingsManager, resourceLoader, sessionManager, modelRuntime, model,
          customTools, tools: [...appTools, ...extensionTools],
          ...(toolDeps.diagnostic ? { noTools: "all" } : {}),
          thinkingLevel,
        }));
        runSignal.throwIfAborted();
        runSignal.addEventListener('abort', stop, { once: true });
        await session.bindExtensions({
          onError: ({ error }) => push({ type: 'error', errorText: String(error) }),
          ...(!compact && {
            uiContext: bindPiExtensionUi(session.extensionRunner.getUIContext(), toolDeps, runSignal),
          }),
        });
        if ((toolDeps.diagnostic || toolDeps.diagnosisGuard) && session.getActiveToolNames().some((name) => !appTools.has(name))) throw new Error('排障工具隔离失败');
        session.setSteeringMode('all');
        session.setFollowUpMode('all');

        let turns = 0;
        let limited = false;
        let lastError;
        let segment = 0;
        const consume = () => {
          const pending = inputs?.consume();
          if (pending?.items.length) push({ type: 'agent-input', items: pending.items });
          return pending?.messages || [];
        };
        const finishPiTurn = session.agent.finishTurn;
        session.agent.finishTurn = async (turn, turnSignal) => {
          const decision = await finishPiTurn?.(turn, turnSignal);
          const { message } = turn;
          if (message.stopReason === 'error' || message.stopReason === 'aborted') return;
          turns++;
          if (turns >= maxTurns) {
            limited = message.stopReason === 'toolUse' || !!inputs?.hasPending();
            return { action: 'end' };
          }
          for (const input of consume()) {
            session.agent.steer(input);
          }
          return decision;
        };
        session.subscribe((event) => {
          if (event.type === 'turn_start') segment++;
          if (event.type === 'message_update') {
            const delta = event.assistantMessageEvent;
            if (delta.type === 'text_delta') push({
              type: 'text-delta', id: `pi:${toolDeps.requestId}:${segment}:${delta.contentIndex}`, delta: delta.delta,
            });
            if (delta.type === 'thinking_delta') push({ type: 'reasoning-delta', delta: delta.delta });
          }
          if (event.type === 'tool_execution_start') {
            push({ type: 'tool-input-available', toolCallId: event.toolCallId, toolName: event.toolName, input: event.args });
          }
          if (event.type === 'tool_execution_end') {
            const details = event.result?.details;
            let output = displayResults.get(event.toolCallId) ?? details?.output ?? event.result;
            if (event.toolName === 'todo' && Array.isArray(details?.todos)) {
              output = { ...details, todos: details.todos.map(({ id, text, done }) => ({ id, content: text, status: done ? 'completed' : 'pending' })) };
            } else if (mcp?.names.has(event.toolName)) {
              output = { ok: !event.isError, content: event.result?.content?.filter((part) => part.type === 'text').map((part) => part.text).join('\n') };
            }
            displayResults.delete(event.toolCallId);
            push(event.isError && !extensionTools.has(event.toolName)
              ? { type: 'tool-output-error', toolCallId: event.toolCallId, errorText: event.result?.content?.[0]?.text }
              : { type: 'tool-output-available', toolCallId: event.toolCallId, toolName: event.toolName, output });
          }
          if (event.type === 'turn_end') {
            const turnUsage = event.message.usage;
            usage.promptTokens += (turnUsage?.input || 0) + (turnUsage?.cacheRead || 0) + (turnUsage?.cacheWrite || 0);
            usage.completionTokens += turnUsage?.output || 0;
            lastError = event.message.stopReason === 'error' ? event.message.errorMessage || 'Pi 请求失败' : undefined;
          }
        });
        const submit = ({ content }) => session.prompt(
          content.filter((part) => part.type === 'text').map((part) => part.text).join('\n'),
          { images: content.filter((part) => part.type === 'image'), expandPromptTemplates: false },
        );
        runSignal.throwIfAborted();
        if (compact) {
          try {
            const result = await session.compact();
            if (result.summary) push({ type: 'text-delta', id: `pi:${toolDeps.requestId}:compact`, delta: result.summary });
          } catch (error) {
            if (error.message !== 'Nothing to compact (session too small)') throw error;
            push({ type: 'text-delta', id: `pi:${toolDeps.requestId}:compact`, delta: '当前会话没有可压缩的上下文。' });
          }
        } else if (latest) {
          if (userMessageId) sessionManager.appendCustomEntry('desktopfairy-user', userMessageId);
          await submit(latest);
        } else if (continueRun && !inputs?.hasPending()) {
          await session.prompt('请继续完成上一条请求。', { expandPromptTemplates: false });
        }
        while (!compact && !lastError && !runSignal.aborted && turns < maxTurns && inputs?.hasPending()) {
          const pending = consume();
          if (!pending.length) break;
          for (const input of pending.slice(1)) {
            session.agent.followUp(input);
          }
          await submit(pending[0]);
        }
        inputs?.seal();
        if (lastError) push({ type: 'error', errorText: lastError });
        push({ type: 'finish', finishReason: limited || (turns >= maxTurns && inputs?.hasPending()) ? 'tool-calls' : 'stop' });
      } catch (error) {
        push({ type: 'error', errorText: error.message || String(error) });
      } finally {
        inputs?.seal();
        runSignal.removeEventListener('abort', stop);
        finishUsage(usage);
        if (!abort.signal.aborted) controller.close();
        try {
          session?.dispose();
        } finally {
          releaseSession();
          if (scratch) await rm(scratch, { recursive: true, force: true });
        }
      }
    },
    cancel: () => abort.abort(),
  }) };
}

async function createModel(sdk, scratch, apiConfig, contextWindow = resolveContextWindow(apiConfig.modelName, apiConfig.contextWindow), thinkingLevel = 'off') {
  const modelRuntime = await sdk.ModelRuntime.create({ agentDir: scratch });
  modelRuntime.registerProvider(PROVIDER, providerConfig(apiConfig, contextWindow, thinkingLevel));
  await modelRuntime.setRuntimeApiKey(PROVIDER, apiConfig.apiKey || 'no-key');
  const model = modelRuntime.getModel(PROVIDER, apiConfig.modelName);
  if (!model) throw new Error('Pi 未能加载当前模型');
  return { modelRuntime, model };
}

module.exports = { createPiAgentStream, createModel };
