const { readCommand, assertSingleLine } = require('./terminalCommandText.cjs');
const { insert, editDraft, contextFor, registerCommandActions } = require('./terminalCommandActions.cjs');
const { parseSuggestion, parseReply } = require('./ai/terminalSuggestion.cjs');
const { createTerminalCommandHistory } = require('./terminalCommandHistory.cjs');
const { createTerminalControl } = require('./terminalControl.cjs');

function fixture() {
  const writes = [];
  const session = { sessionId: 's', ptyProcess: { write: text => writes.push(text) } };
  session.commandHistory = createTerminalCommandHistory('shell', { promptToken: 'nonce', shell: 'zsh' });
  session.control = createTerminalControl(session);
  session.control.end(true);
  session.commandHistory.accept('\x1b]633;E;echo hello\x07\x1b]633;C\x07private token=FAKE\x1b]633;D;nonce;0\x07');
  const commandId = session.commandHistory.snapshot().latest.commandId;
  const input = { epoch: session.inputEpoch, commandId };
  return { session, writes, input };
}

it('checks foreground and epoch twice, writes exactly once and waits for submission', async () => {
  const { session, writes, input } = fixture();
  const send = () => insert(session, input, () => session, async () => ({ kind: 'shell' }));
  await send();
  await expect(send()).rejects.toThrow();
  expect(writes).toEqual(['echo hello']);
  expect(session.control.state()).toBe('editing');
  expect(session.capture).toBeUndefined();
});

it('cannot fill after a target switch, capture reservation or concurrent keystroke', async () => {
  const { session, writes, input } = fixture();
  await expect(insert(session, input, () => session, async () => ({ kind: 'unknown' }))).rejects.toThrow();
  let owner = session;
  await expect(insert(session, input, () => owner, async () => {
    owner = null;
    return { kind: 'shell' };
  })).rejects.toThrow();
  session.capture = {};
  await expect(insert(session, input, () => session)).rejects.toThrow();
  session.capture = null;
  await expect(insert(session, input, () => session, async () => {
    session.control.input('typed');
    return { kind: 'shell' };
  })).rejects.toThrow();
  expect(writes).toEqual([]);
});

it('only sends requested context, omits outputs, and redacts clipboard data', () => {
  const { session, input } = fixture();
  expect(contextFor(session, {})).toEqual({});
  const data = contextFor(session, { recent: true, selection: 'token=FAKE' });
  expect(JSON.stringify(data)).not.toMatch(/FAKE|private/);
  expect(data.commands[0].text).toBe('echo hello');
  const read = readCommand(session, { ...input, field: 'both' });
  expect(read.text).not.toContain('FAKE');
  expect(read.warnings).toHaveLength(1);
  expect(() => contextFor(session, { selection: '中文'.repeat(2000) })).toThrow();
});

it('rejects malformed and compound suggestions without guessing a command', () => {
  const result = command => JSON.stringify({ kind: 'command', command, explanation: '查看文件', cautions: [] });
  for (const text of ['ls\r', 'a\nb', '\x1b[200~ls', 'ls\t', 'x\0', 'x\u202ey', 'token=FAKE']) {
    expect(() => assertSingleLine(text)).toThrow();
  }
  for (const raw of ['not json', result('ls; pwd'), result('a && b'), result('$(pwd)'), result('ls\npwd')]) {
    expect(() => parseSuggestion(raw)).toThrow();
  }
  expect(parseSuggestion(result('ls -la')).command).toBe('ls -la');
});

it('distinguishes zsh prompt padding from real output and flags lossy captures', () => {
  const { session } = fixture();
  const history = session.commandHistory;
  const run = partial => {
    history.accept('\x1b]633;E;printf 200\x07' + partial + '\x1b]633;C\x07200\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m     \r \r\x1b]633;D;nonce;0\x07');
    return history.get(history.snapshot().latest.commandId);
  };
  expect(run('')).toMatchObject({ output: '200', lossyOutput: false, commandCompleteness: 'complete' });
  expect(run('\x1b]633;DF1;partial\x07').commandCompleteness).toBe('truncated');
});

