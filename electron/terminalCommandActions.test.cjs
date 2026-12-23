const { readCommand, assertSingleLine } = require('./terminalCommandText.cjs');
const { insert, contextFor } = require('./terminalCommandActions.cjs');
const { parseSuggestion } = require('./ai/terminalSuggestion.cjs');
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
