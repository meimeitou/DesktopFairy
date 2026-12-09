/**
 * Builtin agent tool parameter schemas (model-facing).
 * Id, description, category, and default approval live in agentBuiltinCatalogData.json
 * so the renderer settings UI and this process share one catalog.
 */

const { tools } = require('./agentBuiltinCatalogData.json');

const CLAUDE_CODE_BUILTIN_TOOLS = tools.map((tool) => ({
  ...tool,
  name: tool.id,
}));

const TOOL_LABELS = Object.fromEntries(CLAUDE_CODE_BUILTIN_TOOLS.map((t) => [t.id, t.name]));

function getOpenAiToolParameters(toolId) {
  if (toolId.startsWith('browser_')) return require('./browserToolDefinitions.cjs').parameters(toolId);
  switch (toolId) {
    case 'WebSearch':
      return {
        type: 'object',
        properties: {
          query: { type: 'string' },
          allowed_domains: { type: 'array', items: { type: 'string' } },
          blocked_domains: { type: 'array', items: { type: 'string' } },
        },
        required: ['query'],
      };
    case 'WebFetch':
      return {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Single URL (legacy)' },
          urls: {
            type: 'array',
            items: { type: 'string' },
            description: 'One or more URLs to fetch',
          },
          prompt: { type: 'string', description: 'Optional question about the page. Returns matching excerpts with character offsets when available. Use search_tool_result or read_tool_result with resultId for extracted text.' },
        },
        required: [],
      };
    case 'Skills':
      return {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['load', 'list', 'search', 'install', 'remove', 'init', 'register'],
          },
          skill: { type: 'string', description: 'Skill id, name, or the absolute SKILL.md path from the catalog for action=load' },
          args: {
            type: 'string',
            description: 'Optional invocation context for action=load',
          },
          query: { type: 'string' },
          identifier: { type: 'string', description: 'Marketplace identifier from search, usually owner/repo@skill' },
          name: { type: 'string' },
        },
        required: ['action'],
      };
    case 'UpdateProfile':
      return {
        type: 'object',
        properties: {
          field: { type: 'string', enum: ['soul', 'user'] },
          action: { type: 'string', enum: ['replace', 'append'] },
          content: { type: 'string' },
        },
        required: ['field', 'action', 'content'],
      };
    case 'McpManager':
      return {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'list',
              'status',
              'tools',
              'enable',
              'disable',
              'restart',
              'stop',
              'add',
              'edit',
              'remove',
            ],
          },
          serverId: { type: 'string' },
          name: { type: 'string' },
          server: { type: 'object' },
        },
        required: ['action'],
      };
    case 'Terminal':
      return {
        type: 'object',
        properties: {
          command: { type: 'string' },
          timeout: { type: 'number' },
        },
        required: ['command'],
      };
    case 'ssh_exec':
      return {
        type: 'object',
        properties: {
          host: { type: 'string', description: '列表中已保存 SSH 主机的完整名称；先按用户线索筛选并确认，不要直接传模糊描述。主机对话中可省略' },
          hostId: { type: 'string', description: 'ssh_hosts(list) 返回的真实主机 id；先结合用户线索筛选候选，推断目标须确认后使用，不得直接传用户提供的模糊 id。主机对话中可省略' },
          command: { type: 'string', description: '要在远程主机上执行的 shell 命令；需要提权时不要在命令中写 sudo，而是设置 sudo 参数' },
          sudo: { type: 'boolean', description: '整条 shell 命令以 root 执行，必须逐条确认，标准输入为 /dev/null。工具自动向用户询问密码或选择使用连接账号的已保存密码；不要自行询问密码或在工具参数中传入密码' },
          timeout: { type: 'number', description: '超时秒数，默认 30，最大 600' },
        },
        required: ['command'],
      };
    case 'ssh_read':
      return {
        type: 'object',
        properties: {
          path: { type: 'string', description: '远程文件路径（可相对当前 cwd）' },
          offset: { type: 'integer', minimum: 1, description: '起始行，从 1 开始' },
          limit: { type: 'integer', minimum: 1, description: '最大行数，目录场景为最大条目数' },
          hostId: { type: 'string', description: '已确认目标在 ssh_hosts(list) 中的真实 id；用户的简称、部分 IP 或用途描述须先筛选并确认，不得直接作为 hostId。缺省为对话所属主机' },
        },
        required: ['path'],
      };
    case 'ssh_glob':
      return {
        type: 'object',
        properties: {
          path: { type: 'string', description: '搜索根目录（缺省为当前 cwd）' },
          pattern: { type: 'string', description: '匹配相对路径的 glob，默认 **/*' },
          hidden: { type: 'boolean', description: '是否包含点文件（默认 false）' },
          limit: { type: 'number', description: '最大返回条数' },
          hostId: { type: 'string', description: '已确认目标在 ssh_hosts(list) 中的真实 id；用户的简称、部分 IP 或用途描述须先筛选并确认，不得直接作为 hostId。缺省为对话所属主机' },
        },
      };
    case 'ssh_grep':
      return {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'ripgrep 正则表达式' },
          path: { type: 'string', description: '搜索根目录（缺省为当前 cwd）' },
          literal: { type: 'boolean', description: '按字面匹配文本（默认 false）' },
          limit: { type: 'integer', minimum: 1, description: '单次最多返回的匹配行数' },
          case: { type: 'boolean', description: '是否区分大小写（默认 true）' },
          skip: { type: 'number', description: '文件分页索引，从 0 开始' },
          hostId: { type: 'string', description: '已确认目标在 ssh_hosts(list) 中的真实 id；用户的简称、部分 IP 或用途描述须先筛选并确认，不得直接作为 hostId。缺省为对话所属主机' },
        },
        required: ['pattern'],
      };
    case 'ssh_write':
      return {
        type: 'object',
        properties: {
          path: { type: 'string', description: '远程文件路径（可相对当前 cwd）' },
          content: { type: 'string', description: '文件完整内容' },
          hostId: { type: 'string', description: '已确认目标在 ssh_hosts(list) 中的真实 id；用户的简称、部分 IP 或用途描述须先筛选并确认，不得直接作为 hostId。缺省为对话所属主机' },
        },
        required: ['path', 'content'],
      };
    case 'ssh_edit':
      return {
        type: 'object',
        properties: {
          path: { type: 'string', description: '远程文件路径（可相对当前 cwd）' },
          edits: { type: 'array', minItems: 1, items: {
            type: 'object',
            properties: {
              oldText: { type: 'string', description: '要替换的原文，必须精确且唯一匹配' },
              newText: { type: 'string', description: '替换后的文本' },
            },
            required: ['oldText', 'newText'],
          } },
          hostId: { type: 'string', description: '已确认目标在 ssh_hosts(list) 中的真实 id；用户的简称、部分 IP 或用途描述须先筛选并确认，不得直接作为 hostId。缺省为对话所属主机' },
        },
        required: ['path', 'edits'],
      };
    case 'ssh_cwd':
      return {
        type: 'object',
        properties: {
          path: { type: 'string', description: '要切换到的目录（缺省=查看当前 cwd）' },
          hostId: { type: 'string', description: '已确认目标在 ssh_hosts(list) 中的真实 id；用户的简称、部分 IP 或用途描述须先筛选并确认，不得直接作为 hostId。缺省为对话所属主机' },
        },
      };
    case 'ssh_hosts':
      return {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'update', 'delete'] },
          hostId: { type: 'string', description: 'update/delete 的目标 ID，使用 list 或 add 返回的主机 id' },
          host: {
            type: 'string',
            description: 'update/delete 可使用完整主机名称，也可提供 hostId',
          },
          fields: {
            type: 'object',
            description:
              'add 必填 name、host、user。update 提供要修改的字段。可选 port、group、proxyJump、authMethod 和 proxyJumpAuthMethod（auto、password、privateKey、agent）。credentialId 和 proxyJumpCredentialId 接受 list 返回的凭据 ID、唯一完整名称，或 null（解除绑定）。禁止内联密码和私钥路径。',
          },
        },
        required: ['action'],
      };
    case 'AskUserQuestion':
      return {
        type: 'object',
        required: ['questions'],
        properties: {
          questions: {
            type: 'array',
            minItems: 1,
            maxItems: 4,
            description: 'Questions to ask the user (1–4)',
            items: {
              type: 'object',
              required: ['question'],
              properties: {
                question: {
                  type: 'string',
                  description: 'Complete question text shown to the user',
                },
                header: {
                  type: 'string',
                  description: 'Very short label for the question (max ~12 chars)',
                },
                multiSelect: {
                  type: 'boolean',
                  description: 'Allow selecting multiple options',
                },
                options: {
                  type: 'array',
                  minItems: 0,
                  maxItems: 4,
                  description:
                    'Preset choices (0–4). UI always adds "Other" for custom text. Prefer 2–4 concise labels.',
                  items: {
                    oneOf: [
                      { type: 'string', description: 'Short option label' },
                      {
                        type: 'object',
                        required: ['label'],
                        properties: {
                          label: {
                            type: 'string',
                            description: 'Short option label (1–5 words)',
                          },
                          description: {
                            type: 'string',
                            description: 'Explanation of what this option means',
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      };
    default:
      return { type: 'object', properties: {}, required: [] };
  }
}

module.exports = {
  CLAUDE_CODE_BUILTIN_TOOLS,
  TOOL_LABELS,
  getOpenAiToolParameters,
};
