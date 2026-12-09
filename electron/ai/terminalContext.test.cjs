const { withTerminalContext, acceptTerminalSnapshot, createTerminalContextTool } = require('./terminalContext.cjs');

it('only attaches a bounded terminal snapshot from the bound session', () => {
  const message = { role: 'user', content: '为什么失败？' };
  const snapshot = { sessionId: 'pty_old', source: 'recent', text: '\x1b[31m报错\x1b[0m', truncated: true };
  expect(withTerminalContext(message, snapshot, 'pty_new')).toBe(message);
  expect(withTerminalContext(message, { ...snapshot, text: '界'.repeat(3000) }, 'pty_old')).toBe(message);
  expect(withTerminalContext(message, snapshot, 'pty_old').content).toEqual([
    { type: 'text', text: '为什么失败？' },
    { type: 'text', text: expect.stringMatching(/前部已截断.*\n"报错"/) },
  ]);
});

it('reads from the fixed window and session, then returns just newly appended output', async () => {
  const send = vi.fn();
  const sender = { isDestroyed: () => false, mainFrame: { isDestroyed: () => false, send } };
  const assertValid = vi.fn();
  const tool = createTerminalContextTool({
    sender, topicId: 'terminal:one', sessionId: 'ssh_a', assertValid,
    initialContext: { source: 'recent', text: 'first' },
  });
  const read = tool.execute('call', { mode: 'since' });
  expect(send).toHaveBeenCalledWith('terminal:context:request',
    expect.objectContaining({ tabId: 'one', sessionId: 'ssh_a', mode: 'recent' }));
  const { id } = send.mock.calls[0][1];
  const reply = {
    id, sessionId: 'ssh_a', available: true,
    snapshot: { sessionId: 'ssh_a', source: 'recent', text: 'first\nsecond' },
  };
  acceptTerminalSnapshot({}, { ...reply, available: false });
  acceptTerminalSnapshot(sender, { ...reply, sessionId: 'ssh_b', available: false });
  acceptTerminalSnapshot(sender, reply);
  await expect(read).resolves.toMatchObject({ details: { output: { text: 'second', reset: false } } });
  expect(assertValid).toHaveBeenCalledTimes(2);

  const readAfterClose = tool.execute('call2', { mode: 'screen' });
  acceptTerminalSnapshot(sender, { ...send.mock.calls[1][1], available: false });
  await expect(readAfterClose).rejects.toThrow('终端已断开');
});
