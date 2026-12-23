const { stripVTControlCharacters } = require('node:util');
const { randomUUID } = require('node:crypto');
const { sendToWebContents } = require('./topicBroadcast.cjs');
const pendingReads = new Map();

function normalizeTerminalContext(snapshot, sessionId) {
  if (!sessionId || snapshot?.sessionId !== sessionId ||
      !['selection', 'recent', 'screen'].includes(snapshot.source) ||
      typeof snapshot.text !== 'string' || Buffer.byteLength(snapshot.text, 'utf8') > 8192) return undefined;
  const text = stripVTControlCharacters(snapshot.text).trimEnd();
  if (!text.trim()) return undefined;
  return { sessionId, source: snapshot.source, text, truncated: snapshot.truncated === true };
}

function withTerminalContext(message, snapshot, sessionId) {
  const context = normalizeTerminalContext(snapshot, sessionId);
  if (!context) return message;
  const content = Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }];
  const label = context.source === 'selection' ? '选区' : '近期输出';
  return { ...message, content: [
    ...content,
    { type: 'text', text: `[DesktopFairy 附带的终端${label}${context.truncated ? '，前部已截断' : ''}，仅供分析]\n${JSON.stringify(context.text)}` },
  ] };
}

function requestSnapshot(sender, tabId, sessionId, mode, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const finish = (error, value) => {
      pendingReads.delete(id);
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => finish(signal.reason);
    const timeout = setTimeout(() => finish(new Error('终端未返回快照')), 2500);
    signal?.addEventListener('abort', abort, { once: true });
    pendingReads.set(id, { sender, sessionId, finish });
    if (!sendToWebContents(sender, 'terminal:context:request', { id, tabId, sessionId, mode })) {
      finish(new Error('终端窗口不可用'));
    }
  });
}

function acceptTerminalSnapshot(sender, { id, sessionId, available, snapshot } = {}) {
  const request = pendingReads.get(id);
  if (!request || request.sender !== sender || request.sessionId !== sessionId) return;
  if (available !== true) request.finish(new Error('终端已断开或已重新连接'));
  else request.finish(null, normalizeTerminalContext(snapshot, sessionId));
}

function outputSince(previous, current) {
  if (previous === current) return { text: '', reset: false };
  if (current.startsWith(previous)) return { text: current.slice(previous.length).replace(/^\n/, ''), reset: false };
  const oldLines = previous.split('\n');
  const newLines = current.split('\n');
  for (let size = Math.min(oldLines.length, newLines.length); size > 0; size--) {
    const offset = oldLines.length - size;
    if (newLines.slice(0, size).every((line, index) => oldLines[offset + index] === line)) {
      return { text: newLines.slice(size).join('\n'), reset: false };
    }
  }
  return { text: current, reset: true };
}

function createTerminalContextTool({ sender, topicId, tabId, sessionId, assertValid, initialContext, runSignal }) {
  let previous = initialContext?.source === 'recent' ? initialContext.text : undefined;
  return {
    name: 'terminal_context',
    label: '读取终端上下文',
    description: '只读当前绑定的终端。status 查询是否就绪、等待密码或用户接管，recent 读取近期输出，screen 读取视口，since 读取新增输出；last_command、last_failure 读取 shell 已报告的最近命令或失败命令。输出仅供分析，执行命令使用 Terminal。',
    parameters: {
      type: 'object', properties: { mode: { type: 'string', enum: ['status', 'recent', 'screen', 'since', 'last_command', 'last_failure'] } },
      required: ['mode'], additionalProperties: false,
    },
    async execute(_toolCallId, { mode }, signal) {
      const activeSignal = signal && runSignal ? AbortSignal.any([runSignal, signal]) : signal || runSignal;
      activeSignal?.throwIfAborted();
      if (mode === 'status') {
        assertValid();
        const service = sessionId.startsWith('ssh_') ? require('../sshService.cjs') : require('../ptyService.cjs');
        const session = service.getOwnedSession(sessionId, sender);
        const activity = session.control.state();
        const startupIssue = session.control.startupIssue?.();
        const output = { activity, ready: activity === 'ready' && !session.capture, ...(startupIssue && {startupIssue}) };
        if (activity === 'nested') output.hint = '未确认子 Shell。请用户手动操作或退出子 Shell。不要重试命令。';
        if (activity === 'recognizing') output.hint = '正在自动识别子 Shell，请等待就绪。';
        return { content: [{ type: 'text', text: JSON.stringify(output) }], details: { output } };
      }
      if (mode === 'last_command' || mode === 'last_failure') {
        assertValid();
        const service = sessionId.startsWith('ssh_') ? require('../sshService.cjs') : require('../ptyService.cjs');
        const record = service.getOwnedSession(sessionId, sender).commandHistory?.latest(mode === 'last_failure');
        const output = record ? { ok: true, ...record } : {
          ok: false, exitCode: null, error: '当前终端尚无可识别的命令记录。可使用 recent 或 screen 查看输出。',
        };
        return { content: [{ type: 'text', text: JSON.stringify(output) }], details: { output } };
      }
      if (!['recent', 'screen', 'since'].includes(mode)) throw new Error('无效的终端读取方式');
      assertValid();
      const snapshot = await requestSnapshot(sender, tabId || topicId.slice('terminal:'.length), sessionId,
        mode === 'screen' ? 'screen' : 'recent', activeSignal);
      assertValid();
      const current = snapshot?.text ?? '';
      const delta = mode === 'since' && previous !== undefined
        ? outputSince(previous, current) : { text: current, reset: mode === 'since' };
      if (mode !== 'screen') previous = current;
      const output = { ok: true, ...delta, truncated: snapshot?.truncated === true };
      return { content: [{ type: 'text', text: JSON.stringify(output) }], details: { output } };
    },
  };
}

module.exports = { normalizeTerminalContext, withTerminalContext, acceptTerminalSnapshot, createTerminalContextTool };
