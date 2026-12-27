const { EventEmitter } = require('node:events');
const { installChatRendererRecovery } = require('./chatRendererRecovery.cjs');

it('recovers a crashed chat once per minute and respects shutdown', () => {
  const contents = new EventEmitter();
  contents.isDestroyed = vi.fn(() => false);
  contents.reload = vi.fn();
  let quitting = false;
  const release = vi.fn();
  installChatRendererRecovery(contents, () => quitting, release);
  const gone = reason => contents.emit('render-process-gone', {}, { reason });
  vi.useFakeTimers();
  try {
    gone('clean-exit');
    gone('killed');
    expect(contents.reload).not.toHaveBeenCalled();
    gone('crashed');
    gone('oom');
    expect(contents.reload).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(4);
    expect(release.mock.invocationCallOrder[2]).toBeLessThan(contents.reload.mock.invocationCallOrder[0]);
    vi.advanceTimersByTime(60_000);
    gone('oom');
    expect(contents.reload).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    contents.isDestroyed.mockReturnValueOnce(true);
    gone('crashed');
    quitting = true;
    gone('crashed');
    expect(contents.reload).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('only releases the old document on full navigation or destruction', () => {
  const contents = new EventEmitter();
  const release = vi.fn();
  installChatRendererRecovery(contents, () => false, release);
  contents.emit('did-navigate-in-page');
  contents.emit('hide');
  expect(release).not.toHaveBeenCalled();
  contents.emit('did-navigate');
  contents.emit('destroyed');
  expect(release).toHaveBeenCalledTimes(2);
});
