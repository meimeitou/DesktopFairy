const { getEnabledOpenAiToolDefinitions } = require('../agentBuiltinCatalog.cjs');
const { PI_LOCAL_TOOL_NAMES } = require('./piLocalTools.cjs');

// Evidence-only analysis has no tools. A follow-up may use the bound Terminal
// if the agent and chat mode allow it. Pi also creates result readers later.
function allowsDiagnosisTool(name, { diagnostic, diagnosisGuard }) {
  return !diagnostic && (!diagnosisGuard || name === 'Terminal');
}

function allowsResourceTool(name, { resourceTarget, context }) {
  if (!resourceTarget) return true;
  if (context === 'host') return name !== 'ssh_hosts';
  if (name.startsWith('ssh_')) return false;
  // An explicitly selected PTY is the only shell/file route, even for a local PTY.
  return resourceTarget.kind !== 'terminal' || !PI_LOCAL_TOOL_NAMES.includes(name);
}

function hasFetchServer(agentConfig, mcpServers) {
  const ids = agentConfig?.mcpServerIds || [];
  if (!ids.length) return false;
  try {
    const { isOfficialFetchServer } = require('../mcpToolArgs.cjs');
    const servers = mcpServers ?? require('../mcpServerService.cjs').getServersByIds(ids);
    return servers.some(isOfficialFetchServer);
  } catch {
    return ids.includes('builtin-mcp-fetch');
  }
}

/** Resolve once per request. Runtime target checks and approval stay with the executor. */
function resolveBuiltinToolScope(options) {
  const { agentConfig, context = 'local', knowledgeBaseIds = [], diagnostic, mcpServers } = options;
  const definitions = diagnostic ? [] : getEnabledOpenAiToolDefinitions(agentConfig, context);
  if (!diagnostic && knowledgeBaseIds.length) {
    definitions.push(...require('../knowledge/tools.cjs').knowledgeToolDefinitions({
      readOnly: agentConfig?.chatMode === 'plan',
    }));
  }
  const toolDefinitions = [];
  for (const { type, function: fn } of definitions) {
    if (!allowsDiagnosisTool(fn.name, options) || !allowsResourceTool(fn.name, options)) continue;
    if (fn.name === 'WebFetch' && hasFetchServer(agentConfig, mcpServers)) continue;
    toolDefinitions.push({ type, function: fn });
  }
  const names = toolDefinitions.map(tool => tool.function.name);
  return {
    toolDefinitions,
    allowedToolNames: new Set(names),
    promptToolNames: names.map(name => name === 'TodoWrite' ? 'todo' : name),
  };
}

function assertBuiltinToolAllowed(name, deps) {
  if (!allowsDiagnosisTool(name, deps)) throw new Error('当前排障任务不允许此工具');
  // Standalone calls with a target may not have gone through stream preparation.
  const allowed = deps.allowedToolNames ?? (deps.resourceTarget && resolveBuiltinToolScope(deps).allowedToolNames);
  if (allowed && !allowed.has(name)) {
    throw new Error('当前环境或配置未开放工具：' + name);
  }
}

module.exports = { resolveBuiltinToolScope, allowsDiagnosisTool, assertBuiltinToolAllowed };
