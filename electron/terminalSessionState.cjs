const { randomUUID } = require('node:crypto');
const { stripVTControlCharacters } = require('node:util');
const { createTerminalCommandHistory } = require('./terminalCommandHistory.cjs');
const { MAX_BASH_TIMEOUT_SEC } = require('./bashTimeout.cjs');

const { createTerminalControl, TerminalBusyError } = require('./terminalControl.cjs');
const tabs = new WeakMap();
const limit = 1024 * 1024;

function reserveTab(sender, tabId, sessionId) {
  if (!tabId) return;
  if (!tabs.has(sender)) tabs.set(sender, new Map());
  tabs.get(sender).set(tabId, sessionId);
}
function releaseTab(sender, tabId, sessionId) {
  const map = tabs.get(sender);
  if (map?.get(tabId) === sessionId) map.delete(tabId);
}
function disposeSession(session, onDisconnected) {
  if (session.disposed) return;
  session.disposed = true;
  require('./terminalCommandStore.cjs').detach(session);
  releaseTab(session.sender, session.tabId, session.sessionId);
  session.generation?.controller.abort();
  clearTimeout(session.suggestionTimer);
  for (const item of session.diagnoses?.values() ?? []) clearTimeout(item.timer);
  session.diagnoses?.clear();
  delete session.verification;
  delete session.pendingDiagnosis;
  // Abort listeners normally send Ctrl+C. Finalize the fact and detach them first.
  if (session.capture) {
    const cap = session.capture;
    cleanupCapture(session, 'disconnected');
    cap.reject(new Error('终端已断开，命令结果未知'));
  }
  onDisconnected?.(session.sessionId);
  session.liveCase?.dispose();
  delete session.liveCase;
  delete session.lastDiagnosis;
  session.control.close();
  session.commandHistory.disconnect();
}
function assertTab(session, tabId) {
  if (!tabId || session.tabId !== tabId || tabs.get(session.sender)?.get(tabId) !== session.sessionId) {
    throw new Error('终端绑定已变化，请从当前终端重新选择');
  }
}

function attachHistory(session, source, send) {
  const { tabId, sessionId } = session;
  require('./terminalCommandStore.cjs').attach(session);
  session.incidents = require('./terminalIncidents.cjs').createIncidents();
  session.control = createTerminalControl(session);
  session.takeOver = () => interrupt(session, 'cancelled', true);
  session.commandHistory = createTerminalCommandHistory(source, {
    promptToken: session.promptToken,
    loginPid: session.control.loginPid,
    promptKind: session.control.promptKind,
    childMarker: session.control.childMarker,
    startupIssue: session.control.startupIssue,
    shell: session.shellName?.includes('zsh') ? 'zsh' : session.shellName?.includes('bash') ? 'bash' : undefined,
    activity: session.control.state,
    matchesSubmission: session.control.matchesSubmission,
    finished(row, summary) {
      session.verification?.observe(row);
      session.incidents.observe(row, session.verification?.checks.some(c => c.command === row.command));
      session.liveCase?.observe(row);
      row.factSink?.(summary);
      delete row.factSink;
      require('./terminalCommandStore.cjs').finished(session, row);
    },
    change(state) {
      if (tabId && !session.disposed) send('terminal:command:changed', { tabId, sessionId, epoch: session.inputEpoch ?? 0, incident: session.incidents.summary(), ...state });
    },
    data(text) {
      session.control.output(text);
      const cap = session.capture;
      if (!cap?.id || cap.done) return;
      // Fixed-size ring keeps even a flood of single-byte chunks bounded.
      const bytes = Buffer.from(text.slice(-limit));
      cap.ring ??= Buffer.allocUnsafe(limit);
      const count = Math.min(bytes.length, limit);
      const first = Math.min(limit - cap.offset, count);
      bytes.copy(cap.ring, cap.offset, bytes.length - count, bytes.length - count + first);
      if (first < count) bytes.copy(cap.ring, 0, bytes.length - count + first);
      cap.offset = (cap.offset + count) % limit;
      cap.truncated ||= text.length > limit || cap.length + bytes.length > limit;
      cap.length = Math.min(limit, cap.length + count);
    },
    disabled() {
      session.commandRunning = false;
      session.pendingUserInput = true;
    },
    start(command) {
      session.control.start(command);
      const cap = session.capture;
      if (!cap?.id) return;
      cap.offset = 0;
      cap.length = 0;
      cap.truncated = false;
      return cap;
    },
    end(exitCode, captureId, trusted, kind) {
      const cap = session.capture;
      session.control.end(trusted, kind);
      if (!captureId || cap?.id !== captureId) return;
      cap.done = true;
      cleanupCapture(session);
      if (exitCode == null) cap.reject(new Error('终端退出状态未知'));
      else cap.resolve({ output: captureOutput(cap), exitCode, remote: !!cap.remoteNote,
        remoteNote: cap.remoteNote, truncated: cap.truncated });
    },
  });
}

