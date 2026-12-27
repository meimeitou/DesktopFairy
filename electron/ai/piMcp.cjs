const { createHash } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { getServerById } = require('../mcpServerService.cjs');
const { initTransport, emitStatus, emitLog } = require('../mcpRuntimeService.cjs');
const { requestInlineToolApproval } = require('../agentTools.cjs');
const { shouldPromptForTool, resolveToolApprovalMode } = require('../agentBuiltinCatalog.cjs');
const { registerToolAbort, unregisterToolAbort } = require('../agentToolAbort.cjs');
const { normalizeMcpToolArgs, enhanceMcpToolDescription } = require('../mcpToolArgs.cjs');

const generations = new Map();
const serverConnections = new Map();
const topicSessions = new Map();

function invalidatePiMcpServer(id) {
  generations.set(id, (generations.get(id) || 0) + 1);
  for (const connection of serverConnections.get(id) || []) void connection.close().catch(() => {});
}

function serverName(id) {
  if (/^[a-z0-9_-]+$/.test(id) && !id.includes('__') && !id.startsWith('df_mcp_')) return id;
  return 'df_mcp_' + createHash('sha256').update(id).digest('hex').slice(0, 16);
}

function currentServer(entry) {
  const saved = getServerById(entry.server.id);
  if (!saved || saved.isActive === false || JSON.stringify(saved) !== entry.snapshot ||
      (generations.get(entry.server.id) || 0) !== entry.generation) {
    throw new Error('MCP 服务器已停用或配置已变化，请重新发起请求');
  }
  return saved;
}

function connectTransport(entry, transports) {
  const { server } = entry;
  const scope = new AsyncLocalStorage();
  const listeners = { message: new Set(), error: new Set(), close: new Set() };
  let transport;
  let closing;
  let closed = false;
  let opening;
  const notify = (kind, value) => {
    for (const fn of listeners[kind]) fn(value);
  };
  const add = (kind, fn) => {
    listeners[kind].add(fn);
    return () => listeners[kind].delete(fn);
  };
  const connection = {
    start() {
      opening = (async () => {
        if (closed) throw new Error('MCP 连接已关闭');
        currentServer(entry);
        emitStatus(server.id, 'connecting');
        transport = await initTransport(server, () => scope.getStore());
        if (closed) {
          await transport.close();
          throw new Error('MCP 连接已关闭');
        }
        transport.onmessage = (message) => {
          if (message.method === 'notifications/message') {
            const { level = 'info', logger = 'server', data } = message.params || {};
            emitLog(server, { timestamp: Date.now(), level, source: logger, message: typeof data === 'string' ? data : JSON.stringify(data) });
          }
          notify('message', message);
        };
        transport.onerror = (error) => notify('error', error);
        transport.onclose = () => notify('close');
        await transport.start();
      })().catch((error) => {
        if (!closed) emitStatus(server.id, 'error', error);
        throw error;
      });
      return opening;
    },
    send(message, { signal } = {}) {
      signal?.throwIfAborted();
      if (closed) throw new Error('MCP 连接已关闭');
      if (message.method === 'tools/call') currentServer(entry);
      if (message.method === 'notifications/initialized') emitStatus(server.id, 'connected');
      return scope.run(signal, () => transport.send(message));
    },
    setProtocolVersion(version) { transport?.setProtocolVersion?.(version); },
    onMessage(fn) { return add('message', fn); },
    onError(fn) { return add('error', fn); },
    onClose(fn) { return add('close', fn); },
    close() {
      if (closing) return closing;
      closed = true;
      transports.delete(connection);
      const connections = serverConnections.get(server.id);
      connections?.delete(connection);
      if (connections?.size === 0) serverConnections.delete(server.id);
      closing = (async () => {
        // Close even if an HTTP/SSE handshake is still waiting.
        if (transport) {
          try {
            if (transport.sessionId && transport.terminateSession) {
              await scope.run(AbortSignal.timeout(1000), () => transport.terminateSession());
            }
          } catch {
            // Some HTTP servers do not support DELETE; the local connection still closes.
            emitLog(server, { timestamp: Date.now(), level: 'debug', source: 'client', message: 'Could not end remote MCP session' });
          } finally {
            await transport.close();
          }
        }
        await opening?.catch(() => {});
      })().finally(() => {
        scope.disable();
        for (const group of Object.values(listeners)) group.clear();
      });
      return closing;
    },
  };
  transports.add(connection);
  if (!serverConnections.has(server.id)) serverConnections.set(server.id, new Set());
  serverConnections.get(server.id).add(connection);
  return connection;
}

