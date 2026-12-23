const { createTerminalCommandHistory } = require('./terminalCommandHistory.cjs');
const { dispose } = require('./sftpTransferService.cjs');

it('only suggests the raw OSC 7 directory immediately following the current shell marker', () => {
  const history = createTerminalCommandHistory('ssh', { promptToken: 'current' });
  const prompt = '\x1b]633;D;current;0\x07';
  const cwd = '\x1b]7;file://host/work%20dir\x07';
  history.accept(cwd);
  expect(history.trustedCwd).toBeUndefined();
  history.accept(prompt + 'other output' + cwd);
  expect(history.trustedCwd).toBeUndefined();
  history.accept(prompt + cwd.slice(0, 2));
  history.accept(cwd.slice(2));
  expect(history.trustedCwd).toBe('/work%20dir');
  const rev = history.snapshot().directoryRevision;
  expect(rev).toBe(1);
  history.accept(prompt + cwd);
  expect(history.snapshot().directoryRevision).toBe(rev);
  history.accept('\x1b]7;file://host/spoofed\x07');
  expect(history.trustedCwd).toBe('/work%20dir');
  history.accept(prompt + '\x1b]7;file://host/new\x07');
  expect(history.snapshot().directoryRevision).toBe(rev + 1);
  expect(JSON.stringify(history.snapshot())).not.toContain('/new');
  history.accept(prompt);
  expect(history.trustedCwd).toBeUndefined();
});

it('disconnect aborts active work and forgets conflict approvals and unconfirmed selections', () => {
  const abort = new AbortController();
  const jobs = ['completed', 'cancelled', 'running', 'conflict', 'queued', 'publishing'].map(status => ({
    info: { status, id: status }, choice: 'replace', batch: { policy: 'replace' },
    abort: status === 'running' ? abort : undefined,
  }));
  const files = { jobs, picks: new Map([['token', []]]) };
  const retry = dispose({ files });
  expect(abort.signal.aborted).toBe(true);
  expect(files.picks.size).toBe(0);
  expect(retry.map(job => job.info.id)).toEqual(['running', 'conflict', 'queued', 'publishing']);
  expect(retry.every(job => job.info.status === 'failed' && !job.choice && !job.batch)).toBe(true);
  expect(retry.at(-1).info.error).toContain('核对');
});
