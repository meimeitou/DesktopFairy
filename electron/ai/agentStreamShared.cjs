const { getEnabledOpenAiToolDefinitions, resolveToolApprovalMode } = require('../agentBuiltinCatalog.cjs');
const { getSkillsDir } = require('../agentSkillService.cjs');

function getBuiltinTools(agentConfig, context, knowledgeBaseIds = []) {
  const defs = getEnabledOpenAiToolDefinitions(agentConfig, context).map(({ type, function: fn }) => ({
    type,
    function: fn,
  }));
  if (knowledgeBaseIds.length) defs.push(...require('../knowledge/tools.cjs').knowledgeToolDefinitions());
  if (!shouldHideBuiltinWebFetch(agentConfig)) return defs;
  return defs.filter((t) => t.function?.name !== 'WebFetch');
}

function shouldHideBuiltinWebFetch(agentConfig) {
  const ids = agentConfig?.mcpServerIds || [];
  if (!ids.length) return false;
  try {
    const { getServersByIds } = require('../mcpServerService.cjs');
    const { isOfficialFetchServer } = require('../mcpToolArgs.cjs');
    return getServersByIds(ids).some(isOfficialFetchServer);
  } catch {
    return ids.includes('builtin-mcp-fetch');
  }
}

function buildSkillEnvVars(agentConfig) {
  return {
    ...(agentConfig?.envVars || {}),
    DESKTOP_FAIRY_SKILLS_DIR: getSkillsDir(),
  };
}

/**
 * Shared toolDeps fields for Pi agent runs (ai:stream_open).
 */
function buildAgentToolDeps({
  topicId,
  requestId,
  agentConfig,
  knowledgeBaseIds = [],
  signal,
  getWindows,
  parentWindow,
  sender,
  safeSend,
  getBypassApproval,
  onApprovalWaitStart,
  webSearchConfig,
  terminalSessionId,
  suppressToolDoneEvent = true,
  onToolDenied,
  onToolArgs,
  context = 'local',
  hostRuntime = null,
  assertEnvironment,
  protectedDir,
  selectedSkillIds = [],
}) {
  const sessionEnabledSkillIds = new Set(agentConfig?.enabledSkillIds || []);

  return {
    getWindows,
    parentWindow,
    sender,
    agentConfig,
    knowledgeBaseIds,
    topicId,
    toolApprovalMode: resolveToolApprovalMode(agentConfig),
    get bypassApproval() {
      return getBypassApproval?.() === true;
    },
    onApprovalWaitStart,
    envVars: buildSkillEnvVars(agentConfig),
    enabledSkillIds: agentConfig.enabledSkillIds || [],
    sessionEnabledSkillIds,
    selectedSkillIds,
    safeSend,
    requestId,
    signal,
    webSearchConfig,
    terminalSessionId,
    suppressToolDoneEvent,
    onToolDenied,
    onToolArgs,
    context,
    hostRuntime,
    assertEnvironment,
    protectedDir,
    allowedToolNames: new Set(getBuiltinTools(agentConfig, context, knowledgeBaseIds).map((t) => t.function.name)),
  };
}

module.exports = {
  getBuiltinTools,
  buildSkillEnvVars,
  buildAgentToolDeps,
};
