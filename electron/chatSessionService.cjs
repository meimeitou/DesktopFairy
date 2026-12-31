const { atomicWrite } = require('./terminalAssistantMigration.cjs');
const { normalizeSelectedHosts } = require('./hostSelection.cjs');
const fs = require('fs');
const path = require('path');
const { readChatLog } = require('./chatSessionLog.cjs');
const { normalizeContextCheckpoint } = require('./ai/contextCheckpoint.cjs');

const CHAT_SESSION_VERSION = 2;
const INLINE_PREVIEW_MAX = 16 * 1024;
const STORAGE_PREVIEW_MAX = 4 * 1024;

const STALE_TOOL_STATUSES = new Set(['streaming', 'running', 'awaiting_approval', 'awaiting_input']);

function ensureDir(dirPath) {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  } catch (e) {
    console.warn('Failed to create directory:', dirPath, e);
  }
}

function emptySession() {
  return {
    version: CHAT_SESSION_VERSION,
    updatedAt: Date.now(),
    messages: [],
    draftInput: '',
    draftAttachments: [],
  };
}

function emptyTopicsStore() {
  return {
    version: 1,
    activeId: null,
    topics: [],
  };
}

function genId() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `topic-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeToolCallId(toolCallId) {
  return String(toolCallId || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function normalizeTerminalFact(fact) {
  if (!fact || typeof fact.commandId !== 'string' || !Number.isFinite(fact.startedAt)) return;
  const { commandId, status, exitCode, durationMs, startedAt, sawStart, trustedEnd, truncated } = fact;
  return { commandId, status, exitCode, durationMs, startedAt, sawStart, trustedEnd, truncated, source: 'agent', commandSource: 'agent' };
}

function normalizeDiagnosisTurn(turn) {
  if (!turn || !['analyze','investigate','verify'].includes(turn.phase) ||
      ![turn.topicId, turn.sessionId, turn.requestId, turn.rootRequestId].every(id => typeof id === 'string' && id)) return;
  const { topicId, sessionId, requestId, rootRequestId, phase, outcome, verification } = turn;
  const refs = Array.isArray(turn.refs) ? turn.refs.slice(0, 5).filter(r => typeof r?.partId === 'string' &&
    typeof r.label === 'string').map(({ partId, label, commandId }) => ({ partId, label, commandId })) : undefined;
  const summary = { topicId, sessionId, requestId, rootRequestId, phase, outcome, refs };
  const normalizeVerification = verification => {
    if (Array.isArray(verification?.checks) && verification.checks.length <= 5 &&
        verification.checks.length === verification.results?.length &&
        verification.checks.every(c => typeof c?.description === 'string') &&
        verification.results.every(r => typeof r?.reason === 'string')) {
      return { id: verification.id, confirmed: verification.confirmed === true, outdated: verification.outdated === true,
        revision: verification.revision, candidates: [],
        checks: verification.checks.map(({ description, kind, code, text, op }) => ({ description, kind, code, text, op })),
        results: verification.results.map(({ commandId, reason, state, timestamp }) => ({ commandId, reason, state, timestamp })) };
    }
  };
  if (verification) summary.verification = normalizeVerification(verification);
  if (Array.isArray(turn.history)) summary.history = turn.history.slice(-9).map(normalizeVerification).filter(Boolean);
  return summary;
}

function normalizeToolMessage(m) {
  const tool = {
    id: m.id,
    role: m.role,
    content: typeof m.content === 'string' ? m.content : '',
    type: 'tool',
    error: m.error === true,
    timestamp: m.timestamp,
    toolName: typeof m.toolName === 'string' ? m.toolName : undefined,
    toolCallId: typeof m.toolCallId === 'string' ? m.toolCallId : undefined,
    terminalFact: normalizeTerminalFact(m.terminalFact),
    toolRequestId: typeof m.toolRequestId === 'string' ? m.toolRequestId : undefined,
    toolArgs: typeof m.toolArgs === 'string' ? m.toolArgs : undefined,
    toolApprovalId: typeof m.toolApprovalId === 'string' ? m.toolApprovalId : undefined,
    toolStatus: m.toolStatus,
    toolMessage: typeof m.toolMessage === 'string' ? m.toolMessage : undefined,
    toolResultPreview: typeof m.toolResultPreview === 'string' ? m.toolResultPreview : undefined,
    toolResultRef: typeof m.toolResultRef === 'string' ? m.toolResultRef : undefined,
    toolResultBytes:
      typeof m.toolResultBytes === 'number' && Number.isFinite(m.toolResultBytes)
        ? m.toolResultBytes
        : undefined,
  };
  if (tool.toolStatus && STALE_TOOL_STATUSES.has(tool.toolStatus)) {
    tool.toolStatus = 'error';
    tool.toolMessage = tool.toolMessage || '会话恢复时工具未完成';
  }
  return tool;
}

// References are immutable local snapshots. Never load routing fields from the quoted text.
function referenceFields(message) {
  const { reference: ref, referenceTurn: turn } = message;
  if (message.role !== 'user' || message.type || !ref || typeof ref.title !== 'string' ||
      typeof ref.text !== 'string' || !ref.text.trim() || Buffer.byteLength(ref.text) > 8192) return {};
  const id = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f]/.test(value);
  const warnings = Array.isArray(ref.warnings) ? ref.warnings.filter(id).slice(0, 8) : [];
  const reference = { title: ref.title.slice(0, 160), text: ref.text, warnings };
  const c = ref.context;
  if (c && typeof c === 'object') {
    const context = {};
    for (const key of ['host', 'cwd', 'verification']) {
      if (typeof c[key] === 'string') context[key] = c[key].replace(/[\r\n\u2028\u2029]/g, ' ').slice(0, 513);
    }
    if (c.exitCode === null || Number.isInteger(c.exitCode)) context.exitCode = c.exitCode;
    if (Number.isSafeInteger(c.executedAt) && c.executedAt > 0 && c.executedAt < 8640000000000000)
      context.executedAt = c.executedAt;
    reference.context = context;
  }
  const { kind, topicId, agentId, messageId, surface, tabId, sessionId, commandId } = ref.source || {};
  if (kind === 'message' && [topicId, agentId, messageId].every(id) && ['desktop', 'terminal'].includes(surface)) {
    reference.source = { kind, topicId, agentId, messageId, surface };
    if (surface === 'desktop' && id(turn?.requestId)) {
      const referenceTurn = { requestId: turn.requestId };
      if (id(turn.sessionId)) referenceTurn.sessionId = turn.sessionId;
      if (id(turn.resultMessageId)) referenceTurn.resultMessageId = turn.resultMessageId;
      else if (turn.limited === true) referenceTurn.limited = true;
      else if (id(turn.afterId)) referenceTurn.afterId = turn.afterId;
      return { reference, referenceTurn };
    }
  } else if (kind === 'command' && [tabId, sessionId, commandId].every(id)) {
    reference.source = { kind, tabId, sessionId, commandId, ...(id(topicId) && { topicId }) };
  } else if (kind === 'selection') reference.source = { kind };
  return { reference };
}

function normalizeChatMessage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw;
  if (
    typeof m.id !== 'string' ||
    (m.role !== 'user' && m.role !== 'assistant') ||
    typeof m.content !== 'string'
  ) {
    return null;
  }
  if (m.type === 'tool') return normalizeToolMessage(m);
  return {
    ...referenceFields(m),
    diagnosisTurn: m.role === 'user' ? normalizeDiagnosisTurn(m.diagnosisTurn) : undefined,
    id: m.id,
    role: m.role,
    content: m.content,
    partId: typeof m.partId === 'string' ? m.partId : undefined,
    resourceTarget: require('./resourceTarget.cjs').snapshot(m.resourceTarget),
    selectedHosts: normalizeSelectedHosts(m.selectedHosts),
    attachments: Array.isArray(m.attachments) ? m.attachments : undefined,
    agentInputContent: m.agentInputContent,
    rawText: typeof m.rawText === 'string' ? m.rawText : undefined,
    selectedSkillIds: Array.isArray(m.selectedSkillIds) ? [...new Set(m.selectedSkillIds.filter((id) => typeof id === 'string'))] : undefined,
    type: m.type === 'clear' ? 'clear' : undefined,
    contextCheckpoint: m.type === 'clear' ? normalizeContextCheckpoint(m.contextCheckpoint) : undefined,
    error: m.error === true,
    timestamp: m.timestamp,
    knowledgeCitations: Array.isArray(m.knowledgeCitations)
      ? m.knowledgeCitations
      : undefined,
  };
}

function normalizeSession(raw) {
  if (!raw || typeof raw !== 'object') return emptySession();
  const messages = Array.isArray(raw.messages)
    ? raw.messages.map(normalizeChatMessage).filter(Boolean)
    : [];
  return {
    version: raw.version === 1 || raw.version === CHAT_SESSION_VERSION ? raw.version : CHAT_SESSION_VERSION,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : Date.now(),
    messages,
    draftSelectedHosts: normalizeSelectedHosts(raw.draftSelectedHosts),
    draftInput: typeof raw.draftInput === 'string' ? raw.draftInput : '',
    draftSelectedSkillIds: Array.isArray(raw.draftSelectedSkillIds) ? raw.draftSelectedSkillIds.filter((id) => typeof id === 'string') : [],
    draftAttachments: Array.isArray(raw.draftAttachments) ? raw.draftAttachments : [],
  };
}

function writeToolResultFile(toolResultsDir, topicId, toolCallId, payload) {
  const relRef = path.join(topicId, `${sanitizeToolCallId(toolCallId)}.json`);
  const absPath = path.join(toolResultsDir(), relRef);
  ensureDir(path.dirname(absPath));
  fs.writeFileSync(absPath, typeof payload === 'string' ? payload : JSON.stringify(payload));
  return relRef.split(path.sep).join('/');
}

function readToolResultFile(toolResultsDir, relRef) {
  const normalized = String(relRef || '').replace(/\\/g, '/');
  if (!normalized || normalized.includes('..')) return null;
  const absPath = path.join(toolResultsDir(), normalized);
  if (!fs.existsSync(absPath)) return null;
  return fs.readFileSync(absPath, 'utf8');
}

function previewForStorage(message, preview, maxLength) {
  if (preview.length <= maxLength) return preview;
  if (message.toolName === 'WebSearch' || message.toolName === 'WebFetch') {
    try {
      const { ok, resultId, results } = JSON.parse(preview);
      if (Array.isArray(results)) {
        const sources = [];
        for (const { id, title, url, resultId: sourceId, date } of results) {
          const source = { id, title, url, resultId: sourceId, date };
          const candidate = JSON.stringify({ ok, resultId, truncated: true, results: [...sources, source] });
          if (candidate.length > maxLength) break;
          sources.push(source);
        }
        return JSON.stringify({ ok, resultId, truncated: true, results: sources });
      }
    } catch { /* Legacy results may already be truncated or plain text. */ }
  }
  return `${preview.slice(0, maxLength)}…`;
}

function processSessionForSave(session, topicId, toolResultsDir) {
  if (!session || !topicId || !toolResultsDir) return normalizeSession(session);
  const base = normalizeSession(session);
  const messages = base.messages.map((m) => {
    if (m.type !== 'tool' || !m.toolResultPreview) return m;
    const preview = m.toolResultPreview;
    const toolCallId = m.toolRequestId ? m.id : m.toolCallId || m.id;
    if (preview.length <= INLINE_PREVIEW_MAX && !m.toolResultRef) return m;

    let ref = m.toolResultRef;
    if (!ref) {
      ref = writeToolResultFile(toolResultsDir, topicId, toolCallId, preview);
    }

    const maxPreview = ref ? STORAGE_PREVIEW_MAX : INLINE_PREVIEW_MAX;
    const truncated = previewForStorage(m, preview, maxPreview);

    return {
      ...m,
      toolResultRef: ref,
      toolResultBytes: m.toolResultBytes ?? preview.length,
      toolResultPreview: truncated,
    };
  });

  return {
    ...base,
    version: CHAT_SESSION_VERSION,
    messages,
    updatedAt: Date.now(),
  };
}

const topicIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const terminalTopicPattern = /^terminal:([A-Za-z0-9_-]{1,128})$/;

function terminalChatSessionPath(directory, topicId) {
  const match = terminalTopicPattern.exec(topicId);
  return match ? path.join(directory, 'terminal', `${match[1]}.json`) : null;
}

function registerChatSessionHandlers({
  ipcMain,
  sessionPath,
  topicsIndexPath,
  sessionsDir,
  toolResultsDir,
  chatLogsDir,
  deleteAgentSession,
  getAbortHandler,
  getSshHosts,
  getDefaultAgentId = () => "personal-assistant",
}) {
  const PERSONAL_ASSISTANT_ID = 'personal-assistant';
  const LEGACY_ASSISTANT_IDS = new Set(['terminal-assistant', 'host-assistant']);
  const CHAT_MODES = new Set(['normal', 'smart', 'plan', 'full-auto']);
  // Old tab IDs distinguish local shells from SSH, but do not identify an
  // SSH endpoint. A title is editable and is never a connection identity.
  function bindingFor(target, tabId) {
    if (!target) return { kind: /^tab_\d+_/.test(tabId) ? 'local' : 'unassigned' };
    if (target.kind === 'local') return { kind: 'local' };
    if (target.kind === 'host') {
      const host = getSshHosts?.()?.find(h => h.id === target.hostId);
      if (!host) throw Error('主机已删除，请重新选择');
      return { kind: 'ssh', hostId: host.id, hostName: host.name || host.host, hostFingerprint: hostFingerprint(host) };
    }
    if (target.kind === 'quick') {
      const { host, port = 22, user } = target.host || {};
      if (typeof host !== 'string' || !host || typeof user !== 'string' || !user ||
          !Number.isInteger(port) || port < 1 || port > 65535 || target.host.proxyJump) {
        throw Error('快速连接信息无效，请选择已保存的主机');
      }
      return { kind: 'quick', host, port, user };
    }
    throw Error('无效的终端绑定');
  }

  // Read legacy views once, retaining only their presence and modification
  // time. Opening the history list must not hydrate every conversation.
  const history = new Map();
  const hasContent = view => Boolean(view?.messages?.length || (typeof view?.draftInput === 'string' && view.draftInput.trim()) ||
    view?.draftAttachments?.length || view?.draftSelectedSkillIds?.length || view?.draftSelectedHosts?.length);
  function describeBoundTopic(topic) {
    if (!topic.terminalTabId || !topicIdPattern.test(topic.id)) return topic;
    const file = getSessionFilePath(topic.id);
    const terminalBinding = topic.terminalBinding || bindingFor(null, topic.terminalTabId);
    try {
      const mtime = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
      let info = history.get(topic.id);
      if (!info || info.mtime !== mtime) {
        info = { mtime, present: mtime != null && hasContent(readSessionView(file)) };
        history.set(topic.id, info);
      }
      return { ...topic, terminalBinding, hasHistory: info.present, updatedAt: Math.max(topic.updatedAt || 0, mtime || 0) };
    } catch {
      // A temporarily unreadable view is not evidence of an empty conversation. Retry on the next list.
      return { ...topic, terminalBinding, hasHistory: true };
    }
  }

  function resolveTopicAgentId(agentId) {
    if (typeof agentId === 'string' && agentId.trim() && !LEGACY_ASSISTANT_IDS.has(agentId)) {
      return agentId;
    }
    const fallback = typeof getDefaultAgentId === 'function' ? getDefaultAgentId() : PERSONAL_ASSISTANT_ID;
    return typeof fallback === 'string' && fallback.trim() ? fallback : PERSONAL_ASSISTANT_ID;
  }

  /** Backfill agentId/chatMode on disk; returns store (mutated in place when changed). */
  function normalizeTopicsStore(store) {
    const { migrateTerminalTopics, backupFile } = require('./terminalAssistantMigration.cjs');
    const migrated = migrateTerminalTopics(store);
    let changed = migrated !== store;
    if (changed) {
      backupFile(topicsIndexPath());
      store = migrated;
    }
    for (const topic of store.topics || []) {
      if (!topic || typeof topic !== 'object') continue;
      if (typeof topic.agentId !== 'string' || !topic.agentId.trim()) {
        topic.agentId = PERSONAL_ASSISTANT_ID;
        changed = true;
      }
      if (!CHAT_MODES.has(topic.chatMode)) {
        topic.chatMode = 'normal';
        changed = true;
      }
    }
    if (changed) writeJson(topicsIndexPath(), store);
    return store;
  }
  function ensureDirLocal(dirPath) {
    ensureDir(dirPath);
  }

  function readJsonOrEmpty(filePath, fallback) {
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('无效的会话数据');
      return data;
    } catch (e) {
      if (e.code === 'ENOENT') return fallback();
      throw e;
    }
  }

  function readSessionView(filePath) {
    const view = readJsonOrEmpty(filePath, () => null);
    if (view && !Array.isArray(view.messages)) throw Error('无效的会话历史');
    return view;
  }

  function readTopics() {
    const store = readJsonOrEmpty(topicsIndexPath(), emptyTopicsStore);
    if (!Array.isArray(store.topics) || !store.topics.every(t => typeof t?.id === 'string' && t.id)) {
      throw Error('无效的会话清单');
    }
    return store;
  }

  function writeJson(filePath, data) {
    try {
      ensureDirLocal(path.dirname(filePath));
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
      return { ok: true };
    } catch (e) {
      console.warn('Failed to write file:', filePath, e);
      return { ok: false };
    }
  }

  function getSessionFilePath(topicId) {
    if (!topicId) return sessionPath();
    return terminalChatSessionPath(sessionsDir(), topicId) || path.join(sessionsDir(), `${topicId}.json`);
  }

  /** Abort any live stream for a topic and drop its session/tool-result/log files. */
  function deleteTopicFiles(topicId) {
    history.delete(topicId);
    require('./sudoPasswordCache.cjs').clearTopic(topicId);
    require('./ai/agentInputRuntime.cjs').queue.clear(topicId);
    try {
      const abort = getAbortHandler ? getAbortHandler(topicId) : null;
      if (abort) abort();
    } catch (e) {
      console.warn('Failed to abort stream for topic:', topicId, e);
    }
    try {
      const sessionFile = getSessionFilePath(topicId);
      if (fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);
    } catch (e) {
      console.warn('Failed to delete session file:', topicId, e);
    }
    try {
      deleteAgentSession?.(topicId);
    } catch (e) {
      console.warn('Failed to delete Pi session:', topicId, e);
    }
    try {
      if (toolResultsDir) {
        const dir = path.join(toolResultsDir(), topicId);
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch (e) {
      console.warn('Failed to delete tool results:', topicId, e);
    }
    try {
      if (chatLogsDir) {
        const dir = path.join(chatLogsDir(), topicId);
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch (e) {
      console.warn('Failed to delete chat logs:', topicId, e);
    }
  }

  function migrateLegacySessionIfNeeded() {
    const oldPath = sessionPath();
    if (!fs.existsSync(oldPath)) return;

    const topics = readTopics();
    if (topics && topics.topics && topics.topics.length > 0) return;

    ensureDir(sessionsDir());
    const defaultId = 'default';
    const destPath = getSessionFilePath(defaultId);

    if (!fs.existsSync(destPath)) {
      try {
        fs.copyFileSync(oldPath, destPath);
      } catch (e) {
        console.warn('Failed to migrate legacy session:', e);
      }
    }

    const now = Date.now();
    const store = {
      version: 1,
      activeId: defaultId,
      topics: [{
        id: defaultId,
        name: '默认会话',
        createdAt: now,
        updatedAt: now,
        orderKey: now,
      }],
    };
    writeJson(topicsIndexPath(), store);
  }

  function acknowledgeSavedInputs(topicId, messageIds) {
    try {
      require('./ai/agentInputRuntime.cjs').queue.acknowledge(topicId, messageIds);
    } catch (error) {
      // The chat is already durable. A later load or save can retry compaction.
      console.warn('Failed to acknowledge saved chat inputs:', error.message);
    }
  }

  ipcMain.handle('chat:session:load', async (_event, topicId) => {
    if (topicId && (typeof topicId !== 'string' ||
      (!topicIdPattern.test(topicId) && !terminalTopicPattern.test(topicId)))) return emptySession();
    const filePath = getSessionFilePath(topicId);
    const raw = readSessionView(filePath);
    const session = normalizeSession(raw);
    const recoveredInputIds = [];
    const known = new Set(session.messages.map((m) => m.id));
    if (typeof topicId === 'string') {
      acknowledgeSavedInputs(topicId, known);
      const { queue } = require('./ai/agentInputRuntime.cjs');
      // Recover consumed inputs that were not yet included in a renderer save before exit.
      for (const row of queue.snapshot(topicId)) {
        if (row.status !== 'injected' || known.has(row.message.id)) continue;
        session.messages.push(row.message);
        recoveredInputIds.push(row.message.id);
      }
    }
    return terminalTopicPattern.test(topicId) ? { ...session, stored: raw !== null, recoveredInputIds } : session;
  });

  ipcMain.handle('chat:session:save', async (_event, { topicId, session }) => {
    // topicId 会参与拼路径：只接受 genId 产生的形状（uuid / topic-<ts>-<rand>），
    // 避免索引读不出来时（下面的存活检查被跳过）被 `../` 穿越到任意 .json。
    const terminal = typeof topicId === 'string' && terminalTopicPattern.test(topicId);
    if (typeof topicId !== 'string' || (!terminal && !topicIdPattern.test(topicId))) {
      return { ok: false, error: 'Invalid topicId' };
    }
    // 会话已被删除时不要再落盘：面板卸载/流结束的延迟保存会把
    // deleteTopicFiles 刚删掉的 session 文件重新写回来（孤儿文件）。
    // 注意只在索引「读得到且确实是缺这个 topic」时才拒绝——索引损坏时若也拒绝，
    // 之后所有会话都会静默写不进去（渲染层忽略返回值）。
    let store = null;
    if (!terminal) {
      try {
        store = JSON.parse(fs.readFileSync(topicsIndexPath(), 'utf8'));
      } catch (e) {
        if (e && e.code !== 'ENOENT') {
          console.warn('Topics index unreadable, skipping liveness check:', e.message);
        }
      }
    }
    if (store && Array.isArray(store.topics)) {
      const alive = store.topics.some((t) => t && t.id === topicId);
      if (!alive) return { ok: false, error: 'Topic not found' };
    }
    const filePath = getSessionFilePath(topicId);
    const processed = processSessionForSave(session, topicId, terminal ? null : toolResultsDir);
    try {
      atomicWrite(filePath, processed);
    } catch (error) {
      console.warn('Failed to save chat session:', error.message);
      return { ok: false };
    }
    acknowledgeSavedInputs(topicId, processed.messages.map((m) => m.id));
    if (store?.topics?.some(t => t.id === topicId && t.terminalTabId)) {
      const present = hasContent(processed);
      const changed = present !== Boolean(history.get(topicId)?.present);
      history.set(topicId, { mtime: fs.statSync(filePath, { throwIfNoEntry: false })?.mtimeMs, present });
      if (changed) return { ok: true, historyChanged: true };
    }
    return { ok: true };
  });

  ipcMain.handle('chat:tool-result:read', async (_event, { topicId, toolCallId, ref }) => {
    const relRef =
      ref ||
      path.join(topicId, `${sanitizeToolCallId(toolCallId)}.json`).split(path.sep).join('/');
    const text = readToolResultFile(toolResultsDir, relRef);
    return text;
  });

  ipcMain.handle('chat:log:load', async (_event, topicId) => {
    if (!chatLogsDir) return [];
    return readChatLog(chatLogsDir, topicId);
  });

  ipcMain.handle('chat:topics:list', async (_event, opts) => {
    migrateLegacySessionIfNeeded();
    let store = readTopics();
    store = normalizeTopicsStore(store);

    // Keep activeId on a chat-visible topic when one exists. An empty chat list
    // is valid after the user deletes the last conversation; the renderer can
    // start a new topic when they type or send.
    // Host topics must never be wiped by this fallback.
    // Terminal-page topics also stay out: the chat page never lists them, so an
    // activeId pointing at one would leave the chat input without a topic.
    const nonHostTopics = (store.topics || []).filter(
      (t) => !t.host && t.origin !== 'terminal',
    );
    if (nonHostTopics.length === 0) {
      if (store.activeId !== null) {
        store.activeId = null;
        writeJson(topicsIndexPath(), store);
      }
    } else if (
      !store.activeId ||
      !nonHostTopics.find((t) => t.id === store.activeId)
    ) {
      store.activeId = nonHostTopics[0].id;
      writeJson(topicsIndexPath(), store);
    }

    const scope = opts && typeof opts === 'object' ? opts.scope : undefined;
    if (scope === 'host') {
      const hostTopics = store.topics.filter((t) => t && t.host);
      return {
        ...store,
        topics: hostTopics,
        activeId: null,
        activeHostId:
          typeof store.activeHostId === 'string' &&
          hostTopics.some((t) => t.id === store.activeHostId)
            ? store.activeHostId
            : (hostTopics[0]?.id ?? null),
      };
    }
    return { ...store, topics: store.topics.map(describeBoundTopic) };
  });

  ipcMain.handle('chat:topics:bindTerminal', (_event, { topicId, tabId, target, expectedFingerprint }) => {
    const store = readTopics();
    const topic = store.topics.find(t => t.id === topicId);
    if (!topic || !tabId || topic.terminalTabId !== tabId || !target) throw Error('原对话绑定已变化，请重新打开');
    const binding = bindingFor(target, tabId);
    if (binding.kind === 'ssh' && binding.hostFingerprint !== expectedFingerprint) {
      throw Error('主机配置已变化，请重新确认');
    }
    // Forked topics can share this logical terminal. Keep their targets consistent.
    for (const row of store.topics) {
      if (row.terminalTabId === tabId) row.terminalBinding = binding;
    }
    atomicWrite(topicsIndexPath(), store);
    return binding;
  });

  ipcMain.handle('chat:topics:create', async (_event, { name, agentId, chatMode, knowledgeBaseIds, hostId, origin, terminalTabId, terminalTarget, terminalOnly }) => {
    migrateLegacySessionIfNeeded();
    const store = readTopics();
    const now = Date.now();
    const newTopic = {
      id: genId(),
      name: name || '',
      createdAt: now,
      updatedAt: now,
      orderKey: now,
      agentId: resolveTopicAgentId(agentId),
      chatMode: CHAT_MODES.has(chatMode) ? chatMode : 'normal',
      ...(Array.isArray(knowledgeBaseIds)
        ? { knowledgeBaseIds: knowledgeBaseIds.filter((id) => typeof id === 'string' && id) }
        : {}),
    };
    if (hostId !== undefined) {
      if (typeof hostId !== 'string' || !hostId.trim()) {
        return { ok: false, error: 'Invalid hostId' };
      }
      const hostList = typeof getSshHosts === 'function' ? getSshHosts() : null;
      const host = hostList ? hostList.find((h) => h && h.id === hostId) : null;
      if (!host) {
        return { ok: false, error: 'Host not found' };
      }
      const fingerprint = hostFingerprint(host);
      newTopic.host = {
        hostId,
        grants: { [hostId]: fingerprint },
        cwdByHost: {},
      };
    }
    // 终端页会话不进智能体列表。绑定终端标签后，对话跟右侧终端一起打开。
    if (!newTopic.host && origin === 'terminal') {
      newTopic.origin = 'terminal';
    }
    if (!newTopic.host && typeof terminalTabId === 'string' && terminalTabId.trim()) {
      newTopic.origin = 'terminal';
      newTopic.terminalTabId = terminalTabId.trim();
      if (terminalOnly === true) newTopic.terminalOnly = true;
      newTopic.terminalBinding = bindingFor(terminalTarget, newTopic.terminalTabId);
    }
    store.topics.push(newTopic);
    if (newTopic.host) {
      store.activeHostId = newTopic.id;
    } else if (!newTopic.origin) {
      store.activeId = newTopic.id;
    }
    writeJson(topicsIndexPath(), store);
    return { ok: true, topic: newTopic };
  });

  // Fork: 以源话题某条消息为底（含该消息及之前全部消息）复制出新会话。
  // 渲染层传入内存中的最新消息（可能有未落盘的防抖内容），主进程不读源 session 文件。
  ipcMain.handle('chat:topics:fork', async (_event, payload) => {
    const { sourceTopicId, uptoMessageId, messages } = payload || {};
    if (
      typeof sourceTopicId !== 'string' ||
      !sourceTopicId.trim() ||
      typeof uptoMessageId !== 'string' ||
      !uptoMessageId.trim() ||
      !Array.isArray(messages)
    ) {
      return { ok: false, error: 'Invalid fork payload' };
    }
    const store = readTopics();
    const sourceTopic = (store.topics || []).find((t) => t && t.id === sourceTopicId);
    if (!sourceTopic) return { ok: false, error: 'Topic not found' };

    const idx = messages.findIndex((m) => m && m.id === uptoMessageId);
    if (idx === -1) return { ok: false, error: 'Message not found' };
    const forkMessages = messages.slice(0, idx + 1).map(message =>
      message?.referenceTurn ? { ...message, referenceTurn: undefined } : message);

    const now = Date.now();
    const newTopic = {
      id: genId(),
      name:
        typeof sourceTopic.name === 'string' && sourceTopic.name.trim()
          ? `${sourceTopic.name}（副本）`
          : '副本',
      createdAt: now,
      updatedAt: now,
      orderKey: now,
      agentId:
        typeof sourceTopic.agentId === 'string' && sourceTopic.agentId.trim()
          ? sourceTopic.agentId
          : PERSONAL_ASSISTANT_ID,
      chatMode: CHAT_MODES.has(sourceTopic.chatMode) ? sourceTopic.chatMode : 'normal',
    };
    if (Array.isArray(sourceTopic.knowledgeBaseIds)) {
      newTopic.knowledgeBaseIds = sourceTopic.knowledgeBaseIds.filter(
        (id) => typeof id === 'string' && id,
      );
    }
    if (Array.isArray(sourceTopic.mcpServerIds)) newTopic.mcpServerIds = [...sourceTopic.mcpServerIds];
    if (sourceTopic.host && typeof sourceTopic.host === 'object') {
      // host 授权指纹对同一 host 仍有效，浅拷贝继承；fork 不重新校验 host 存活。
      newTopic.host = { ...sourceTopic.host };
    } else if (sourceTopic.origin === 'terminal') {
      newTopic.origin = 'terminal';
    }
    if (!newTopic.host && typeof sourceTopic.terminalTabId === 'string' && sourceTopic.terminalTabId.trim()) {
      newTopic.origin = 'terminal';
      newTopic.terminalTabId = sourceTopic.terminalTabId.trim();
      if (sourceTopic.terminalOnly) newTopic.terminalOnly = true;
      newTopic.terminalBinding = sourceTopic.terminalBinding || bindingFor(null, newTopic.terminalTabId);
    }

    // 复制被引用的工具结果文件到新话题目录并重写 ref，与源话题彻底解耦
    // （源话题删除后 fork 仍可查看完整结果）。单文件失败仅 warn 跳过，不中断 fork。
    if (toolResultsDir) {
      const srcPrefix = `${sourceTopicId}/`;
      // Content-addressed resources may be cited inside checkpoints or textual
      // evidence. Their ids stay stable in a fork, scoped to its own directory.
      const resourceIds = new Set(JSON.stringify(forkMessages).match(/context-[a-f0-9]{64}/g) || []);
      if (resourceIds.size) {
        const destDir = path.join(toolResultsDir(), newTopic.id);
        ensureDirLocal(destDir);
        // A batch resource can itself reference page resources. Follow only
        // reachable ids, preserving the fork's boundary rather than later work.
        const srcDir = path.join(toolResultsDir(), sourceTopicId);
        const pending = [...resourceIds];
        for (let i = 0; i < pending.length; i++) {
          const filename = `${pending[i]}.json`;
          const sourceFile = path.join(srcDir, filename);
          if (!fs.existsSync(sourceFile)) continue;
          fs.copyFileSync(sourceFile, path.join(destDir, filename));
          for (const id of fs.readFileSync(sourceFile, 'utf8').match(/context-[a-f0-9]{64}/g) || []) {
            if (!resourceIds.has(id)) { resourceIds.add(id); pending.push(id); }
          }
        }
      }
      for (const m of forkMessages) {
        if (!m || m.type !== 'tool' || typeof m.toolResultRef !== 'string') continue;
        if (!m.toolResultRef.startsWith(srcPrefix)) continue;
        const filename = m.toolResultRef.slice(srcPrefix.length);
        // 消毒：合法 ref 是 {topicId}/{A-Za-z0-9_-}.json；拒绝路径段防止
        // `../` 穿越源/目标目录（与 readToolResultFile 拒绝 .. 的惯例一致）。
        if (!/^[\w.-]+\.json$/.test(filename)) continue;
        try {
          const destDir = path.join(toolResultsDir(), newTopic.id);
          ensureDirLocal(destDir);
          fs.copyFileSync(
            path.join(toolResultsDir(), sourceTopicId, filename),
            path.join(destDir, filename),
          );
          m.toolResultRef = `${newTopic.id}/${filename}`;
        } catch (e) {
          console.warn('Failed to copy tool result for fork:', m.toolResultRef, e);
        }
      }
    }
    // fork 点可能是流结束前的残留状态，落盘前收敛为 done，避免渲染成永久转圈。
    const messagesToSave = forkMessages.map((m) =>
      m && m.type === 'tool' && STALE_TOOL_STATUSES.has(m.toolStatus)
        ? { ...m, toolStatus: 'done' }
        : m,
    );

    const processed = processSessionForSave(
      {
        version: CHAT_SESSION_VERSION,
        updatedAt: now,
        messages: messagesToSave,
        draftInput: '',
        draftAttachments: [],
      },
      newTopic.id,
      toolResultsDir,
    );
    const sessionSave = writeJson(getSessionFilePath(newTopic.id), processed);
    if (!sessionSave.ok) return { ok: false, error: 'Failed to save session' };

    store.topics.push(newTopic);
    if (newTopic.host) {
      store.activeHostId = newTopic.id;
    } else if (!newTopic.origin) {
      store.activeId = newTopic.id;
    }
    const indexSave = writeJson(topicsIndexPath(), store);
    if (!indexSave.ok) {
      // 不留半成品：session/工具结果文件已写但索引没有 → 孤儿文件，清掉。
      try {
        fs.unlinkSync(getSessionFilePath(newTopic.id));
      } catch (e) {
        console.warn('Failed to clean up fork session file:', e);
      }
      try {
        fs.rmSync(path.join(toolResultsDir(), newTopic.id), { recursive: true, force: true });
      } catch (e) {
        console.warn('Failed to clean up fork tool results:', e);
      }
      return { ok: false, error: 'Failed to save topics' };
    }
    return { ok: true, topic: newTopic };
  });


  ipcMain.handle('chat:topics:delete', async (_event, topicId) => {
    const store = readTopics();
    const topicIndex = store.topics.findIndex((t) => t.id === topicId);
    if (topicIndex === -1) return { ok: false, error: 'Topic not found' };

    store.topics.splice(topicIndex, 1);

    // Host topics: abort the live stream first, then drop files (main-side cascade).
    deleteTopicFiles(topicId);

    // 聊天页可见的会话 = 无 host 且非终端页创建的 topic；activeId 必须落在其中，
    // 否则渲染层拿到一个自己过滤掉的 id。最后一条聊天会话删掉后允许列表为空。
    const chatTopicOf = (list) =>
      list.find((t) => t && !t.host && t.origin !== 'terminal');
    if (store.activeId === topicId) {
      store.activeId = chatTopicOf(store.topics)?.id ?? null;
    }
    if (store.activeHostId === topicId) {
      const nextHost = store.topics.find((t) => t.host);
      store.activeHostId = nextHost ? nextHost.id : null;
    }

    writeJson(topicsIndexPath(), store);

    return { ok: true, activeId: store.activeId, activeHostId: store.activeHostId, autoCreated: null };
  });

  ipcMain.handle('chat:topics:rename', async (_event, { topicId, name }) => {
    const store = readTopics();
    const topic = store.topics.find((t) => t.id === topicId);
    if (!topic) return { ok: false, error: 'Topic not found' };

    topic.name = name;
    topic.updatedAt = Date.now();
    writeJson(topicsIndexPath(), store);
  });

  ipcMain.handle('chat:topics:updateMeta', async (_event, { topicId, chatMode, knowledgeBaseIds, mcpServerIds }) => {
    let store;
    try { store = readTopics(); }
    catch { return { ok: false, error: '读取会话清单失败' }; }
    if (mcpServerIds !== undefined && mcpServerIds !== null &&
        (!Array.isArray(mcpServerIds) || mcpServerIds.some((id) => typeof id !== 'string' || !id.trim()))) {
      return { ok: false, error: 'Invalid mcpServerIds' };
    }
    // Drawer streams intentionally keep their terminal:<tabId> identity.
    // Store their preferences separately, without adding phantom sidebar topics.
    if (/^terminal:[\w-]{1,128}$/.test(topicId) && mcpServerIds !== undefined) {
      const selections = { ...(store.terminalMcpServerIds || {}) };
      if (mcpServerIds === null) delete selections[topicId];
      else selections[topicId] = [...new Set(mcpServerIds)];
      store.terminalMcpServerIds = selections;
      const result = writeJson(topicsIndexPath(), store);
      return result.ok ? { ok: true, mcpServerIds: selections[topicId] ?? null } : { ok: false, error: 'Failed to save MCP selection' };
    }
    const topic = store.topics.find((t) => t.id === topicId);
    if (!topic) return { ok: false, error: 'Topic not found' };
    // `host` state (grants/cwd) is intentionally NOT updatable from the renderer:
    // grant lifecycle is owned by main-side tool execution only.
    if (chatMode !== undefined) {
      if (!CHAT_MODES.has(chatMode)) {
        return { ok: false, error: 'Invalid chatMode' };
      }
      topic.chatMode = chatMode;
    }
    if (knowledgeBaseIds !== undefined) {
      topic.knowledgeBaseIds = Array.isArray(knowledgeBaseIds)
        ? knowledgeBaseIds.filter((id) => typeof id === 'string' && id)
        : [];
    }
    if (mcpServerIds !== undefined) {
      if (mcpServerIds === null) delete topic.mcpServerIds;
      else topic.mcpServerIds = [...new Set(mcpServerIds)];
    }
    topic.updatedAt = Date.now();
    const result = writeJson(topicsIndexPath(), store);
    return result.ok ? { ok: true, topic, mcpServerIds: topic.mcpServerIds ?? null } : { ok: false, error: 'Failed to save topic' };
  });

  ipcMain.handle('chat:topics:setActive', async (_event, topicIdOrPayload) => {
    const store = readTopics();
    const payload =
      topicIdOrPayload && typeof topicIdOrPayload === 'object'
        ? topicIdOrPayload
        : { topicId: topicIdOrPayload, scope: 'chat' };
    const { topicId, scope } = payload;
    if (scope === 'host') {
      if (typeof topicId === 'string' && store.topics.some((t) => t.id === topicId && t.host)) {
        store.activeHostId = topicId;
      } else {
        store.activeHostId = null;
      }
    } else {
      store.activeId = typeof topicId === 'string' ? topicId : null;
    }
    writeJson(topicsIndexPath(), store);
    return { ok: true };
  });

  ipcMain.handle('chat:topics:updateOrder', async (_event, { topicIds }) => {
    const store = readTopics();
    const now = Date.now();
    topicIds.forEach((id, index) => {
      const topic = store.topics.find((t) => t.id === id);
      if (topic) {
        topic.orderKey = now - (topicIds.length - index);
      }
    });
    store.topics.sort((a, b) => b.orderKey - a.orderKey);
    writeJson(topicsIndexPath(), store);
    return { ok: true };
  });

  /** Host-state write surface for hostConversationService (single entry point). */
  const topicStore = {
    readStore() {
      return readTopics();
    },
    writeStore(store) {
      return writeJson(topicsIndexPath(), store);
    },
    getTopic(topicId) {
      const store = topicStore.readStore();
      return store.topics.find((t) => t.id === topicId) || null;
    },
    getMcpServerIds(topicId) {
      const store = topicStore.readStore();
      const ids = String(topicId).startsWith('terminal:')
        ? store.terminalMcpServerIds?.[topicId]
        : store.topics.find((t) => t.id === topicId)?.mcpServerIds;
      return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id.trim()) : undefined;
    },
    updateHostState(topicId, updater) {
      const store = topicStore.readStore();
      const topic = store.topics.find((t) => t.id === topicId);
      if (!topic || !topic.host) return false;
      const next = updater(topic.host);
      if (!next || typeof next !== 'object' || typeof next.hostId !== 'string') return false;
      topic.host = next;
      topic.updatedAt = Date.now();
      topicStore.writeStore(store);
      return true;
    },
    deleteTopicsByHost(hostId) {
      const store = topicStore.readStore();
      const targets = store.topics.filter((t) => t.host && t.host.hostId === hostId);
      if (targets.length === 0) return 0;
      for (const t of targets) {
        store.topics.splice(store.topics.findIndex((x) => x.id === t.id), 1);
        deleteTopicFiles(t.id);
      }
      if (store.activeHostId && !store.topics.find((t) => t.id === store.activeHostId && t.host)) {
        const nextHost = store.topics.find((t) => t.host);
        store.activeHostId = nextHost ? nextHost.id : null;
      }
      topicStore.writeStore(store);
      return targets.length;
    },
  };

  return topicStore;
}

function hostFingerprint(host) {
  const user = typeof host.user === 'string' ? host.user : '';
  const hostname = typeof host.host === 'string' ? host.host : '';
  const port = host.port || 22;
  const jump = typeof host.proxyJump === 'string' && host.proxyJump ? `?jump=${host.proxyJump}` : '';
  return `${user}@${hostname}:${port}${jump}`;
}

module.exports = {
  terminalChatSessionPath,
  registerChatSessionHandlers,
  normalizeSession,
  processSessionForSave,
  hostFingerprint,
};

