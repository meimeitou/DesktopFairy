const { stripVTControlCharacters } = require('node:util');
const { randomUUID } = require('node:crypto');

const MAX_OUTPUT = 4096;
const OSC_PREFIXES = ['\x1b]633;', '\x1b]7;'];

function summary(record, includeLabel = false) {
  if (!record) return null;
  const { commandId, source, status, exitCode, startedAt, durationMs, truncated, commandSource } = record;
  // Do not send arguments, cwd, or shell output with unsolicited events.
  const name = record.command.trim().split(/\s/, 1)[0];
  const label = includeLabel && /^[a-zA-Z][\w.-]{0,30}$/.test(name) ? name : undefined;
  return { commandId, source, status, exitCode, startedAt, durationMs, truncated, commandSource, label, tool: record.tool,
    sequence: record.sequence, commandCompleteness: record.commandCompleteness, sawStart: record.evidence === 'shell', trustedEnd: record.trustedEnd };
}

function createTerminalCommandHistory(commandSource = 'shell', hooks = {}) {
  let tail = '';
  let previousDirectory, directoryRevision = 0;
  let cwd = null, trustedCwd, expectCwd = false;
  let command = '';
  let active;
  let sequence = 0;
  let incomplete = false;
  let matchedSubmission = false;
  let revision = 0;
  let integrated = false;
  let taggedPrompt = false;
  let loginShell, inChild = false;
  let detectedShell = hooks.shell;
  let shell = commandSource;
  const records = [];
  function snapshot(includeRecent = false) {
    const startupIssue = hooks.startupIssue?.();
    return { revision, ...(inChild && {inChild}), ...(directoryRevision && {directoryRevision}), integrated, detectedShell, activity: hooks.activity?.(), current: summary(active), latest: summary(records[0]),
      ...(startupIssue && { startupIssue }),
      ...(startupIssue === 'timeout' && {sshProbeTimedOut:true}),
      ...(includeRecent && { recent: records.map((item) => summary(item, true)) }) };
  }
  function changed() {
    revision++;
    hooks.change?.(snapshot());
  }
  function append(text) {
    if (!text) return;
    hooks.data?.(text);
    if (!active) return;
    active.interactive ||= ['interactive', 'password'].includes(hooks.activity?.());
    active.truncated ||= active.output.length + text.length > MAX_OUTPUT;
    active.output = (active.output + text.slice(-MAX_OUTPUT)).slice(-MAX_OUTPUT);
  }
  function finish(status, exitCode = null) {
    if (!active) return;
    const { start, ...record } = active;
    if (matchedSubmission && record.commandCompleteness === 'first' && record.trustedEnd && status === 'exited') {
      record.commandCompleteness = 'complete';
    }
    active = undefined;
    // Zsh PROMPT_SP prints a reverse-video end-of-line glyph + padding before
    // precmd, including for commands that do not end in a newline. Strip only
    // this exact shell suffix from evidence, never from the displayed PTY.
    if (detectedShell === 'zsh' && record.trustedEnd) {
      record.output = record.output.replace(/\x1b\[1m\x1b\[7m[%#]\x1b\[27m\x1b\[1m\x1b\[0m +\r \r$/, '');
    }
    const plain = stripVTControlCharacters(record.output);
    record.lossyOutput = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|\r(?!\n)/.test(plain) || plain !== record.output || plain.replace(/[\r\n]+$/, '') !== plain.trimEnd();
    records.unshift({ ...record, output: plain.trimEnd(),
      durationMs: Math.max(0, Math.round(performance.now() - start)), status, exitCode });
    if (records.length > 20) records.pop();
    hooks.finished?.(records[0], summary(records[0]));
    changed();
  }
  function begin(agent, evidence) {
    const text = agent ? agent.command : command;
    matchedSubmission = !agent && shell === 'bash-first-command' && hooks.matchesSubmission?.(text);
    const partial = agent ? text.length > 2048 : incomplete;
    active = { commandId: randomUUID(), sequence: ++sequence,
      commandCompleteness: !text ? 'missing' : partial ? 'truncated' :
        !agent && shell === 'bash-first-command' ? 'first' : 'complete', command: agent ? agent.command.slice(0, 2048) : command,
      commandSource: agent ? 'agent' : shell, cwd, output: '', truncated: false,
      source: agent ? 'agent' : 'user', captureId: agent?.id, factSink: agent?.control?.onFact,
      isDiagnosis: agent?.control?.isDiagnosis === true, toolCallId: agent?.toolCallId, tool: agent?.tool,
      start: performance.now(), startedAt: Date.now(), evidence, status: 'running', exitCode: null };
    command = '';
    incomplete = false;
    changed();
  }
  function event(code, value, mark) {
    // Only this session's shell can acknowledge readiness. Untagged OSC
    // reports are still useful as history on a plain SSH connection.
    if (code === '633' && value.startsWith('DFpid;')) {
      if (!taggedPrompt && hooks.promptToken && value.startsWith('DFpid;' + hooks.promptToken + ';')) {
        hooks.loginPid?.(Number(value.slice(hooks.promptToken.length + 7)));
      }
      return;
    }
    if (code === '633' && value.startsWith('DFchild;')) {
      hooks.childMarker?.(value);
      return;
    }
    const kind = code === '633' && value.startsWith('D;') && (hooks.promptKind
      ? hooks.promptKind(value)
      : hooks.promptToken && value.startsWith('D;' + hooks.promptToken + ';') && 'parent');
    const trusted = !!kind;
    if (expectCwd && code === '7') {
      trustedCwd = /^file:\/\/[^/]*(\/.*)$/.exec(value)?.[1];
      // Notify without exposing the path or resetting manual browsing on every prompt.
      if (trustedCwd && trustedCwd !== previousDirectory) {
        previousDirectory = trustedCwd;
        directoryRevision++;
        changed();
      }
    }
    expectCwd = trusted;
    if (trusted || value === 'DF1;off') trustedCwd = undefined;
    if (trusted) {
      taggedPrompt = true;
      value = 'D;' + value.slice(value.indexOf(';', 2) + 1);
      if (kind === 'parent' && inChild) {
        inChild = false;
        detectedShell = loginShell;
        shell = detectedShell === 'bash' ? 'bash-first-command' : commandSource;
      }
    }
    if (code === '7') {
      const match = /^file:\/\/[^/]*(\/.*)$/.exec(value);
      try { cwd = match ? decodeURIComponent(match[1]) : null; } catch { cwd = null; }
    } else if (value.startsWith('E;')) {
      command = value.slice(2);
      incomplete = false;
      if (commandSource === 'ssh') command = command.split(';')[0].replace(/\\(x[\da-f]{2}|\\)/gi,
        (_, escape) => escape === '\\' ? '\\' : String.fromCharCode(parseInt(escape.slice(1), 16)));
      // Hooks cap command text and flag lossy control-character conversions.
      incomplete = command.length >= 2048 || /[\x00-\x1f\x7f]/.test(command);
      command = command.slice(0, 2048);
    } else if (value === 'DF1;partial') {
      incomplete = true;
    } else if (value === 'C') {
      const agent = hooks.start?.(command);
      if (agent && active?.captureId === agent.id) {
        if (active.evidence === 'shell') return;
        active.evidence = 'shell';
        active.output = '';
        active.truncated = false;
        command = '';
      } else {
        finish('unknown');
        begin(agent, 'shell');
      }
      mark('start', active);
    } else if (/^DF1;(bash|zsh|off)$/.test(value)) {
      if (!inChild && taggedPrompt) loginShell = detectedShell;
      integrated = value !== 'DF1;off';
      detectedShell = integrated ? value.slice(4) : undefined;
      if (!integrated) {
        hooks.disabled?.();
        active = undefined;
        command = '';
        cwd = null;
      }
      shell = value === 'DF1;bash' ? 'bash-first-command' : commandSource;
      changed();
    } else if (/^D(?:;-?\d+)?$/.test(value)) {
      if (!trusted && hooks.promptToken && (active?.captureId || taggedPrompt)) return;
      // Syntax errors can return to the shell before preexec. A matching
      // prompt releases the terminal, but cannot prove the command ran.
      // The child prompt cannot prove that the outer su process exited.
      if (kind === 'attached') {
        inChild = true;
        if (active) {
          active.output = '';
          active.interactive = true;
        }
      }
      const missingStart = active?.evidence === 'capture';
      if (missingStart && !trusted) return;
      const n = missingStart || kind === 'attached' ? NaN : Number(value.split(';').at(-1));
      const exitCode = Number.isInteger(n) && n >= 0 && n <= 255 ? n : null;
      if (active || trusted) integrated = true;
      const ended = active && !missingStart;
      if (active) active.trustedEnd = trusted && kind !== 'attached';
      hooks.end?.(exitCode, active?.captureId, trusted, kind);
      finish(exitCode == null ? 'unknown' : 'exited', exitCode);
      if (ended) mark('end', records[0]);
      if (trusted) mark('prompt');
      command = '';
    }
  }
  return {
    // Offset is in the filtered UTF-16 string that will actually reach xterm.
    // Do not infer a cursor position from the separate status notifications.
    accept(chunk, filter) {
      const text = tail + chunk;
      tail = '';
      const frame = { data: '' };
      const display = (part) => {
        if (part) frame.data += filter ? filter(part) : part;
      };
      const ordinary = (part) => { if (part) expectCwd = false; append(part); display(part); };
      const mark = (kind, record) => {
        const boundary = { at: frame.data.length, kind };
        if (record) boundary.row = summary(record);
        (frame.boundaries ??= []).push(boundary);
      };
      const pattern = /\x1b\](633|7);/g;
      let cursor = 0;
      for (let marker; (marker = pattern.exec(text));) {
        ordinary(text.slice(cursor, marker.index));
        const end = /\x07|\x1b\\/g;
        end.lastIndex = pattern.lastIndex;
        const terminator = end.exec(text);
        if (!terminator) {
          if (text.length - marker.index <= 8192) tail = text.slice(marker.index);
          else display(text.slice(marker.index));
          return frame;
        }
        if (terminator.index - marker.index <= 8192) {
          event(marker[1], text.slice(pattern.lastIndex, terminator.index), mark);
        }
        if (marker[1] === '7') display(text.slice(marker.index, end.lastIndex));
        cursor = pattern.lastIndex = end.lastIndex;
      }
      const partial = text.lastIndexOf('\x1b');
      if (partial >= cursor && OSC_PREFIXES.some((prefix) => prefix.startsWith(text.slice(partial)))) {
        ordinary(text.slice(cursor, partial));
        tail = text.slice(partial);
      } else ordinary(text.slice(cursor));
      return frame;
    },
    disconnect() {
      finish('disconnected');
      tail = command = '';
      records.length = 0;
    },
    beginCapture(cap) { finish('unknown'); begin(cap, 'capture'); },
    interrupt(id, status) { if (active?.captureId === id) finish(status); },
    latest(failureOnly = false) {
      const record = records.find((row) => row.status === 'exited' && (!failureOnly || row.exitCode !== 0));
      if (!record) return null;
      const { command, commandSource, cwd, output, exitCode, truncated } = record;
      return { command, commandSource, cwd, output, exitCode, truncated };
    },
    get running() { return active; },
    get bashFirstOnly() { return shell === 'bash-first-command'; },
    get sequence() { return sequence; },
    get trustedCwd() { return trustedCwd; },
    get cwd() { return cwd; },
    get: (id) => records.find((row) => row.commandId === id),
    snapshot, changed,
  };
}

module.exports = { createTerminalCommandHistory };
