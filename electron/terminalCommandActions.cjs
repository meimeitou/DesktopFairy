const { randomUUID } = require('node:crypto');
const { readCommand, assertSingleLine, historyRow, redact } = require('./terminalCommandText.cjs');

function contextFor(session, input) {
  if (session.control.state() === 'password') throw new Error('请先完成密码输入');
  const context = {};
  if (input.cwd && session.commandHistory.cwd) context.directory = redact(session.commandHistory.cwd);
  if (input.recent) {
    const { recent } = session.commandHistory.snapshot(true);
    context.commands = recent.slice(0, 3).reverse().map(({ commandId }) => {
      const item = historyRow(session, commandId);
      return { text: redact(item.command), completeness: item.commandCompleteness };
    });
  }
  if (input.selection) context.selection = redact(input.selection);
  if (Buffer.byteLength(JSON.stringify(context)) > 4096) throw new Error('上下文超过 4 KiB，请缩小选区或减少附加项');
  return context;
}

async function insert(session, input, checkTarget, foreground) {
  function ready() {
    if (checkTarget() !== session || input.epoch !== (session.inputEpoch ?? 0)) {
      throw new Error('终端已变化，请重新确认命令');
    }
    session.control.assertReady();
    if (session.capture) throw new Error('Pi 正在操作终端');
  }
  ready();
  if (!session.stream && (await foreground(session.sessionId))?.kind !== 'shell') throw new Error('无法确认本机 Shell 空闲');
  ready();
  const { commandId, suggestionId, verificationId, index, storedId } = input;
  if ([commandId, suggestionId, verificationId, storedId].filter(Boolean).length !== 1) throw new Error('请选择一条命令');
  let command;
  if (storedId) {
    command = require('./terminalCommandStore.cjs').resolveStored(session, input);
  } else if (suggestionId) {
    if (session.suggestion?.id !== suggestionId || session.suggestion.expires <= Date.now()) throw new Error('建议已过期，请重新生成');
    command = session.suggestion.command;
    delete session.suggestion;
  } else if (verificationId) {
    const verification = session.verification;
    if (verification?.id !== verificationId || verification.topicId !== input.topicId ||
        verification.rootRequestId !== session.lastDiagnosis?.requestId) throw new Error('验证已失效');
    command = verification.checks[index]?.command;
  } else {
    const row = historyRow(session, commandId);
    if (row.commandCompleteness !== 'complete') throw new Error('只记录了部分命令，请手动输入');
    command = row.command;
  }
  assertSingleLine(command);
  session.control.input(command);
  // Never append a newline or retry a possibly partial write.
  (session.stream || session.ptyProcess).write(command);
}

function registerCommandActions(ipc, service, owned) {
  const handle = (action, fn) => ipc.handle('terminal:command:' + action, ({ sender }, input) => {
    const check = () => {
      if (input.topicId && service.getTopic(input.topicId)?.terminalTabId !== input.tabId) throw new Error('绑定对话已变化');
      return owned(sender, input.tabId, input.sessionId);
    };
    return fn(check(), input, check);
  });
  handle('incident', (session, input) => {
    session.incidents.action(input);
    session.commandHistory.changed();
  });
  handle('read', readCommand);
  handle('library', require('./terminalCommandStore.cjs').library);
  handle('insert', (session, input, check) => insert(session, input, check,
    id => require('./ptyService.cjs').getTerminalForeground(id)));
  handle('suggest_cancel', (session, { generationId }) => {
    if (generationId && session.generation?.id === generationId) session.generation.controller.abort();
    if (generationId && session.suggestion?.generationId === generationId) delete session.suggestion;
  });
  handle('suggest', async (session, input, check) => {
    const { topicId, generationId, question } = input;
    const context = contextFor(session, input);
    if (input.preview) return context;
    if (JSON.stringify(context) !== input.confirmedContext) throw new Error('附加内容已变化，请重新预览');
    if (!generationId || typeof question !== 'string' || !question.trim() || question.length > 2000) throw new Error('请输入简短的命令需求');
    const settings = require('./settingsSnapshot.cjs');
    const id = (topicId && service.getTopic(topicId)?.agentId) || settings.getSnapshot()?.activeChatAgentId;
    const { apiConfig, error } = settings.resolveForSend({ agentConfig: { id } });
    if (!apiConfig) throw new Error(error || '请先设置智能体模型');
    const epoch = session.inputEpoch ?? 0;
    const controller = new AbortController();
    session.generation?.controller.abort();
    delete session.suggestion;
    session.generation = { controller, id: generationId };
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const result = await require('./ai/terminalSuggestion.cjs').generate(apiConfig, {
        question, context, platform: session.stream ? 'SSH (unknown OS)' : process.platform,
        shell: session.commandHistory.snapshot().detectedShell || session.shellName || 'unknown',
      }, controller.signal);
      if (controller.signal.aborted || check() !== session || session.generation?.controller !== controller) throw new Error('生成已取消');
      if (result.kind === 'clarify') return result;
      const suggestionId = randomUUID();
      session.suggestion = { id: suggestionId, generationId, command: result.command, expires: Date.now() + 300000 };
      clearTimeout(session.suggestionTimer);
      session.suggestionTimer = setTimeout(() => { delete session.suggestion; }, 300000).unref();
      return { ...result, suggestionId, epoch };
    } catch (err) {
      if (controller.signal.aborted) throw new Error('已取消或生成超时，请重试');
      throw err;
    } finally {
      clearTimeout(timer);
      if (session.generation?.controller === controller) delete session.generation;
    }
  });
}

module.exports = { registerCommandActions, insert, contextFor };
