const { stripVTControlCharacters } = require('node:util');

const MAX_OUTPUT = 4096;
const OSC_PREFIXES = ['\x1b]633;', '\x1b]7;'];

function createTerminalCommandHistory(commandSource = 'shell') {
  let tail = '';
  let cwd = null;
  let command = '';
  let active;
  let last = null;
  let failed = null;

  function append(text) {
    if (!active || !text) return;
    const next = active.output + text;
    active.truncated ||= next.length > MAX_OUTPUT;
    active.output = next.slice(-MAX_OUTPUT);
  }

  function event(code, value) {
    if (code === '7') {
      const match = /^file:\/\/[^/]*(\/.*)$/.exec(value);
      if (match) {
        try { cwd = decodeURIComponent(match[1]); } catch { cwd = null; }
      }
    } else if (value.startsWith('E;')) {
      command = value.slice(2, 2050);
      // VS Code may append a nonce after an escaped command line.
      if (commandSource === 'ssh') command = command.split(';')[0].replace(/\\x([a-f\d]{2})/gi,
        (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))).replace(/\\\\/g, '\\');
    } else if (value === 'C') {
      active = command ? { command, commandSource, cwd, output: '', truncated: false } : undefined;
      command = '';
    } else if (/^D;-?\d+$/.test(value) && active) {
      const exitCode = Number(value.slice(2));
      last = { ...active, output: stripVTControlCharacters(active.output).trimEnd(), exitCode };
      if (exitCode !== 0) failed = last;
      active = undefined;
    }
  }

  return {
    accept(chunk) {
      const text = tail + chunk;
      tail = '';
      const pattern = /\x1b\](633|7);/g;
      let cursor = 0;
      for (let marker; (marker = pattern.exec(text));) {
        append(text.slice(cursor, marker.index));
        const end = /\x07|\x1b\\/g;
        end.lastIndex = pattern.lastIndex;
        const terminator = end.exec(text);
        if (!terminator) {
          if (text.length - marker.index <= 8192) tail = text.slice(marker.index);
          return;
        }
        event(marker[1], text.slice(pattern.lastIndex, terminator.index));
        cursor = pattern.lastIndex = end.lastIndex;
      }
      const partial = text.lastIndexOf('\x1b');
      if (partial >= cursor && OSC_PREFIXES.some((prefix) => prefix.startsWith(text.slice(partial)))) {
        append(text.slice(cursor, partial));
        tail = text.slice(partial);
      } else append(text.slice(cursor));
    },
    latest(failureOnly = false) { return failureOnly ? failed : last; },
  };
}

module.exports = { createTerminalCommandHistory };