function bindMcpTools(records, deps, runSignal) {
  const tools = [];
  const names = new Map();
  for (const { definition, entry, name } of records) {
    const server = entry.server;
    names.set(definition.name, { serverId: server.id, name });
    tools.push({
      ...definition,
      label: `${server.name}/${name}`,
      description: enhanceMcpToolDescription(server, { name, description: definition.description }),
      async execute(id, params, signal, onUpdate, ctx) {
        const controller = registerToolAbort(id);
        const signals = [runSignal, signal, controller?.signal].filter(Boolean);
        if (server.longRunning) signals.push(AbortSignal.timeout(600_000));
        const merged = AbortSignal.any(signals);
        try {
          deps.assertEnvironment?.();
          if (deps.agentConfig?.chatMode === "plan") throw new Error("只读模式禁止调用 MCP 工具");
          currentServer(entry);
          const args = normalizeMcpToolArgs(server, name, params);
          const display = { ...args, targetLabel: `${server.name} / ${name}` };
          const raw = JSON.stringify(display);
          deps.onToolArgs?.(id, definition.name, raw);
          if (!deps.getBypassApproval?.() && shouldPromptForTool(definition.name, resolveToolApprovalMode(deps.agentConfig), args)) {
            const call = { id, function: { name: definition.name } };
            const decision = await requestInlineToolApproval(call, { ...deps, signal: merged }, display, raw);
            if (decision === 'denied') {
              deps.onToolDenied?.(id);
              throw new Error('用户拒绝执行');
            }
            if (decision !== 'approved') throw new Error('工具调用已取消');
          } else {
            deps.safeSend?.('agent:stream:tool', {
              requestId: deps.requestId, toolCallId: id, toolName: definition.name, toolArgs: raw, status: 'running',
            });
          }
          merged.throwIfAborted();
          deps.assertEnvironment?.();
          currentServer(entry);
          emitLog(server, { timestamp: Date.now(), level: 'info', message: `Calling tool: ${name}`, source: 'client' });
          const result = await definition.execute(id, args, merged, onUpdate, ctx);
          emitLog(server, { timestamp: Date.now(), level: 'info', message: `Tool completed: ${name}`, source: 'client' });
          return result;
        } catch (error) {
          if (merged.aborted) throw new Error('工具调用已取消', { cause: error });
          throw error;
        } finally {
          unregisterToolAbort(id);
        }
      },
    });
  }
  return { tools, names };
}

