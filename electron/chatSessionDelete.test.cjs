const fs = require('fs');
const os = require('os');
const path = require('path');
const { registerChatSessionHandlers } = require('./chatSessionService.cjs');

function makeHarness() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chatdelete-test-'));
  const handlers = {};
  registerChatSessionHandlers({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    sessionPath: () => path.join(tmp, 'session.json'),
    topicsIndexPath: () => path.join(tmp, 'topics.json'),
    sessionsDir: () => path.join(tmp, 'sessions'),
    toolResultsDir: () => path.join(tmp, 'toolresults'),
    chatLogsDir: () => path.join(tmp, 'logs'),
    getAbortHandler: () => null,
  });
  return { tmp, handlers };
}

async function createTopic(h, overrides = {}) {
  const result = await h.handlers['chat:topics:create']({}, {
    name: '',
    agentId: 'personal-assistant',
    ...overrides,
  });
  expect(result.ok).toBe(true);
  return result.topic;
}

describe('chat topic deletion', () => {
  it('lets the last chat conversation stay deleted', async () => {
    const h = makeHarness();
    try {
      const topic = await createTopic(h, { name: '最后一条' });
      const deleted = await h.handlers['chat:topics:delete']({}, topic.id);
      expect(deleted).toMatchObject({ ok: true, activeId: null, autoCreated: null });

      const listed = await h.handlers['chat:topics:list']({});
      expect(listed.topics.filter((item) => !item.host && item.origin !== 'terminal')).toEqual([]);
      expect(listed.activeId).toBeNull();
    } finally {
      fs.rmSync(h.tmp, { recursive: true, force: true });
    }
  });

  it('does not recreate a chat topic when listing an empty store', async () => {
    const h = makeHarness();
    try {
      fs.writeFileSync(path.join(h.tmp, 'topics.json'), JSON.stringify({
        version: 1,
        activeId: null,
        topics: [],
      }));
      const listed = await h.handlers['chat:topics:list']({});
      expect(listed.topics).toEqual([]);
      expect(listed.activeId).toBeNull();
    } finally {
      fs.rmSync(h.tmp, { recursive: true, force: true });
    }
  });
});
