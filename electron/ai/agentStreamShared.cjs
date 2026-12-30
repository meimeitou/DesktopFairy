const { resolveBuiltinToolScope } = require('./builtinToolScope.cjs');
const { getSkillsDir } = require('../agentSkillService.cjs');

function getBuiltinTools(agentConfig, context, knowledgeBaseIds = []) {
  return resolveBuiltinToolScope({ agentConfig, context, knowledgeBaseIds }).toolDefinitions;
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
  resourceTarget,
  diagnostic,
  diagnosisGuard,
  mcpServers,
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
    smartApproval: agentConfig?.chatMode === "smart" ? { fallback: false } : undefined,
    knowledgeBaseIds,
    topicId,
    getBypassApproval,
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
    resourceTarget,
    diagnostic,
    diagnosisGuard: diagnostic ? undefined : diagnosisGuard,
    hostRuntime,
    assertEnvironment,
    protectedDir,
    ...resolveBuiltinToolScope({
      agentConfig, context, knowledgeBaseIds, resourceTarget, diagnostic, diagnosisGuard, mcpServers,
    }),
  };
}

module.exports = {
  getBuiltinTools,
  buildSkillEnvVars,
  buildAgentToolDeps,
};