it('edits only the changed suffix once and never submits, even for a converted Chinese prompt', () => {
  for (const [before, after, expected] of [
    ['git', 'git status', ' status'],
    ['gti', 'git', '\x7f\x7fit'],
    ['看进程','ps aux','\x7f\x7f\x7fps aux'],
    ['git', '', '\x7f\x7f\x7f'],
  ]) {
    const { session, writes } = fixture();
    session.control.input(before);
    const request = { epoch: session.inputEpoch, before, after };
    editDraft(session, request);
    expect(session.control.state()).toBe('editing');
    expect(() => editDraft(session, request)).toThrow();
    expect(writes).toEqual([expected]);
  }
});

it('rejects untrusted edits after keystrokes, tool capture, sensitive input and embedded controls', () => {
  const { session, writes } = fixture();
  const tryEdit = (after, before = 'ls') => editDraft(session, { epoch: session.inputEpoch, before, after });
  expect(() => tryEdit('ls -l')).toThrow();
  session.control.input('ls');
  for (const text of ['ls\n', 'ls\r', '\x03', 'token=PRIVATE']) expect(() => tryEdit(text)).toThrow();
  expect(() => tryEdit('ls', 'e\u0301')).toThrow();
  session.capture = {};
  expect(() => tryEdit('ls -l')).toThrow();
  session.capture = null;
  session.control.output('Password: ');
  expect(() => tryEdit('ls -l')).toThrow();
  expect(writes).toEqual([]);
});

it('uses redacted output only for requested evidence and scopes explanations to the command', () => {
  const { session, input } = fixture();
  const commandIds = [input.commandId];
  const result = contextFor(session, { mode:'analyze', commandIds });
  expect(result.evidence[0].text).toContain('private');
  expect(result.evidence[0].exitCode).toBe(0);
  expect(JSON.stringify(result)).not.toContain('FAKE');
  expect(contextFor(session, { mode:'explain', commandIds }).evidence[0].text).toBe('echo hello');
  expect(() => contextFor(session, { commandIds: Array(6).fill(input.commandId) })).toThrow();
  expect(() => contextFor(session, { commandIds: ['missing'] })).toThrow();
});

it('accepts a genuine suffix, but rejects rewritten, blank, unsafe or stale completions', async () => {
  const { session, writes } = fixture();
  const settings = require('./settingsSnapshot.cjs');
  const model = require('./ai/terminalSuggestion.cjs');
  const handlers = {};
  registerCommandActions({ handle(name, fn) { handlers[name] = fn; } }, {}, () => session);
  session.control.input('git sta');
  const payload = { question:'git sta', generationId:'g', mode:'complete', epoch:session.inputEpoch, confirmedContext:'{}' };
  const complete = () => handlers['terminal:command:suggest']({},payload);
  const config = vi.spyOn(settings,'resolveForSend').mockReturnValue({ apiConfig:{} });
  const generation = vi.spyOn(model,'generate');
  const suggestion = { kind:'command', command:'git status', explanation:'查看状态', cautions:[] };
  try {
    generation.mockResolvedValue(suggestion);
    await expect(complete()).resolves.toMatchObject({command:'git status',epoch:payload.epoch});
    for (const change of [
      { command:'git log' }, { command:'git sta ' }, { command:'git status > output' },
      { command:'git status | cat' }, { cautions:['需要确认'] }, { kind:'clarify' },
    ]) {
      generation.mockResolvedValue({...suggestion,...change});
      await expect(complete()).rejects.toThrow('没有合适的补全建议');
    }
    generation.mockImplementation(async () => { session.control.input('t'); return suggestion; });
    await expect(complete()).rejects.toThrow('终端已变化');
    expect(writes).toEqual([]);
    expect(session.suggestion).toBeUndefined();
  } finally {
    clearTimeout(session.suggestionTimer);
    generation.mockRestore();
    config.mockRestore();
  }
});

it('keeps a separate diagnosis when a multi-step suggestion is rejected, without exposing a command', () => {
  const summary = '命令显式退出，无法据此判断服务状态。';
  const unsafe = JSON.stringify({ kind: 'command', summary, command:'echo test; exit 23', explanation:'给出测试输出', cautions:[] });
  for (const mode of ['analyze','fix']) {
    const response = parseReply(unsafe, mode);
    expect(response.kind).toBe('answer');
    expect(response.text).toContain(summary);
    expect(response.text).not.toContain('echo test');
    expect(response.command).toBeUndefined();
  }
  expect(() => parseReply(unsafe,'ask')).toThrow();
  expect(() => parseSuggestion(unsafe)).toThrow();
  expect(() => parseReply('{"kind":"command"}','fix')).toThrow();
});
