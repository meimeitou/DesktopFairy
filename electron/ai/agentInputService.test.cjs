const { manager } = require('./streamManager/AiStreamManager.cjs');
const runtime = require('./agentInputRuntime.cjs');
const { registerAiStreamHandlers } = require('../aiStreamService.cjs');
let handlers;
const received = [];
const window = () => ({ isDestroyed: () => false, mainFrame: { isDestroyed: () => false, send: (channel, payload) => received.push({ channel, payload }) } });
const payload = { topicId: 'input-test', requestId: 'r', input: { message: { id: 'm', content: 'followup' }, apiMessage: { role: 'user', content: 'followup' } } };
beforeEach(() => {
  runtime.configure(null);
  received.length = 0;
  handlers = {};
  registerAiStreamHandlers({ handle: (channel, fn) => { handlers[channel] = fn; } }, { getWindows: () => [] });
  manager.activeStreams.set('input-test', { requestId: 'r', status: 'streaming', chatMode: 'normal', controller: new AbortController(), listeners: new Set(), buffer: [], legacyBuffer: [], legacyBase: 0, legacyCursors: new WeakMap() });
});
afterEach(() => { manager.activeStreams.delete('input-test'); manager.pendingListeners.delete('input-test'); });
it('accepts matching active inputs idempotently and broadcasts to attached windows', async () => {
  const sender = window();
  const other = window();
  manager.activeStreams.get('input-test').listeners.add(sender).add(other);
  expect(handlers['ai:stream_enqueue']({ sender }, payload).mode).toBe('queued');
  expect(handlers['ai:stream_enqueue']({ sender }, payload).mode).toBe('queued');
  expect(runtime.queue.pending('input-test')).toHaveLength(1);
  expect(received).toHaveLength(4);
  await expect(handlers['ai:stream_attach']({ sender }, { topicId: 'input-test' })).resolves.toMatchObject({ inputs: [{ status: 'pending' }] });
});
it.each(['sealed', 'stopped', 'stale-request'])('rejects %s inputs explicitly without losing or accepting a draft', (condition) => {
  const entry = manager.activeStreams.get('input-test');
  if (condition === 'sealed') entry.acceptingInput = false;
  if (condition === 'stopped') entry.controller.abort();
  if (condition === 'stale-request') entry.requestId = 'different';
  expect(handlers['ai:stream_enqueue']({ sender: window() }, payload)).toEqual({ mode: 'inactive' });
  expect(runtime.queue.pending('input-test')).toEqual([]);
});
it('withdraws from an idle topic and synchronizes windows waiting to attach', () => {
  runtime.queue.enqueue('input-test', payload.input);
  manager.activeStreams.delete('input-test');
  manager.pendingListeners.set('input-test', new Set([window()]));
  const result = handlers['ai:stream_withdraw']({ sender: window() }, { topicId: 'input-test', messageId: 'm' });
  expect(result.message.id).toBe('m');
  expect(received).toHaveLength(2);
  expect(received.every((e) => !e.payload.items.length)).toBe(true);
});

it('keeps queue subscribers after the completed stream replay buffer expires', () => {
  vi.useFakeTimers();
  try {
    const listener = window();
    const entry = manager.activeStreams.get('input-test');
    entry.status = 'done';
    entry.listeners.add(listener);
    runtime.queue.enqueue('input-test', payload.input);
    manager.scheduleGrace('input-test');
    vi.advanceTimersByTime(29_000);
    expect(manager.attach('input-test', listener).status).toBe('done');
    vi.advanceTimersByTime(1_000);
    expect(manager.activeStreams.has('input-test')).toBe(false);
    expect(manager.pendingListeners.get('input-test').has(listener)).toBe(true);
    handlers['ai:stream_withdraw']({ sender: window() }, { topicId: 'input-test', messageId: 'm' });
    expect(received).toHaveLength(2);
  } finally { vi.useRealTimers(); }
});

it('releases empty subscriptions and only detaches the departing document', () => {
  const a = window(), b = window();
  for (let i = 0; i < 500; i++) {
    const topic = 'idle-' + i;
    manager.attach(topic, a);
    manager.detach(topic, a);
    expect(manager.pendingListeners.has(topic)).toBe(false);
  }
  manager.attach('input-test', a);
  manager.attach('input-test', b);
  manager.attach('other-topic', a);
  manager.attach('other-topic', b);
  manager.detachWindow(a);
  expect(manager.activeStreams.get('input-test').listeners).toEqual(new Set([b]));
  expect(manager.pendingListeners.get('other-topic')).toEqual(new Set([b]));
  manager.detachWindow(b);
  expect(manager.pendingListeners.has('other-topic')).toBe(false);
  expect(manager.isTopicStreaming('input-test')).toBe(true);
});

it('updates a sender that has read the queue but has not attached to the live stream yet', () => {
  runtime.queue.enqueue('input-test', payload.input);
  manager.activeStreams.get('input-test').listeners.add(window());
  handlers['ai:stream_withdraw']({ sender: window() }, { topicId: 'input-test', messageId: 'm' });
  expect(received).toHaveLength(2);
});

