const string = { type: 'string' };
const tabId = { type: 'string', description: 'browser_tabs 返回的标签页 ID' };
const snapshotId = { type: 'string', description: 'browser_snapshot 返回的快照 ID；元素变化后重新读取' };
const locator = { type: 'object', additionalProperties: false, properties: { css: string, xpath: string, role: string, name: string, text: string, index: { type: 'integer', minimum: 0 }, framePath: { type: 'array', items: { type: 'integer', minimum: 0 } }, shadowPath: { type: 'array', items: string } } };
const decision = { type: 'object', additionalProperties: false, properties: { accept: { type: 'boolean' }, promptText: string }, required: ['accept'] };
const session = { instanceId: { type: 'string', description: '从 list/snapshot 获取；传入可检测主进程重启' }, generation: { type: 'integer', minimum: 1 }, action_id: { type: 'string', description: '写操作的稳定唯一 ID；传输失败重试必须复用原 ID 和原参数，绝不生成新 ID 重复提交' } };
const targetedActions = new Set(['click', 'fill', 'select', 'press', 'hover', 'upload']);

function normalizeBrowserActArgs(args) {
  if (args.action !== 'fill') return args;
  const { text, value, ...rest } = args;
  return { ...rest, value: value === undefined ? text : value };
}

function browserActArgumentError(args) {
  if (targetedActions.has(args.action) &&
      (typeof args.elementId !== 'string' || !args.elementId.trim()) && !args.locator) {
    return 'elementId_or_locator_required: 先调用 browser_snapshot，再提供该快照的 snapshotId 和目标 elementId，或提供 locator 和 snapshotId。';
  }
  if (['fill', 'select'].includes(args.action) && (typeof args.value !== 'string' || args.value.length > 20000)) {
    return 'invalid_value: 请在 value 中提供不超过 20000 个字符的字符串。';
  }
  return null;
}

function parameters(name) {
  const schemas = {
    browser_tabs: { properties: { ...session, action: { type: 'string', enum: ['list', 'open', 'activate', 'close'] }, tabId, url: string }, required: ['action'] },
    browser_navigate: { properties: { ...session, tabId, action: { type: 'string', enum: ['open', 'back', 'forward', 'reload'] }, url: string }, required: ['tabId', 'action'] },
    browser_snapshot: { properties: { ...session, tabId, snapshotId, screenshot: { type: 'boolean', description: '将当前页面截图写到本地 PNG，返回路径' }, textOffset: { type: 'integer', minimum: 0 }, elementOffset: { type: 'integer', minimum: 0 } }, required: ['tabId'] },
    browser_act: {
      properties: {
        ...session,
        tabId,
        snapshotId,
        action: {
          type: 'string',
          enum: ['click', 'fill', 'select', 'scroll', 'press', 'hover', 'upload', 'dialog', 'wait_for'],
          description: 'fill 使用 value 填入内容。press 使用 key，并指定 snapshotId 与 elementId 或 locator。',
        },
        elementId: { type: 'string', description: '来自当前快照的目标元素 ID。press 等元素操作必须提供 elementId 或 locator。' },
        locator,
        value: { type: 'string', description: 'fill 要填入的内容，或 select 要选择的值。清空输入用空字符串。' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        key: { type: 'string', description: 'press 使用的键，例如 Enter 或 Meta+a。须同时提供 snapshotId 和目标 elementId 或 locator。' },
        files: { type: 'array', items: string },
        accept: { type: 'boolean' },
        promptText: string,
        dialog: decision,
        text: { type: 'string', description: 'wait_for 匹配的文字。fill 请优先使用 value。' },
        state: { type: 'string', enum: ['visible', 'hidden', 'attached', 'detached'] },
        timeoutMs: { type: 'integer', minimum: 1, maximum: 30000 },
      },
      required: ['tabId', 'action'],
    },
  };
  return { type: 'object', additionalProperties: false, ...schemas[name] };
}
module.exports = { parameters, normalizeBrowserActArgs, browserActArgumentError };