function beginCapture(session, cap, command, toolCallId) {
  Object.assign(cap, { id: randomUUID(), toolCallId, command, offset: 0, length: 0 });
  const { topicId, requestId } = cap.control ?? {};
  if (toolCallId && topicId && requestId) cap.tool = { topicId, requestId, toolCallId };
  session.inputEpoch = (session.inputEpoch || 0) + 1;
  session.commandHistory.beginCapture(cap);
}
function captureOutput(cap) {
  if (!cap.length) return '';
  const bytes = cap.length < limit ? cap.ring.subarray(0, cap.length)
    : Buffer.concat([cap.ring.subarray(cap.offset), cap.ring.subarray(0, cap.offset)]);
  let start = 0;
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return stripVTControlCharacters(bytes.subarray(start).toString());
}
function cleanupCapture(session, status = 'unknown') {
  const cap = session.capture;
  if (!cap) return;
  session.capture = null;
  clearTimeout(cap.timer);
  if (cap.onAbort) cap.signal.removeEventListener('abort', cap.onAbort);
  if (cap.id && !cap.done) session.commandHistory.interrupt(cap.id, status);
}

function interrupt(session, status = 'cancelled', takeover = false) {
  const cap = session?.capture;
  if (!cap || cap.done) return false;
  const partial = status === 'timed-out' ? captureOutput(cap) : '';
  if (cap.id) session.control.recover();
  cleanupCapture(session, status);
  // A takeover detaches Pi. Only an explicit stop/timeout sends Ctrl+C.
  // A physical Ctrl+C is forwarded once by the regular input handler.
  if (cap.id && !takeover) {
    try { (session.stream || session.ptyProcess).write('\x03'); } catch { /* disconnected */ }
  }
  if (takeover) cap.control?.onTakeover?.();
  cap.reject(new Error(takeover ? '用户已接管终端，停止执行' : status === 'timed-out'
    ? '命令超时，已请求中断，等待 Shell 恢复' + (partial ? '\n已捕获的部分输出：\n' + partial : '') : '已取消'));
  return true;
}

async function runCommand(session, command, timeout, signal, guard, toolCallId, control, detectForeground) {
  if (!control?.isDiagnosis && session?.sshStartup === 'integrated') {
    const pending = session.control.waitForFirstPrompt(signal);
    if (pending) {
      await pending;
      if (session.inputEpoch !== 1 || session.disposed) throw new Error('终端状态已变化，未发送命令。请核对后重试');
    }
  }
  return new Promise((resolve, reject) => {
    if (!session) throw new Error('终端会话不存在或已关闭');
    signal?.throwIfAborted();
    if (session.capture) throw new TerminalBusyError();
    session.control.assertReady();
    const cap = {
      resolve, reject, signal, control,
      remoteNote: session.stream ? '⚠️ 命令在 SSH 远程会话中执行。' : null,
      armTimer() {
        clearTimeout(cap.timer);
        cap.timer = setTimeout(() => {
          if (session.capture === cap) interrupt(session, 'timed-out');
        }, Math.max(5000, Math.min(Number(timeout) || 60000, MAX_BASH_TIMEOUT_SEC * 1000)));
      },
    };
    session.capture = cap;
    if (signal) {
      cap.onAbort = () => { if (session.capture === cap) interrupt(session); };
      signal.addEventListener('abort', cap.onAbort, { once: true });
    }
    function fail(error) {
      if (session.capture !== cap) return;
      if (cap.id) session.control.recover();
      cleanupCapture(session);
      reject(error);
    }
    function send(fg) {
      if (session.capture !== cap) return;
      try {
        if (detectForeground && fg?.kind !== 'shell') {
          throw new Error('无法确认本地 Shell 空闲，未发送命令。请先检查前台程序或嵌套会话。');
        }
        guard?.();
        session.control.assertReady();
        control?.authorizeCommand?.(command, toolCallId);
        beginCapture(session, cap, command, toolCallId);
        cap.armTimer();
        (session.stream || session.ptyProcess).write(command + '\n');
      } catch (error) { fail(error); }
    }
    if (detectForeground) detectForeground(session).then(send, fail);
    else send();
  });
}

module.exports = {
  disposeSession, reserveTab, releaseTab, assertTab, attachHistory, beginCapture,
  captureOutput, cleanupCapture, interrupt, runCommand,
};
