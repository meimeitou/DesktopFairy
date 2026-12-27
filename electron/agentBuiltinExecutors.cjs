const { readSettings, writeSettings } = require('./settingsStorage.cjs');
const path = require('path');
// Electron is main-process-only; keep its import lazy for unit tests.
let _app = null;
function getApp() {
  if (_app === null) _app = require('electron').app;
  return _app;
}
const { TerminalBusyError } = require('./terminalControl.cjs');
const { resolveBashTimeoutSec } = require('./bashTimeout.cjs');

const { executeWebSearch, executeWebFetch } = require('./ai/piWebTools.cjs');

function broadcastSettingsUpdated(settings, getWindows) {
  let revision;
  try {
    const { setSnapshot } = require('./settingsSnapshot.cjs');
    revision = setSnapshot(settings);
  } catch {
    /* optional */
  }
  const payload =
    typeof revision === 'number' ? { settings, revision } : settings;
  for (const win of getWindows?.() || []) {
    try {
      if (win && !win.isDestroyed()) {
        win.webContents.send('settings:updated', payload);
      }
    } catch {
      /* window gone */
    }
  }
}

function ok(data) {
  return JSON.stringify({ ok: true, ...data });
}

function fail(message) {
  return JSON.stringify({ ok: false, error: message });
}

function toolUpdateProfile(args, deps) {
  const field = args?.field;
  const action = args?.action;
  const content = String(args?.content ?? '').trim();

  if (field !== 'soul' && field !== 'user') return fail('field must be "soul" or "user"');
  if (action !== 'replace' && action !== 'append') return fail('action must be "replace" or "append"');
  if (!content) return fail('content must not be empty');

  const settingsPath = path.join(getApp().getPath('userData'), 'da_settings.json');
  let settings;
  try {
    settings = readSettings(settingsPath);
  } catch {
    return fail('Could not read settings');
  }

  const agentId = deps?.agentConfig?.id;
  const agents = Array.isArray(settings.agents) ? settings.agents : null;
  const agent =
    agents && agentId
      ? agents.find((a) => a && typeof a === 'object' && a.id === agentId)
      : null;
  if (!agent) return fail('智能体配置不存在或已删除');
  if (action === 'replace') {
    agent[field] = content;
  } else {
    const existing = typeof agent[field] === 'string' ? agent[field] : '';
    agent[field] = existing ? existing.trimEnd() + '\n\n' + content : content;
  }

  try {
    writeSettings(settingsPath, settings);
  } catch {
    return fail('Could not write settings');
  }

  broadcastSettingsUpdated(settings, deps.getWindows);

  const label = field === 'soul' ? 'SOUL.md' : 'USER.md';
  const verb = action === 'replace' ? '已替换' : '已追加到';
  return ok({ message: `${verb} ${label}`, field, action });
}


function unbindMcpServerFromAgent(serverId, deps) {
  const settingsPath = path.join(getApp().getPath('userData'), 'da_settings.json');
  let settings;
  try {
    settings = readSettings(settingsPath);
  } catch {
    return;
  }
  const agentId = deps?.agentConfig?.id;
  const agents = Array.isArray(settings.agents) ? settings.agents : null;
  const agent =
    agents && agentId
      ? agents.find((a) => a && typeof a === 'object' && a.id === agentId)
      : null;
  if (!agent) return;
  const ids = Array.isArray(agent.mcpServerIds) ? agent.mcpServerIds : [];
  agent.mcpServerIds = ids.filter((id) => id !== serverId);
  try {
    writeSettings(settingsPath, settings);
  } catch {
    return;
  }
  broadcastSettingsUpdated(settings, deps.getWindows);
}

