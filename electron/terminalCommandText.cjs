const { stripVTControlCharacters } = require('node:util');

function redact(text) {
  return stripVTControlCharacters(text)
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gi, '[密钥已隐藏]')
    .replace(/(?:^|\n)[A-Za-z0-9+/=\s]+-----END [^\n]*PRIVATE KEY-----/gi, '\n[密钥已隐藏]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@')
    .replace(/((?:authorization|cookie|set-cookie)\s*:\s*)[^\r\n]+/gi, '$1***')
    .replace(/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|bearer|--?pass|-p)["']?(?:\s*[:=]\s*|\s+))(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,
      (match, prefix, index, line) => {
        const before = line.slice(0, index);
        if (prefix === '-p ' && (/^\s*mkdir $/.test(before) ||
          (/^\s*ssh $/.test(before) && /^-p \d{1,5}$/.test(match)))) return match;
        return prefix + '***';
      })
    .replace(/(\b(?:curl|wget)\b[^;\n]*?\s(?:-u|--user)(?:[= ]+|(?=[^-\s])))(?:"[^"\n]*"|'[^'\n]*'|\S+)/gi, '$1***')
    .replace(/(\b(?:mysql|mysqldump|mariadb)\b[^;\n]*?\s-p)(?!\s)(\S+)/gi, '$1***')
    .replace(/(\b(?:sshpass\s+-p|docker\s+login\s+--password)\s+)\S+/gi, '$1***')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[A-Za-z0-9_-]{8,}/g, '***');
}

function assertSingleLine(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2048 ||
    /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(text) || !text.isWellFormed()) {
    throw new Error('只能填入不含控制字符的完整单行命令');
  }
  if (redact(text) !== text) throw new Error('命令可能包含凭据，请自行检查');
  return text;
}

function historyRow(session, id) {
  const row = session.commandHistory.get(id);
  if (!row) throw new Error('命令记录已过期，请移除后重试');
  return row;
}

function readCommand(session, { commandId, field }) {
  const row = historyRow(session, commandId);
  const command = field === 'output' ? '' : row.command;
  const output = field === 'command' ? '' : row.output;
  const raw = [command, output].filter(Boolean).join('\n');
  const text = redact(raw);
  const warnings = [];
  if (!text.trim()) throw new Error('没有可用的命令或输出');
  if (text !== raw) warnings.push('已遮盖可能的敏感信息');
  if (command && row.commandCompleteness !== 'complete') warnings.push('仅记录了部分命令');
  if (output && row.truncated) warnings.push('输出仅保留末尾部分');
  return { text, warnings, epoch: session.inputEpoch ?? 0 };
}

module.exports = { redact, assertSingleLine, historyRow, readCommand };
