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