function bindMcpServerToAgent(serverId, deps) {
  const settingsPath = path.join(getApp().getPath('userData'), 'da_settings.json');
  let settings;
  try {
    settings = readSettings(settingsPath);
  } catch {
    return;
  }
  const agentId = deps?.agentConfig?.id;
  const agents = Array.isArray(settings.agents) ? settings.agents : null;
  const agent =
    agents && agentId
      ? agents.find((a) => a && typeof a === 'object' && a.id === agentId)
      : null;
  if (!agent) return;
  const ids = Array.isArray(agent.mcpServerIds) ? agent.mcpServerIds : [];
  if (ids.includes(serverId)) return;
  agent.mcpServerIds = [...ids, serverId];
  try {
    writeSettings(settingsPath, settings);
  } catch {
    return;
  }
  broadcastSettingsUpdated(settings, deps.getWindows);
}

async function toolMcpManager(args, deps = {}) {
  const action = String(args?.action || '').trim();
  if (!action) return fail('action required');

  const { listServers, getServerById, upsertServer, deleteServer } = require('./mcpServerService.cjs');
  const {
    getOrCreateClient,
    stopServer,
    restartServer,
    removeServer,
    closeClientsForServerId,
    checkConnectivity,
    getStatus,
    getServerLogs,
  } = require('./mcpRuntimeService.cjs');

  const agentConfig = deps.agentConfig || {};
  const boundIds = new Set(agentConfig.mcpServerIds || []);
  const mcpTools = [...(deps.getMcpTools?.() || [])];
  const connectedIds = new Set(mcpTools.map(([, tool]) => tool.serverId));

  function summarize(server) {
    if (!server) return null;
    const status = getStatus(server.id) || { state: 'disabled' };
    const isBound = boundIds.has(server.id);
    return {
      id: server.id,
      name: server.name,
      type: server.type || (server.command ? 'stdio' : 'sse'),
      isActive: server.isActive !== false,
      installSource: server.installSource || 'manual',
      command: server.command || '',
      args: server.args || [],
      baseUrl: server.baseUrl || '',
      description: server.description || '',
      reference: server.reference || '',
      bound: isBound,
      // Whether tools from this server can be called in the current session.
      sessionAvailable: isBound && connectedIds.has(server.id),
      status: status.state,
      lastError: status.lastError || undefined,
    };
  }

  if (action === 'list') {
    const servers = listServers();
    return ok({ servers: servers.map(summarize) });
  }

  if (action === 'status') {
    const serverId = String(args?.serverId || '').trim();
    if (!serverId) return fail('serverId required');
    const server = getServerById(serverId);
    if (!server) return fail(`MCP server ${serverId} not found`);
    const status = getStatus(server.id) || { state: 'disabled' };
    let logs = [];
    try {
      logs = (await getServerLogs(server.id)).slice(-10);
    } catch {
      /* ignore */
    }
    return ok({ server: summarize(server), status, logs });
  }

  if (action === 'tools') {
    const serverId = String(args?.serverId || '').trim();
    if (!serverId) return fail('serverId required');
    const server = getServerById(serverId);
    if (!server) return fail(`MCP server ${serverId} not found`);
    if (server.isActive === false) return fail(`MCP server ${server.name} is disabled`);
    // Whether this server's tools are registered in the current agent session.
    const sessionAvailable = connectedIds.has(serverId);
    try {
      const client = await getOrCreateClient(server);
      const { tools } = await client.listTools();
      return ok({
        serverId: server.id,
        serverName: server.name,
        sessionAvailable,
        ...(sessionAvailable === false && {
          sessionNote:
            `Server connected now but was unavailable at session start — tools like mcp__${serverId}__<name> are NOT callable this turn. Use McpManager restart then retry your request.`,
        }),
        tools: (tools || []).map((t) => ({
          name: t.name,
          fullToolName: mcpTools.find(([, tool]) => tool.serverId === serverId && tool.name === t.name)?.[0],
          description: t.description || '',
          inputSchema: t.inputSchema || { type: 'object', properties: {} },
        })),
      });
    } catch (e) {
      return fail(`Failed to list tools: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (action === 'enable') {
    const serverId = String(args?.serverId || '').trim();
    if (!serverId) return fail('serverId required');
    const server = getServerById(serverId);
    if (!server) return fail(`MCP server ${serverId} not found`);
    upsertServer({ ...server, isActive: true });
    try {
      await checkConnectivity(server.id);
    } catch {
      /* status reflects error */
    }
    return ok({ server: summarize(getServerById(server.id)), message: 'enabled' });
  }

  if (action === 'disable') {
    const serverId = String(args?.serverId || '').trim();
    if (!serverId) return fail('serverId required');
    const server = getServerById(serverId);
    if (!server) return fail(`MCP server ${serverId} not found`);
    upsertServer({ ...server, isActive: false });
    await stopServer(server.id);
    return ok({ server: summarize(getServerById(server.id)), message: 'disabled' });
  }

  if (action === 'restart') {
    const serverId = String(args?.serverId || '').trim();
    if (!serverId) return fail('serverId required');
    const server = getServerById(serverId);
    if (!server) return fail(`MCP server ${serverId} not found`);
    if (server.isActive === false) return fail(`MCP server ${server.name} is disabled; enable it first`);
    try {
      await restartServer(server.id);
    } catch (e) {
      return fail(`Restart failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return ok({ server: summarize(getServerById(server.id)), message: 'restarted' });
  }

  if (action === 'stop') {
    const serverId = String(args?.serverId || '').trim();
    if (!serverId) return fail('serverId required');
    const server = getServerById(serverId);
    if (!server) return fail(`MCP server ${serverId} not found`);
    await stopServer(server.id);
    return ok({ server: summarize(getServerById(server.id)), message: 'stopped' });
  }

  if (action === 'add') {
    const server = args?.server && typeof args.server === 'object' ? args.server : null;
    if (!server) return fail('server object required');
    const name = String(server.name || args?.name || '').trim();
    if (!name) return fail('server.name required');
    if (!server.command?.trim() && !server.baseUrl?.trim()) {
      return fail('server.command (stdio) or server.baseUrl (sse/streamableHttp) required');
    }
    const id = String(server.id || `mcp_${Date.now().toString(36)}`);
    const next = {
      ...server,
      id,
      name,
      installSource: 'manual',
      isActive: server.isActive !== false,
    };
    upsertServer(next);
    if (next.isActive) {
      try {
        await checkConnectivity(id);
      } catch {
        /* status reflects error */
      }
    }
    try {
      bindMcpServerToAgent(id, deps);
    } catch {
      /* non-fatal */
    }
    return ok({ server: summarize(getServerById(id)), message: 'added' });
  }

  if (action === 'edit') {
    const serverId = String(args?.serverId || '').trim();
    if (!serverId) return fail('serverId required');
    const existing = getServerById(serverId);
    if (!existing) return fail(`MCP server ${serverId} not found`);
    const patch = args?.server && typeof args.server === 'object' ? args.server : {};
    const isBuiltin = existing.installSource === 'builtin';
    const merged = {
      ...existing,
      ...patch,
      id: existing.id,
      installSource: existing.installSource || 'manual',
      command: isBuiltin ? existing.command : (patch.command ?? existing.command),
      args: Array.isArray(patch.args) ? patch.args : (patch.args ?? existing.args),
    };
    upsertServer(merged);
    await closeClientsForServerId(existing.id);
    if (merged.isActive !== false) {
      try {
        await checkConnectivity(existing.id);
      } catch {
        /* status reflects error */
      }
    }
    return ok({ server: summarize(getServerById(existing.id)), message: 'edited' });
  }

  if (action === 'remove') {
    const serverId = String(args?.serverId || '').trim();
    if (!serverId) return fail('serverId required');
    const existing = getServerById(serverId);
    if (!existing) return fail(`MCP server ${serverId} not found`);
    await removeServer(serverId);
    deleteServer(serverId);
    try {
      unbindMcpServerFromAgent(serverId, deps);
    } catch {
      /* non-fatal */
    }
    return ok({ serverId, message: 'removed' });
  }

  return fail(`Unknown action: ${action}`);
}


async function toolTerminal(args, deps = {}) {
  const command = String(args?.command || '').trim();
  if (!command) return fail('command required');
  if (!deps.terminalSessionId) return fail('终端会话未绑定，请打开终端后重试');

  const timeoutSec = resolveBashTimeoutSec(args?.timeout);
  let terminalResult;
  try {
    const { createBashTool } = await import('@earendil-works/pi-coding-agent');
    const { runCommandInRenderer } = require('./terminalAgentService.cjs');
    const bash = createBashTool('/', { operations: {
      async exec(commandToRun, _cwd, { onData, signal, timeout }) {
        terminalResult = await runCommandInRenderer(deps.sender, {
          sessionId: deps.terminalSessionId,
          control: { ...deps.terminalControl, topicId: deps.topicId, requestId: deps.requestId },
          requireIdle: deps.requireIdleTerminal || !!deps.diagnosisGuard,
          guard: () => {
            deps.checkInput?.();
            deps.hostRuntime?.commands?.assertActive();
            (deps.diagnosisGuard ?? deps.assertEnvironment)?.();
          },
          toolCallId: deps.toolCallId,
          command: commandToRun,
          timeout: timeout === undefined ? 600_000 : timeout * 1000,
          signal,
        });
        if (terminalResult.output) onData(Buffer.from(terminalResult.output));
        return { exitCode: terminalResult.exitCode };
      },
    } });
    const { structuredContent } = await bash.execute(deps.toolCallId, {
      command, timeout: timeoutSec || undefined,
    }, deps.signal);
    return ok({
      command,
      output: structuredContent.output,
      exitCode: structuredContent.exit_code,
      remote: terminalResult.remote === true,
      remoteNote: terminalResult.remoteNote || null,
      ...(structuredContent.truncated || terminalResult.truncated ? { truncated: true } : {}),
    });
  } catch (error) {
    const commands = deps.hostRuntime?.commands;
    const busyBeforeSend = error instanceof TerminalBusyError && !deps.diagnosisGuard;
    if (!busyBeforeSend && !Number.isInteger(terminalResult?.exitCode) && !commands?.isRecovering?.(deps.toolCallId)) {
      commands?.stop();
    }
    return fail(String(error?.message || error));
  }
}

async function executeBuiltinTool(toolName, args, deps = {}) {
  try {
    deps.assertEnvironment?.();
    if (deps.allowedToolNames && !deps.allowedToolNames.has(toolName)) return fail('当前环境或配置未开放工具：' + toolName);
  } catch (e) { return fail(e.message); }
  if (require('./browserAutomation.cjs').TOOL_NAMES.includes(toolName)) {
    return JSON.stringify(await require('./browserService.cjs').executeBrowserTool(toolName, args, deps));
  }
  switch (toolName) {
    case 'WebFetch':
      return JSON.stringify(await executeWebFetch(args, deps));
    case 'WebSearch':
      return JSON.stringify(await executeWebSearch(args, deps));
    case 'ssh_exec':
    case 'ssh_hosts':
    case 'ssh_read':
    case 'ssh_glob':
    case 'ssh_grep':
    case 'ssh_write':
    case 'ssh_edit':
    case 'ssh_cwd':
      return require('./agentBuiltinSshExecutors.cjs').executeSshBuiltinTool(toolName, args, deps);
    case 'UpdateProfile':
      return toolUpdateProfile(args, deps);
    case 'McpManager':
      return toolMcpManager(args, deps);
    case 'Terminal':
      return toolTerminal(args, deps);
    default:
      return fail(`工具 "${toolName}" 不在可用工具列表中。请只使用系统提供的工具，不要虚构不存在的工具。`);
  }
}

module.exports = { executeBuiltinTool };
