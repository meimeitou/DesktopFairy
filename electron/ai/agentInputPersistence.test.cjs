const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('./agentInputRuntime.cjs');
const { registerChatSessionHandlers } = require('../chatSessionService.cjs');

let root;
let inputs;
let handlers;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-input-persistence-'));
  inputs = path.join(root, 'inputs');
  runtime.configure(inputs);
  handlers = {};
  fs.writeFileSync(path.join(root, 'topics.json'), JSON.stringify({ topics: [{ id: 'chat' }] }));
  registerChatSessionHandlers({
    ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; } },
    sessionPath: () => path.join(root, 'legacy.json'),
    topicsIndexPath: () => path.join(root, 'topics.json'),
    sessionsDir: () => path.join(root, 'views'),
  });
});
afterEach(() => {
  runtime.configure(null);
  fs.rmSync(root, { recursive: true, force: true });
});

function queue(topicId, id) {
  runtime.queue.enqueue(topicId, {
    message: { id, content: 'display-' + id },
    apiMessage: { role: 'user', content: 'prepared-' + id },
  });
}

it.each([
  ['chat', 'chat.json'],
  ['terminal:tab', 'terminal/tab.json'],
])('recovers unconfirmed input for %s and compacts only after the view is durable', async (topicId, relativePath) => {
  queue(topicId, 'injected');
  runtime.queue.consume(topicId, 'request');
  queue(topicId, 'pending');
  const save = (messages) => handlers['chat:session:save']({}, { topicId, session: { messages } });
  const load = () => handlers['chat:session:load']({}, topicId);

  const view = path.join(root, 'views', relativePath);
  fs.mkdirSync(view + '.terminal-migration.tmp', { recursive: true });
  const message = runtime.queue.snapshot(topicId)[0].message;
  expect(await save([message])).toEqual({ ok: false });
  runtime.configure(inputs);
  expect((await load()).messages).toEqual([expect.objectContaining({ id: 'injected', agentInputContent: 'prepared-injected' })]);
  expect(runtime.queue.snapshot(topicId).map(({ status }) => status)).toEqual(['injected', 'pending']);
  fs.rmdirSync(view + '.terminal-migration.tmp');

  // Simulate a crash after the view was replaced, before the queue was compacted.
  const tempQueue = runtime.queue.file(topicId) + '.tmp';
  fs.mkdirSync(tempQueue);
  expect(await save([message])).toEqual({ ok: true });
  expect(JSON.parse(fs.readFileSync(view, 'utf8')).messages[0].id).toBe('injected');
  expect(runtime.queue.snapshot(topicId).map(({ status }) => status)).toEqual(['injected', 'pending']);
  fs.rmdirSync(tempQueue);
  runtime.configure(inputs);
  expect((await load()).messages.map(({ id }) => id)).toEqual(['injected']);
  expect(runtime.queue.snapshot(topicId).map(({ message: row }) => row.id)).toEqual(['pending']);
  expect(fs.readFileSync(runtime.queue.file(topicId), 'utf8')).not.toContain('prepared-injected');
  queue(topicId, 'injected');
  expect(runtime.queue.pending(topicId).map(({ message: row }) => row.id)).toEqual(['pending']);
});
