const { createHash, randomUUID } = require('node:crypto');
const { stripVTControlCharacters } = require('node:util');

// Never infer "ready" from screen text. A prompt emitted by our own shell
// hook is required even after cancellation, timeout, or leaving a full-screen app.
const passwordPrompt = /(?:\b(?:password|passphrase|verification code|one[- ]time (?:code|password)|otp|pin)(?: for [^:\r\n]{1,200})?|密码|口令|验证码)\s*[:：]\s*$/iu;
const reasons = {
  unknown: '尚未确认 Shell 提示符，可读取终端或手动操作',
  running: '终端正在执行命令',
  recognizing: '正在识别子 Shell，请等待就绪后再操作。',
  nested: '子 Shell 尚未启用命令识别。无法确认前台 Bash 或 Zsh，请手动操作或退出子 Shell。请勿重试或切换执行通道。',
  editing: '终端有未提交的输入，请先完成输入或按 Ctrl+C 清空',
  interactive: '终端处于交互程序中，请先退出该程序',
  password: '等待用户在终端输入密码或验证码，请勿索取凭据',
  recovering: '正在等待 Shell 返回，请先检查终端',
  closed: '终端已断开',
};

// Thrown only before a write. The active command and its owner are unaffected.
class TerminalBusyError extends Error {
  constructor() {
    super(reasons.running + '，未发送命令。Shell 就绪后可在本轮继续。');
  }
}

