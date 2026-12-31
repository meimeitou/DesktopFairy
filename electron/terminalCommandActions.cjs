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
  if (input.commandIds?.length) {
    if (!Array.isArray(input.commandIds) || input.commandIds.length > 5) throw Error('最多分析 5 条命令');
    const limit = Math.floor(3000 / input.commandIds.length);
    context.evidence = input.commandIds.map(commandId => {
      const row = historyRow(session, commandId);
      if (row.status === 'running' || row.interactive) throw Error('无法分析交互程序或未完成的命令');
      const { text, warnings } = readCommand(session, { commandId, field: input.mode === 'explain' ? 'command' : 'both' });
      const bytes = Buffer.from(text);
      if (bytes.length > limit) warnings.push('内容过长，已截取首尾');
      return {
        text: bytes.length > limit ? bytes.subarray(0, 128).toString() + '\n…\n' + bytes.subarray(160 - limit).toString() : text,
        exitCode: row.trustedEnd ? row.exitCode : null, warnings,
      };
    });
  }
  if (Buffer.byteLength(JSON.stringify(context)) > 4096) throw new Error('上下文超过 4 KiB，请缩小选区或减少附加项');
  return context;
}

// Only terminal control advances the input epoch. An empty diff must leave
// both the shell and the manual-input counter untouched.
function writeDraft(session, data) {
  if (data) {
    session.control.input(data);
    // Never append a newline or retry a possibly partial write.
    (session.stream || session.ptyProcess).write(data);
  }
  return { epoch: session.inputEpoch ?? 0, changed: !!data };
}

function takeSuggestion(session, id, epoch, expectedCommand) {
  const suggestion = session.suggestion;
  if (!suggestion || suggestion.id !== id || suggestion.epoch !== epoch || suggestion.expires <= Date.now() ||
      (expectedCommand !== undefined && expectedCommand !== suggestion.command)) {
    throw new Error('建议已过期，请重新生成');
  }
  delete session.suggestion;
  clearTimeout(session.suggestionTimer);
  return suggestion.command;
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
  const { commandId, suggestionId, verificationId, index, storedId, serviceCommand } = input;
  if ([commandId, suggestionId, verificationId, storedId, serviceCommand].filter(Boolean).length !== 1) throw new Error('请选择一条命令');
  let command;
  if (serviceCommand) {
    const info = require('./terminalDevServer.cjs').serviceInfo(session);
    if (!info || info.commandId !== input.serviceId || !['check', 'alternative'].includes(serviceCommand)) throw Error('端口检查已失效');
    command = info[serviceCommand];
  } else if (storedId) {
    command = require('./terminalCommandStore.cjs').resolveStored(session, input);
  } else if (suggestionId) {
    command = takeSuggestion(session, suggestionId, input.epoch);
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
  return writeDraft(session, command);
}

// Only edit the confirmed, echoed single-line draft. Do not send a kill-line
// shortcut (its binding is user-defined), an escape sequence or a newline.
function editDraft(session, { epoch, before, after, suggestionId }) {
  if (session.control.state() !== 'editing' || session.capture || session.inputEpoch !== epoch) {
    throw Error('终端输入已变化，请重新确认');
  }
  assertSingleLine(before);
  if (after !== '') assertSingleLine(after);
  let keep = 0;
  while (keep < before.length && before[keep] === after[keep]) keep++;
  if (!/^[\x20-\x7e\u3400-\u9fff，。？！、]{0,256}$/u.test(before.slice(keep))) throw Error('请手动编辑此命令');
  const edit = '\x7f'.repeat(before.length - keep) + after.slice(keep);
  if (suggestionId !== undefined) takeSuggestion(session, suggestionId, epoch, after);
  return writeDraft(session, edit);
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
  handle('edit', editDraft);
  handle('service', require('./terminalDevServer.cjs').serviceAction);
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
    if (input.mode === 'complete') {
      if (session.control.state() !== 'editing' || input.epoch !== session.inputEpoch || session.capture ||
        question.length > 200 || /[\x00-\x1f\x7f;&|\x60$<>]/.test(question)) throw Error('无法补全当前命令');
      assertSingleLine(question);
    }
    const settings = require('./settingsSnapshot.cjs');
    const id = (topicId && service.getTopic(topicId)?.agentId) || input.agentId || settings.getSnapshot()?.activeChatAgentId;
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
        mode: input.mode, question: redact(question), context, platform: session.stream ? 'SSH (unknown OS)' : process.platform,
        shell: session.commandHistory.snapshot().detectedShell || session.shellName || 'unknown',
      }, controller.signal);
      if (controller.signal.aborted || check() !== session || session.generation?.controller !== controller) throw new Error('生成已取消');
      if (input.mode && (epoch !== (session.inputEpoch ?? 0) || session.control.state() === 'password')) throw Error('终端已变化，请重试');
      if (input.mode === 'complete' && (result.kind !== 'command' || !result.command.startsWith(question) ||
        !result.command.slice(question.length).trim() || result.cautions.length || /[;&|\x60$<>]/.test(result.command))) throw Error('没有合适的补全建议');
      if (result.kind !== 'command') return result;
      const suggestionId = randomUUID();
      session.suggestion = { id: suggestionId, generationId, epoch, command: result.command, expires: Date.now() + 300000 };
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

module.exports = { registerCommandActions, insert, editDraft, contextFor };
