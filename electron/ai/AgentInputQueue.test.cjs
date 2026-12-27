const fs = require('fs');
const os = require('os');
const path = require('path');
const { AgentInputQueue } = require('./AgentInputQueue.cjs');
let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-inputs-')); });
afterEach(() => { fs.rmSync(dir, { force: true, recursive: true }); });
const input = (id) => ({ message: { id, content: id, attachments: [{ path: '/tmp/a.png', name: 'a.png', kind: 'image' }] }, apiMessage: { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }] } });
it('drops idle entries and evicts only recoverable ledgers without losing inputs or deduplication', () => {
  const q = new AgentInputQueue(dir);
  for (let i = 0; i < 100; i++) q.snapshot('empty-' + i);
  expect(q.topics.size).toBe(0);
  q.enqueue('done', input('saved'));
  q.consume('done', 'r');
  q.acknowledge('done', ['saved']);
  const memory = new AgentInputQueue();
  for (let i = 0; i < 50; i++) {
    q.enqueue(String(i), input('queued'));
    memory.enqueue(String(i), input('queued'));
  }
  expect(q.topics.size).toBeLessThanOrEqual(16);
  expect(q.topics.has('0')).toBe(false);
  expect(q.withdraw('0', 'queued').id).toBe('queued');
  expect(memory.withdraw('0', 'queued').id).toBe('queued');
  q.enqueue('done', input('saved'));
  expect(q.pending('done')).toEqual([]);
});

it('persists FIFO inputs and prepared attachments across restarts, without automatically consuming', () => {
  const q = new AgentInputQueue(dir);
  q.enqueue('terminal:t', input('a'));
  q.enqueue('terminal:t', input('b'));
  q.enqueue('terminal:t', input('a'));
  const restored = new AgentInputQueue(dir);
  expect(restored.pending('terminal:t').map((r) => r.message.id)).toEqual(['a', 'b']);
  expect(restored.pending('terminal:t')[0].message.agentInputContent).toEqual(input('a').apiMessage.content);
  expect(restored.pending('other')).toEqual([]);
  expect(fs.readdirSync(dir)).toHaveLength(1);
});
it('withdraw and consume have exactly one winner; consumed ids remain idempotent', () => {
  const q = new AgentInputQueue(dir);
  q.enqueue('t', input('a'));
  expect(q.withdraw('t', 'a').id).toBe('a');
  expect(q.consume('t', 'r')).toEqual([]);
  q.enqueue('t', input('b'));
  expect(q.consume('t', 'r')).toHaveLength(1);
  expect(q.withdraw('t', 'b')).toBeNull();
  q.enqueue('t', input('b'));
  expect(q.pending('t')).toEqual([]);
  q.acknowledge('t', ['b']);
  const restored = new AgentInputQueue(dir);
  restored.enqueue('t', input('b'));
  expect(restored.snapshot('t')).toEqual([]);
  expect(JSON.parse(fs.readFileSync(restored.file('t'), 'utf8'))).toEqual({
    topicId: 't', rows: [], acknowledgedIds: ['b'],
  });
  q.clear('t');
  expect(new AgentInputQueue(dir).snapshot('t')).toEqual([]);
});
it('does not acknowledge a write that failed', () => {
  const q = new AgentInputQueue(dir);
  q.enqueue('t', input('a'));
  const write = fs.writeFileSync;
  fs.writeFileSync = () => { throw new Error('disk full'); };
  try { expect(() => q.consume('t', 'r')).toThrow('disk full'); }
  finally { fs.writeFileSync = write; }
  expect(q.pending('t')).toHaveLength(1);
});

it('compacts legacy confirmed rows but preserves injected attachments and pending inputs', () => {
  const q = new AgentInputQueue(dir);
  const row = (id, status, saved) => ({ ...input(id), status, saved, requestId: 'r' });
  fs.writeFileSync(q.file('t'), JSON.stringify({ topicId: 't', rows: [
    row('confirmed', 'injected', true), row('unconfirmed', 'injected'), row('pending', 'pending'),
  ] }));
  expect(q.snapshot('t').map(({ message }) => message.id)).toEqual(['unconfirmed', 'pending']);
  expect(JSON.parse(fs.readFileSync(q.file('t'), 'utf8'))).toMatchObject({
    rows: [{ apiMessage: input('unconfirmed').apiMessage }, { status: 'pending' }],
    acknowledgedIds: ['confirmed'],
  });
  const restored = new AgentInputQueue(dir);
  restored.enqueue('t', input('confirmed'));
  restored.acknowledge('t', ['pending']);
  expect(restored.snapshot('t').map(({ message }) => message.id)).toEqual(['unconfirmed', 'pending']);
});

it('isolates SSH pending messages by original session even without a screen snapshot', () => {
  const q = new AgentInputQueue(dir);
  q.enqueue('topic',input('legacy'));
  q.enqueue('topic',input('before'),'ssh_1');
  q.enqueue('topic',input('after'),'ssh_2');
  const restored = new AgentInputQueue(dir);
  expect(restored.consume('topic','r',{},'ssh_2').map(row=>row.message.id)).toEqual(['after']);
  expect(restored.pending('topic','ssh_2')).toEqual([]);
  expect(restored.withdraw('topic','before').content).toBe('before');
  expect(restored.withdraw('topic','legacy').content).toBe('legacy');
});