it.each([
  ['normal', 'origin'], ['normal', 'forced'], ['smart', 'origin'], ['smart', 'forced'],
])('enables auto for the live %s request from a %s card', async (chatMode, card) => {
  const { waitForToolApproval, dispatchToolApproval } = require('../agentToolApproval.cjs');
  const sender = window();
  const entry = manager.activeStreams.get('input-test');
  entry.listeners.add(sender);
  const allowForTask = (approvalId, requestId = 'r') =>
    handlers['ai:tool:allow_for_task']({ sender }, { topicId: 'input-test', requestId, approvalId });
  const origin = waitForToolApproval({ approvalId: 'r::origin', signal: entry.controller.signal });
  const parallel = waitForToolApproval({ approvalId: 'r::parallel', signal: entry.controller.signal });
  const forced = waitForToolApproval({ approvalId: 'r::forced', signal: entry.controller.signal, force: true });
  const foreign = waitForToolApproval({ approvalId: 'other::tool', signal: entry.controller.signal });
  expect(allowForTask('r::origin', 'stale')).toBe(false);
  expect(allowForTask('r::expired')).toBe(false);
  expect(allowForTask('other::tool')).toBe(false);
  entry.chatMode = 'plan';
  expect(allowForTask('r::origin')).toBe(false);
  entry.chatMode = chatMode;
  expect(allowForTask('r::' + card)).toBe(true);
  expect(allowForTask('r::' + card)).toBe(false);
  expect(entry).toMatchObject({ chatMode, taskAuto: true });
  expect(received).toContainEqual({ channel: 'agent:stream:task_auto', payload: { requestId: 'r' } });
  await expect(origin).resolves.toBe('approved');
  await expect(parallel).resolves.toBe('approved');
  expect(dispatchToolApproval('other::tool', false)).toBe(true);
  await expect(forced).resolves.toBe('approved');
  await expect(foreign).resolves.toBe('denied');
  await expect(handlers['ai:stream_attach']({ sender: window() }, { topicId: 'input-test' })).resolves.toMatchObject({ taskAuto: true });
  entry.status = 'done';
  expect(allowForTask('r::origin')).toBe(false);
  expect(await handlers['ai:stream_attach']({ sender: window() }, { topicId: 'input-test' })).not.toHaveProperty('taskAuto');
});

it.each([true, false])('requires an explicit live decision from an attached window (%s)', async approved => {
  const approval = require('../agentToolApproval.cjs');
  approval.registerToolApprovalHandlers({ handle: (key, handler) => { handlers[key] = handler; } }, manager);
  const sender = window();
  const entry = manager.activeStreams.get('input-test');
  entry.listeners.add(sender);
  const card = { topicId: 'input-test', requestId: 'r', approvalId: 'r::one' };
  const pending = approval.waitForToolApproval(card);
  const decide = handlers['agent:tool:approve'];
  for (const patch of [{}, { approved: null }, { approved: 'true' }, { approved, topicId: 'other' },
    { approved, requestId: 'old' }, { approved, approvalId: 'other::one' }]) {
    expect(await decide({ sender }, { ...card, ...patch })).toBe(false);
  }
  expect(await decide({ sender: window() }, { ...card, approved })).toBe(false);
  expect(await decide({ sender }, { ...card, approved })).toBe(true);
  await expect(pending).resolves.toBe(approved ? 'approved' : 'denied');
  expect(await decide({ sender }, { ...card, approved })).toBe(false);
});

it('accepts an answer from a reattached window but not the detached one', async () => {
  const approval = require('../agentToolApproval.cjs');
  approval.registerToolApprovalHandlers({ handle: (key, handler) => { handlers[key] = handler; } }, manager);
  const first = window(), second = window();
  const card = { topicId: 'input-test', requestId: 'r', answerId: 'r::ask', answers: { env: 'local' } };
  const pending = approval.waitForUserAnswer(card);
  manager.attach(card.topicId, first);
  manager.detach(card.topicId, first);
  manager.attach(card.topicId, second);
  const answer = handlers['agent:tool:answer'];
  expect(await answer({ sender: first }, card)).toBe(false);
  expect(await answer({ sender: second }, card)).toBe(true);
  await expect(pending).resolves.toMatchObject({ kind: 'answered', answers: card.answers });
});

it('does not let a late stop cancel a newer request with a pending approval', async () => {
  const entry = manager.activeStreams.get('input-test');
  const stop = handlers['ai:stream_abort'];
  expect(await stop({}, { topicId: 'input-test', requestId: 'previous' })).toBe(false);
  expect(entry.controller.signal.aborted).toBe(false);
  expect(await stop({}, { topicId: 'input-test', requestId: 'r' })).toBe(true);
  expect(entry.controller.signal.aborted).toBe(true);
});