function createTerminalControl(session) {
  let ready = false;
  let closed = false;
  let recovering = false;
  let alternate = false;
  let password = false;
  let sensitiveInput = false;
  // Keep just the matched prefix length, never the credential being echoed.
  const parentMarker = session.promptToken && '\x1b]633;D;' + session.promptToken + ';';
  let markerLength = 0;
  let line = '';
  let submitted = 0;
  let paste = false;
  let loginPid, childToken, pending;
  let childCandidate = false, canProbe = false;
  // Prompt text is only a cue to verify the foreground process. It never
  // authorizes a tool write or completes an outstanding command.
  function childPrompt() {
    return childCandidate && !password && !alternate && !sensitiveInput && !session.pendingUserInput && !paste &&
      !session.capture && session.commandRunning && /[#$%]\s*$/.test(stripVTControlCharacters(line));
  }
  function cancelSetup() {
    clearTimeout(pending?.timer);
    pending = undefined;
  }
  function checkChild() {
    if (!canProbe || closed || pending?.challenge) return;
    cancelSetup();
    if (!childPrompt() || !loginPid || !session.conn) return;
    const attempt = { epoch: session.inputEpoch };
    pending = attempt;
    // Let split prompts, password requests and the rest of this PTY frame
    // settle. Any new input or output invalidates an outstanding probe.
    attempt.timer = setTimeout(async () => {
      const shell = await require('./sshShellStartup.cjs').detectChildShell(session.conn, loginPid);
      if (pending !== attempt) return;
      canProbe = false;
      const fail = () => {
        cancelSetup();
        session.commandHistory.changed();
      };
      if (!shell || closed || session.disposed || !childPrompt() || session.inputEpoch !== attempt.epoch) {
        return fail();
      }
      attempt.challenge = randomUUID();
      attempt.echo = true;
      attempt.timer = setTimeout(fail, 8000);
      session.manualEpoch++;
      session.inputEpoch++;
      try {
        const script = require('./terminalShellIntegration.cjs').childScript(attempt.challenge, shell);
        session.stream.write(script + '\r');
      } catch { fail(); }
    }, 150);
  }
  function childMarker(value) {
    if (!pending?.challenge || pending.key) return;
    const [, id, key] = value.split(';');
    if (id === pending.challenge && /^[a-f0-9]{32}$/.test(key)) pending.key = key;
  }
  function promptKind(value) {
    if (session.promptToken && value.startsWith('D;' + session.promptToken + ';')) return 'parent';
    const token = pending?.key || childToken;
    if (token && value.startsWith('D;' + token + ';')) return pending ? 'attached' : 'child';
  }

  // Bash DEBUG reports just the first simple command. Confirm exact, unedited
  // submissions without retaining typed text or reading the user's shell history.
  let typing, submission;
  function observeSubmission(previous, data) {
    if (previous === 'ready' && session.commandHistory?.bashFirstOnly) typing = createHash('sha256');
    submission = undefined;
    if (!typing) return;
    if (!['ready', 'editing'].includes(previous) || /[\x00-\x1f\x7f]/.test(data.replace(/\r?\n$|\r$/, ''))) {
      typing = undefined;
      return;
    }
    const text = data.replace(/\r?\n$|\r$/, '');
    typing.update(text);
    if (text !== data) {
      submission = typing.digest('hex');
      typing = undefined;
    }
  }

  function state() {
    if (closed) return 'closed';
    if (password) return 'password';
    if (alternate) return 'interactive';
    if (pending) return 'recognizing';
    if (childPrompt()) return 'nested';
    if (recovering) return 'recovering';
    if (session.commandRunning || session.capture?.id || (submitted && ready)) return 'running';
    if (session.pendingUserInput || paste) return 'editing';
    return ready ? 'ready' : 'unknown';
  }
  // Only an integrated SSH shell which has never accepted input may wait.
  // There is no capture, write or Ctrl+C until the normal execution checks pass.
  let finishStartup;
  let issue = session.sshStartup === 'integrated' ? 'initializing' : session.sshStartup;
  const timer = issue === 'initializing' ? setTimeout(() => {
    issue = 'missing';
    finishStartup?.(false);
    session.commandHistory.changed();
  }, 4000) : undefined;
  timer?.unref?.();
  function endStartup(success = false) {
    clearTimeout(timer);
    issue = undefined;
    finishStartup?.(success);
  }
  function startupIssue() { return state() === 'unknown' ? issue : undefined; }
  function waitForFirstPrompt(signal) {
    if (startupIssue() !== 'initializing' || session.inputEpoch) return;
    if (finishStartup) throw new Error('已有命令正在等待 Shell 就绪');
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const cancel = () => finishStartup?.(false);
      finishStartup = success => {
        finishStartup = undefined;
        signal?.removeEventListener('abort', cancel);
        if (success) resolve();
        else if (signal?.aborted) reject(signal.reason);
        else reject(new Error('未发送命令。' + (issue === 'missing' ? '未收到 Shell 就绪提示符，请重新连接。' :
          reasons[state()] || '终端状态已变化，请核对后重试')));
      };
      signal?.addEventListener('abort', cancel, {once:true});
    });
  }
  function notify(previous) {
    const current = state();
    const ended = issue && (current !== 'unknown' || session.inputEpoch);
    if (ended) endStartup(current === 'ready' && session.inputEpoch === 1);
    if (previous !== current || ended) session.commandHistory.changed();
  }
  function waiting(value) {
    if (password === value) return;
    password = value;
    const cap = session.capture;
    if (!cap?.id) return;
    if (value) {
      clearTimeout(cap.timer);
      cap.control?.onPassword?.();
    } else cap.armTimer?.();
  }
  function output(text) {
    const previous = state();
    // Preserve fragmented CSI and password prompts, without accumulating logs.
    const tail = (line + text.slice(-1024)).slice(-1024);
    for (const match of (line.slice(-18) + text).matchAll(/\x1b\[\?(?:47|1047|1049)([hl])/g)) {
      alternate = match[1] === 'h';
    }
    line = tail.slice(Math.max(tail.lastIndexOf('\n'), tail.lastIndexOf('\r')) + 1);
    if (!sensitiveInput) waiting(passwordPrompt.test(stripVTControlCharacters(line)));
    if (alternate) canProbe = false;
    if (alternate && pending) cancelSetup();
    checkChild();
    notify(previous);
  }
  // Suppress even an accidental echo of a response. No typed credential is
  // retained for comparison, sent to the history parser, or rendered by xterm.
  function filterEcho(text) {
    if (pending?.echo) {
      // Hide the bootstrap line echoed by readline/ZLE, including split reads.
      const end = text.search(/\n|\x1b\]/);
      if (end < 0 && !text.endsWith('\x1b')) return '';
      pending.echo = false;
      text = end < 0 ? '\x1b' : text.slice(end);
    }
    if (!sensitiveInput) return text;
    const marker = childToken ? '\x1b]633;D;' + childToken + ';' : parentMarker;
    if (markerLength) text = marker.slice(0, markerLength) + text;
    markerLength = 0;
    const newline = text.indexOf('\n');
    const prompt = marker ? text.indexOf(marker) : -1;
    if (newline < 0 && prompt < 0) {
      const esc = text.lastIndexOf('\x1b');
      if (esc >= 0 && marker?.startsWith(text.slice(esc))) markerLength = text.length - esc;
      return '';
    }
    sensitiveInput = false;
    line = '';
    return prompt >= 0 && (newline < 0 || prompt < newline) ? text.slice(prompt) : '\r\n' + text.slice(newline + 1);
  }
  function input(data) {
    // Terminal-generated replies (cursor report, focus, device attributes)
    // are not keystrokes. They must not steal control from a running tool.
    if (!data || /^\x1b\[(?:[IO]|\d+;\d+R|[?>][\d;]*c)$/.test(data)) return;
    session.manualEpoch = (session.manualEpoch || 0) + 1;
    session.inputEpoch = (session.inputEpoch || 0) + 1;
    const previous = state();
    if (!password) canProbe = false;
    cancelSetup();
    if (childCandidate && !password) line = '';
    observeSubmission(previous, data);
    if (data.includes('\x03')) {
      sensitiveInput = false;
      markerLength = 0;
      waiting(false);
      submitted = 0;
      paste = false;
      session.pendingUserInput = false;
      if (session.capture) session.takeOver();
      ready = false;
      recovering = true;
    } else if (password) {
      sensitiveInput = true;
      if (/[\r\n]/.test(data)) {
        line = '';
        waiting(false);
      }
    } else if (!alternate) {
      // Track typeahead across prompts. An early completion must never
      // clear a half-written line that belongs to the next command.
      for (const part of data.split(/(\x1b\[20[01]~|\r\n|[\r\n])/)) {
        if (!part) continue;
        if (part === '\x1b[200~') paste = true;
        else if (part === '\x1b[201~') paste = false;
        else if (!paste && /^[\r\n]/.test(part)) {
          session.pendingUserInput = false;
          if (!session.commandRunning && !session.capture?.id) submitted++;
        } else session.pendingUserInput = true;
      }
    }
    notify(previous);
  }
  function end(trusted, kind) {
    typing = submission = undefined;
    const previous = state();
    session.commandRunning = false;
    if (trusted) {
      if (kind === 'attached') childToken = pending.key;
      else if (kind === 'parent') childToken = undefined;
      cancelSetup();
      canProbe = childCandidate = false;
      session.inputEpoch = (session.inputEpoch || 0) + 1;
      submitted = Math.max(0, submitted - 1);
      ready = true;
      recovering = false;
      line = '';
      sensitiveInput = false;
      markerLength = 0;
      waiting(false);
    }
    notify(previous);
  }
  return {
    state, input, output, end, filterEcho, waitForFirstPrompt, startupIssue,
    matchesSubmission(command) {
      return !!submission && submission === createHash('sha256').update(command).digest('hex');
    },
    loginPid(pid) { if (Number.isSafeInteger(pid) && pid > 1) loginPid = pid; },
    childMarker, promptKind,
    get inChild() { return !!childToken; },
    start(command) {
      cancelSetup();
      canProbe = childCandidate = session.sshStartup === 'integrated' && ready && !childToken && !session.capture && submitted === 1 &&
        /^(?:(?:sudo +)?su(?: +-)?(?: +[\w][\w.-]*)?|sudo +-[is])$/.test(command?.trim());
      session.commandRunning = true;
      ready = false;
      line = '';
      endStartup();
    },
    recover() { recovering = true; ready = false; },
    close() { cancelSetup(); closed = true; ready = false; endStartup(); },
    assertReady() {
      if (startupIssue() === 'plain') throw new Error('未启用命令识别，未发送命令。可手动操作终端。');
      if (startupIssue() === 'missing') throw new Error('未收到 Shell 就绪提示符，未发送命令。请重新连接。');
      if (startupIssue() === 'timeout')
        throw new Error('SSH Shell 探测超时，未发送命令。请重新连接终端后重试。');
      const current = state();
      if (current === 'running') throw new TerminalBusyError();
      const reason = reasons[current];
      if (reason) throw new Error('终端状态已变化，未发送命令。' + reason);
    },
  };
}
module.exports = { createTerminalControl, TerminalBusyError };
