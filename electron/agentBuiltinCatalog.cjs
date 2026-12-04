const environmentPolicy = require('./agentEnvironmentPolicy.json');
const toolCatalog = require('./agentBuiltinCatalogData.json');
const {
  CLAUDE_CODE_BUILTIN_TOOLS,
  TOOL_LABELS,
  getOpenAiToolParameters,
} = require('./agentBuiltinDefinitions.cjs');

/**
 * Legacy (Cherry-aligned capitalized) tool ids → pi-contract lowercase ids.
 * Applied when reading persisted user settings so saved tool toggles keep
 * working after the id migration. Shared with the renderer via agentBuiltinCatalogData.json.
 */
const LEGACY_TOOL_ID_MAP = toolCatalog.legacyToolIdMap;

function mapLegacyToolId(id) {
  return LEGACY_TOOL_ID_MAP[id] || id;
}

const DEFAULT_SAFE_TOOLS = new Set(toolCatalog.defaultSafeTools);

/** Enabled by default; only chatMode rules (full-auto) may hide from the model. */
const ALWAYS_ENABLED_TOOL_IDS = new Set(toolCatalog.alwaysEnabledToolIds);

const READ_ONLY_TOOLS = new Set(environmentPolicy.readOnlyTools);
const READ_ONLY_ACTIONS = new Map(Object.entries(environmentPolicy.readOnlyToolActions));

function getChatModeSuffix(chatMode) {
  if (!chatMode) return '';
  return environmentPolicy.chatModeSuffixes[chatMode] || '';
}

function isReadOnlyMode(chatMode) {
  return chatMode === 'plan';
}

function isReadOnlyTool(name, args) {
  if (name === 'browser_snapshot' && args?.screenshot) return false;
  return READ_ONLY_TOOLS.has(name) ||
    READ_ONLY_ACTIONS.get(name)?.includes(args?.action) === true ||
    require('./knowledge/tools.cjs').TOOL_NAMES.has(name);
}

function resolveToolApprovalMode(agentConfig) {
  const chatMode = agentConfig?.chatMode;
  if (chatMode === 'full-auto') return 'bypass';
  return 'confirm';
}

function resolveBuiltinToolApproval(toolId, toolApprovalMode) {
  if (toolApprovalMode === 'bypass') return 'auto';
  if (DEFAULT_SAFE_TOOLS.has(toolId)) return 'auto';
  return 'prompt';
}

function getEnabledOpenAiToolDefinitions(agentConfig, context = 'local') {
  // map legacy capitalized ids onto the new lowercase contract
  const disabled = new Set(
    (agentConfig?.disabledToolIds || []).map(mapLegacyToolId),
  );
  const chatMode = agentConfig?.chatMode;
  const policy = environmentPolicy.contexts[context];
  if (!policy) throw new Error('未知运行环境: ' + context);
  if (agentConfig?.toolOverrides) {
    for (const id of policy.defaultDisabled) disabled.add(id);
    for (const [key, enabled] of Object.entries(agentConfig.toolOverrides)) {
      const id = mapLegacyToolId(key);
      if (key !== id && Object.hasOwn(agentConfig.toolOverrides, id)) continue;
      if (enabled === true) disabled.delete(id);
      if (enabled === false) disabled.add(id);
    }
  }
  for (const id of policy.blocked) disabled.add(id);
  for (const id of ALWAYS_ENABLED_TOOL_IDS) disabled.delete(id);
  if (chatMode === 'full-auto') disabled.add('AskUserQuestion');

  const approvalMode = resolveToolApprovalMode(agentConfig);
  return CLAUDE_CODE_BUILTIN_TOOLS.filter((t) => !disabled.has(t.id) &&
    (!isReadOnlyMode(chatMode) || READ_ONLY_TOOLS.has(t.id) || READ_ONLY_ACTIONS.has(t.id))).map((tool) => {
    const parameters = getOpenAiToolParameters(tool.id);
    const actions = isReadOnlyMode(chatMode) && READ_ONLY_ACTIONS.get(tool.id);
    return {
      type: 'function',
      function: {
        name: tool.id,
        description: actions ? `只读模式可用操作：${actions.join('、')}。\n${tool.description}` : tool.description,
        parameters: actions ? {
          ...parameters,
          properties: { ...parameters.properties, action: { ...parameters.properties?.action, enum: actions } },
        } : parameters,
      },
      _approval: resolveBuiltinToolApproval(tool.id, approvalMode),
    };
  });
}

function shouldPromptForTool(toolName, toolApprovalMode, invocationArgs) {
  const name = mapLegacyToolId(toolName);
  if (toolApprovalMode === 'bypass') return false;
  if (DEFAULT_SAFE_TOOLS.has(name) || require('./knowledge/tools.cjs').TOOL_NAMES.has(name)) return false;
  if (name === 'browser_act') return invocationArgs?.action !== 'wait_for';
  if (name === 'Skills') return !['list', 'load', 'search'].includes(invocationArgs?.action);
  if (name === 'McpManager') return !['list', 'status', 'tools'].includes(invocationArgs?.action);
  if (['edit', 'write'].includes(name)) return true;
  if (name === 'bash') return true;
  if (['ssh_write', 'ssh_edit'].includes(name)) return true;
  if (name === 'ssh_cwd') return Boolean(invocationArgs?.path);
  if (name === 'ssh_hosts') {
    return invocationArgs?.action !== 'list';
  }
  return true;
}

module.exports = {
  CLAUDE_CODE_BUILTIN_TOOLS,
  TOOL_LABELS,
  LEGACY_TOOL_ID_MAP,
  mapLegacyToolId,
  getEnabledOpenAiToolDefinitions,
  shouldPromptForTool,
  resolveBuiltinToolApproval,
  getChatModeSuffix,
  isReadOnlyMode,
  isReadOnlyTool,
  resolveToolApprovalMode,
  HOST_ONLY_TOOL_IDS: environmentPolicy.contexts.local.blocked.filter((id) => id.startsWith("ssh_") && !["ssh_exec", "ssh_hosts"].includes(id)),
  HOST_FORCED_DISABLED_IDS: environmentPolicy.contexts.host.blocked,
  DEFAULT_SAFE_TOOLS,
};

