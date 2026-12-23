const { createTerminalCommandHistory } = require('./terminalCommandHistory.cjs');

it('records command, working directory, output and exit code across split OSC markers', () => {
  const history = createTerminalCommandHistory();
  history.accept('\x1b]7;file://localhost/tmp/test%20dir\x07prompt> false\r\n\x1b]6');
  history.accept('33;E;false\x07\x1b]633;C\x07\x1b[31mfailed\x1b[0m\r\n\x1b]633;D;');
  history.accept('3\x07prompt>');
  expect(history.latest()).toEqual({
    command: 'false', commandSource: 'shell', cwd: '/tmp/test dir', output: 'failed', exitCode: 3, truncated: false,
  });
  history.accept('\x1b]633;E;true\x07\x1b]633;C\x07\x1b]633;D;0\x07');
  expect(history.latest()?.exitCode).toBe(0);
  expect(history.latest(true)?.command).toBe('false');
});

it('keeps the command result unknown for SSH sessions that only emitted an exit marker', () => {
  const history = createTerminalCommandHistory('ssh');
  history.accept('remote prompt\r\nunknown output\x1b]633;D;0\x07');
  expect(history.latest()).toBeNull();
});

const osc = value => '\x1b]633;' + value + '\x07';
it('pairs each command with its own filtered display offsets, even within a single write', () => {
  const history = createTerminalCommandHistory('ssh', { promptToken: 'nonce' });
  const prompt = osc('D;nonce;0');
  const start = osc('E;id') + osc('C');
  const raw = prompt + '$ id\r\n' + start + '42\r\n' + prompt + '$ id\r\n' + start + '43\r\n' + prompt + '$ ';
  const frame = history.accept(raw);
  expect(frame.data).toBe('$ id\r\n42\r\n$ id\r\n43\r\n$ ');
  expect(frame.boundaries.map(b => b.at)).toEqual([0,6,10,10,16,20,20]);
  const ids = frame.boundaries.filter(b => b.row).map(b => b.row.commandId);
  expect(ids).toEqual([ids[0], ids[0], ids[2], ids[2]]);
  expect(ids[0]).not.toBe(ids[2]);
});

it('keeps split control sequences aligned with the UTF-16 display and never echoes private fields', () => {
  const history = createTerminalCommandHistory('ssh', { promptToken: 'nonce' });
  const tool = { topicId: 'a', requestId: 'b', toolCallId: 'c' };
  const agent = { id: 'task', command: 'secret', tool };
  const h = createTerminalCommandHistory('ssh', { promptToken: 'nonce', start: () => agent });
  h.beginCapture(agent);
  const frame = h.accept('中🙂\x1b]7;file://host/dir\x07' + osc('C') + 'hello\x1b]633;D;nonce;0\x1b', s => s.includes('file://') ? '' : s);
  expect(frame.data).toBe('中🙂hello');
  expect(frame.boundaries[0]).toMatchObject({at:3, kind:'start', row:{source:'agent',tool}});
  const last = h.accept('\\');
  expect(last.data).toBe('');
  expect(last.boundaries.map(b => b.kind)).toEqual(['end','prompt']);
  expect(JSON.stringify([frame,last])).not.toMatch(/secret|nonce|host/);
  expect(history.accept(osc('D;0')).boundaries).toBeUndefined();
});

it.each(['shell', 'bash-first-command'])('publishes only the revision of a verified %s working directory', source => {
  const history = createTerminalCommandHistory(source, { promptToken: 'local' });
  const prompt = '\x1b]633;D;local;0\x07';
  const cwd = '\x1b]7;file://localhost/work/中文 %20\x07';
  history.accept(cwd);
  expect(history.snapshot().directoryRevision).toBeUndefined();
  history.accept(prompt + cwd.slice(0, 2));
  history.accept(cwd.slice(2));
  expect(history.trustedCwd).toBe('/work/中文 %20');
  expect(history.snapshot().directoryRevision).toBe(1);
  history.accept(prompt + cwd);
  history.accept('\x1b]7;file://localhost/other\x07');
  expect(history.snapshot().directoryRevision).toBe(1);
  history.accept(prompt + '\x1b]7;file://localhost/other\x07');
  expect(history.snapshot().directoryRevision).toBe(2);
  expect(JSON.stringify(history.snapshot())).not.toContain('/other');
});