function createTopicMcpSession(sdk, servers, modelRuntime, model) {
  const bound = new Map(servers.map((server) => [serverName(server.id), {
    server,
    snapshot: JSON.stringify(server),
    generation: generations.get(server.id) || 0,
  }]));
  const transports = new Set();
  const definitions = new Map();
  let closed = false;
  const config = [...bound].map(([name, { server }]) => ({
    name,
    scope: 'extension',
    source: 'DesktopFairy settings',
    config: {
      ...(server.baseUrl && server.type !== 'stdio'
        ? { url: server.baseUrl, headers: server.headers }
        : { command: server.command, args: server.args, env: server.env }),
      description: server.description,
      exposure: 'direct',
      ...(server.timeout ? { timeout: server.timeout } : {}),
    },
  }));

  const createNativeExtension = (logPath) => sdk.createMcpExtension({
    logPath,
    loadConfig: () => ({ servers: config, autoEnableCodemode: false, errors: [] }),
    createTransport(entry) {
      if (closed) throw new Error('MCP 会话已结束');
      const selected = bound.get(entry.name);
      if (!selected) throw new Error('MCP 服务器未与此智能体绑定');
      currentServer(selected);
      return connectTransport(selected, transports);
    },
  });


  let directory;
  let session;
  let shutdown;
  const ready = (async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'desktopfairy-pi-mcp-'));
    if (closed) return;
    const settingsManager = sdk.SettingsManager.inMemory();
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd: directory, agentDir: directory, settingsManager,
      noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true,
      extensionFactories: [(pi) => createNativeExtension(path.join(directory, 'mcp.log'))({
        ...pi,
        registerTool(definition) {
          const namespace = definition.namespace?.aliases?.[0];
          const entry = bound.get(namespace);
          if (!entry) return;
          const name = definition.label.slice(namespace.length + 1);
          if (definition.exposure === 'hidden' || entry.server.disabledToolNames?.includes(name)) {
            definitions.delete(definition.name);
          } else {
            definitions.set(definition.name, { definition, entry, name });
          }
          pi.registerTool(definition);
        },
      })],
    });
    await resourceLoader.reload();
    if (closed) return;
    const { errors } = resourceLoader.getExtensions();
    if (errors.length) throw new Error(errors[0].error);
    ({ session } = await sdk.createAgentSession({
      cwd: directory, agentDir: directory, settingsManager, resourceLoader,
      sessionManager: sdk.SessionManager.inMemory(), modelRuntime, model, tools: ['mcp__*'],
    }));
    if (closed) { session.dispose(); session = null; return; }
    await session.bindExtensions({});
    // Let Pi wait for discovery without submitting a prompt to a model.
    if (!closed) await session.extensionRunner.emitBeforeAgentStart(
      { messageType: 'user', prompt: '' },
      { cwd: directory, selectedTools: [] },
    );
  })();

  return {
    ready,
    definitions,
    close() {
      if (shutdown) return shutdown;
      closed = true;
      shutdown = (async () => {
        await Promise.allSettled([...transports].map((transport) => transport.close()));
        await ready.catch(() => {});
        try {
          if (session) await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
        } finally {
          session?.dispose();
          if (directory) await rm(directory, { recursive: true, force: true });
        }
      })();
      return shutdown;
    },
  };
}

function closeTopicMcp(topicId) {
  const previous = topicSessions.get(topicId);
  topicSessions.delete(topicId);
  return previous?.runtime.close();
}

function closeAllTopicMcp() {
  return Promise.allSettled([...topicSessions.keys()].map(closeTopicMcp));
}

async function getTopicMcpTools(sdk, { topicId, servers, modelRuntime, model, deps, signal }) {
  const key = JSON.stringify(servers.map((server) => [server, generations.get(server.id) || 0]));
  let entry = topicSessions.get(topicId);
  if (entry && entry.key !== key) {
    await closeTopicMcp(topicId);
    entry = undefined;
  }
  signal.throwIfAborted();
  if (!servers.length) return bindMcpTools([], deps, signal);
  if (!entry) {
    entry = { key, runtime: createTopicMcpSession(sdk, servers, modelRuntime, model) };
    topicSessions.set(topicId, entry);
  }
  let abort;
  try {
    await Promise.race([entry.runtime.ready, new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    })]);
    signal.throwIfAborted();
    if (topicSessions.get(topicId) !== entry) throw new Error('MCP 会话已关闭');
    return bindMcpTools(entry.runtime.definitions.values(), deps, signal);
  } catch (error) {
    if (!signal.aborted && topicSessions.get(topicId) === entry) void closeTopicMcp(topicId)?.catch(() => {});
    throw error;
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}

module.exports = { getTopicMcpTools, invalidatePiMcpServer, closeTopicMcp, closeAllTopicMcp };
