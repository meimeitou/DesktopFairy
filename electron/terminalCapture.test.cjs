const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { createTerminalCommandHistory } = require('./terminalCommandHistory.cjs');
const { integrationScript } = require('./terminalShellIntegration.cjs');
const { attachHistory, beginCapture, assertTab, reserveTab, releaseTab } = require('./terminalSessionState.cjs');

function fixture() {
  const session = { sender: {}, tabId: 'one', sessionId: 'ssh_test' };
  const send = vi.fn();
  attachHistory(session, 'ssh', send);
  const capture = () => {
    const cap = { resolve: vi.fn(), reject: vi.fn(), remoteNote: 'remote' };
    session.capture = cap;
    beginCapture(session, cap, 'test-secret', 'test-tool');
    return cap;
  };
  return { session, history: session.commandHistory, send, capture };
}
const osc = (data) => `\x1b]633;${data}\x07`;

it('keeps the last 20 records by id across multiple events per batch, ANSI and split ST', () => {
  const { history, send, session } = fixture();
  const raw = osc('E;echo\\x3b one;nonce') + osc('C') + '\x1b[31m中文\x1b[0m' + '\x1b]633;D;7\x1b\\';
  for (const char of raw) history.accept(char);
  const id = history.snapshot().latest.commandId;
  expect(session.commandRunning).toBe(false);
  expect(history.get(id)).toMatchObject({ command: 'echo; one', output: '中文', exitCode: 7 });
  expect(JSON.stringify(send.mock.calls)).not.toContain('中文');
  history.accept((osc('C') + osc('D;0')).repeat(19));
  expect(history.get(id).exitCode).toBe(7);
  history.accept(osc('C') + osc('D;1'));
  expect(history.get(id)).toBeUndefined();
  expect(history.snapshot(true).recent).toHaveLength(20);
});

it('bounds tool capture separately, associates a single record and never broadcasts arguments', () => {
  const { history, capture, send } = fixture();
  const cap = capture();
  history.accept('echo' + osc('E;test-secret') + osc('C'));
  history.accept('x'.repeat(10 * 1024 * 1024));
  history.accept('结果' + osc('D;2') + 'prompt');
  const result = cap.resolve.mock.calls[0][0];
  expect(result.output.endsWith('结果')).toBe(true);
  expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(1024 * 1024);
  expect(result.truncated).toBe(true);
  expect(history.snapshot(true).recent).toHaveLength(1);
  expect(history.latest().output.length).toBeLessThanOrEqual(4096);
  expect(history.get(history.snapshot().latest.commandId)).toMatchObject({
    toolCallId: 'test-tool', source: 'agent', evidence: 'shell', exitCode: 2, truncated: true,
  });
  expect(JSON.stringify(send.mock.calls)).not.toContain('test-secret');
});

it('does not let a late synthetic exit resolve a new capture or claim integration', () => {
  const { history, capture } = fixture();
  const first = capture();
  history.interrupt(first.id, 'timed-out');
  const second = capture();
  history.accept(osc(`DFEnd;${first.id};1`) + osc('D;0'));
  expect(second.resolve).not.toHaveBeenCalled();
  history.accept(osc(`DFEnd;${second.id};3`));
  expect(second.resolve).not.toHaveBeenCalled();
  expect(history.snapshot().integrated).toBe(false);
  history.accept(osc('C') + osc('D;3'));
  expect(second.resolve).toHaveBeenCalledWith(expect.objectContaining({ exitCode: 3 }));
  expect(history.snapshot().integrated).toBe(true);
  expect(history.snapshot(true).recent.map(r => r.status)).toEqual(['exited', 'timed-out']);
});

it('classifies a cancellation separately and ignores unpaired exits', () => {
  const { history, capture, session } = fixture();
  const cap = capture();
  history.accept(osc('C'));
  session.takeOver();
  history.accept(osc('D;130') + osc('D;1'));
  expect(cap.reject).toHaveBeenCalledOnce();
  expect(history.snapshot().latest.status).toBe('cancelled');
  expect(history.latest(true)).toBeNull();
});

it('rejects a stale session even after a late exit from that tab', () => {
  const { session } = fixture();
  reserveTab(session.sender, 'one', session.sessionId);
  assertTab(session, 'one');
  expect(() => assertTab(session, 'two')).toThrow();
  reserveTab(session.sender, 'one', 'new');
  releaseTab(session.sender, 'one', session.sessionId);
  expect(() => assertTab(session, 'one')).toThrow();
  assertTab({ ...session, sessionId: 'new' }, 'one');
  expect(() => assertTab({ ...session, sender: {} }, 'one')).toThrow();
});

it.each(['bash', 'zsh'])('integrates with interactive %s and stops on request', (shell) => {
  if (!existsSync('/bin/' + shell)) return;
  const script = integrationScript(shell);
  const result = spawnSync('/bin/' + shell, shell === 'bash' ? ['--noprofile', '--norc', '-i'] : ['-f', '-i'], {
    input: [script, 'true', 'false', integrationScript(shell, true), 'echo after-off', 'exit', ''].join('\n'),
    env: { PATH: '/bin:/usr/bin', HOME: '/tmp', HISTFILE: '/dev/null', TERM: 'dumb' },
    encoding: 'utf8', timeout: 3000,
  });
  expect(result.status).toBe(0);
  const history = createTerminalCommandHistory('ssh');
  history.accept(result.stdout);
  expect(history.latest()).toMatchObject({ command: 'false', exitCode: 1 });
  expect(history.snapshot().integrated).toBe(false);
  expect(history.snapshot().current).toBeNull();
});
