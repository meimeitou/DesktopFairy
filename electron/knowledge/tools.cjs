'use strict';
const READ_TOOLS = new Set(['kb_search', 'kb_read', 'kb_resolve_link']);
const WRITE_TOOLS = new Set(['kb_create', 'kb_edit', 'kb_delete']);
const TOOL_NAMES = new Set([...READ_TOOLS, ...WRITE_TOOLS]);
function knowledgeToolDefinitions({ readOnly = false } = {}) {
  const def = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
  const baseId = { type: 'string', description: 'Selected local vault id from the system prompt or kb_search' };
  const filePath = { type: 'string', description: 'Vault-relative Markdown file path' };
  const version = { type: 'string', description: 'Exact version from the latest kb_read of this note. Re-read on conflict.' };
  const tools = [
    def('kb_search', 'Proactively search selected local knowledge vaults before answering knowledge-based questions about projects, technical decisions, operations, internal conventions or user notes, even when the user does not explicitly ask for a knowledge-base search. Prefer retrieved evidence over model memory or web search. Search by keywords (Chinese supported); returns current source snippets and line numbers. Read relevant matches with kb_read before citing them. Try alternative keywords when no matches. Never assume this is semantic search.', {
      query: { type: 'string' }, baseIds: { type: 'array', items: { type: 'string' }, description: 'Optional subset of selected vault ids' }, limit: { type: 'integer', minimum: 1, maximum: 50 },
    }, ['query']),
    def('kb_read', 'Read current Markdown source in a selected vault. Returns version, line numbers and nextLine for continuation. Cite vault name, relative path and lines in your answer.', {
      baseId, path: filePath, startLine: { type: 'integer', minimum: 1 }, endLine: { type: 'integer', minimum: 1 },
    }, ['baseId', 'path']),
    def('kb_resolve_link', 'Resolve a Wiki or Markdown internal link from a source note in the same selected vault, including heading anchors. If ambiguous, choose among returned candidates before kb_read. Does not expand embeds or run plugins.', {
      baseId, sourcePath: filePath, link: { type: 'string' },
    }, ['baseId', 'sourcePath', 'link']),
  ];
  if (!readOnly) tools.push(
    def('kb_create', 'Create a new Markdown note in a selected local vault, including missing parent folders. Never overwrites existing files.', {
      baseId, path: filePath, content: { type: 'string', description: 'Full Markdown source' },
    }, ['baseId', 'path', 'content']),
    def('kb_edit', 'Replace one unique exact passage in an existing local note. Read first with kb_read. Include enough context to match once. Use empty oldText only for an empty file.', {
      baseId, path: filePath, version, oldText: { type: 'string' }, newText: { type: 'string' },
    }, ['baseId', 'path', 'version', 'oldText', 'newText']),
    def('kb_delete', 'Move one local Markdown note to the system Trash only when the user asks to delete it. Read it with kb_read first.', {
      baseId, path: filePath, version,
    }, ['baseId', 'path', 'version']),
  );
  return tools;
}
async function executeKnowledgeTool(name, args, deps = {}) {
  const service = require('./vaultService.cjs');
  const allowed = service.validIds(deps.knowledgeBaseIds);
  if (!allowed.length) return JSON.stringify({ ok: false, error: '未选择可用 vault' });
  let input = { ...args };
  if (name === 'kb_search') {
    if (!String(input.query || '').trim()) return JSON.stringify({ ok: false, error: 'query required' });
    if (input.baseIds !== undefined && (!Array.isArray(input.baseIds) || input.baseIds.some((id) => !allowed.includes(id)))) {
      return JSON.stringify({ ok: false, error: 'vault 不在当前检索范围内' });
    }
    input.baseIds = input.baseIds ?? allowed;
  } else if (!allowed.includes(input.baseId)) return JSON.stringify({ ok: false, error: 'vault 不在当前检索范围内' });
  try {
    if (WRITE_TOOLS.has(name)) {
      if (deps.agentConfig?.chatMode === 'plan') throw new Error('只读模式禁止修改知识库');
      const result = await service.mutateNote(name, input, deps.signal);
      return JSON.stringify({ ok: true, ...result });
    }
    const method = { kb_search: 'search', kb_read: 'read', kb_resolve_link: 'resolve' }[name];
    if (!method) throw new Error('未知知识库工具');
    const result = await service.query(method, input, deps.signal);
    return JSON.stringify({ ok: true, ...result });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    return JSON.stringify({ ok: false, error: error.message });
  }
}
module.exports = { TOOL_NAMES, READ_TOOLS, WRITE_TOOLS, knowledgeToolDefinitions, executeKnowledgeTool };
