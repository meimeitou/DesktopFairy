const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { executeAgentTool } = require('../agentTools.cjs');
const { dispatchToolApproval } = require('../agentToolApproval.cjs');
const { createPiLocalTools } = require('./piLocalTools.cjs');
const snapshot = require('../settingsSnapshot.cjs');

let directory;
let sdk;
let previous;
let request;
let tools;
const endpoint = 'https://decision.example.test/v1/systemone';
const config = {
  defaultModels: { decision: { providerId: 'p', modelName: 'decision' } },
  providers: [{ id: 'p', enabled: true, apiKey: 'test-key', decisionModels: ['decision'], decisionEndpoint: endpoint }],
};
const decision = (noul) => Response.json({ answers: { ordinaryChange: { type: 'noul', noul } } });

beforeAll(async () => { sdk = await import('@earendil-works/pi-coding-agent'); });
beforeEach(async () => {
  previous = snapshot.getSnapshot();
  snapshot.setSnapshot(config);
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'df-smart-approval-'));
  vi.stubEnv('DF_AGENT_FS_BASE', directory);
  request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => decision(0.98));
  tools = createPiLocalTools(sdk);
});
afterEach(async () => {
  snapshot.setSnapshot(previous);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await fs.rm(directory, { recursive: true, force: true });
});

async function run(name, args, mode = 'smart', smartApproval) {
  const approvals = [];
  const result = await executeAgentTool({ id: 'tool', function: { name, arguments: JSON.stringify(args) } }, {
    context: 'local',
    requestId: 'smart-test',
    agentConfig: { chatMode: mode },
    smartApproval,
    nativeTool: tools.get(name),
    safeSend(_channel, event) {
      if (event.status !== 'awaiting_approval') return;
      approvals.push(event);
      queueMicrotask(() => dispatchToolApproval(event.approvalId, false));
    },
  });
  return { result, approvals };
}

it('reads directly and lets a strong decision approve a new local file and a small edit', async () => {
  const target = path.join(directory, 'notes.md');
  expect((await run('write', { path: 'notes.md', content: 'private first line\nsecond line\n' })).approvals).toEqual([]);
  expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({
    headers: expect.objectContaining({ Authorization: 'Bearer test-key' }),
    body: expect.stringContaining('"create_file"'),
  }));
  const payload = JSON.parse(request.mock.calls[0][1].body);
  expect(payload.state).toEqual({ operation: 'create_file', fileType: '.md', insertedBytes: 31, removedBytes: 0, edits: 0 });
  expect((await run('read', { path: 'notes.md' })).approvals).toEqual([]);
  expect(request).toHaveBeenCalledTimes(1);
  expect((await run('edit', { path: 'notes.md', edits: [{ oldText: 'second', newText: 'updated' }] })).approvals).toEqual([]);
  expect(await fs.readFile(target, 'utf8')).toBe('private first line\nupdated line\n');
});

it('asks for risky operations before contacting the decision model', async () => {
  await fs.writeFile(path.join(directory, 'existing.md'), 'keep this');
  await fs.symlink('existing.md', path.join(directory, 'alias.md'));
  for (const [name, args] of [
    ['write', { path: 'existing.md', content: 'overwrite' }],
    ['write', { path: '.config/file.md', content: 'change' }],
    ['write', { path: 'AGENTS.md', content: 'new instructions' }],
    ['edit', { path: 'alias.md', edits: [{ oldText: 'keep', newText: 'change' }] }],
    ['edit', { path: 'existing.md', edits: [{ oldText: 'keep', newText: 'change' }], oldText: ' this', newText: '' }],
    ['bash', { command: 'whoami' }],
  ]) {
    const { approvals, result } = await run(name, args);
    expect(approvals).toHaveLength(1);
    expect(result.denied).toBe(true);
  }
  expect(request).not.toHaveBeenCalled();
});

it('falls back to a prompt for uncertain, malformed, missing or unavailable decisions', async () => {
  const args = { path: 'notes.md', content: 'new text' };
  request.mockResolvedValueOnce(decision(0.6))
    .mockResolvedValueOnce(decision('1'))
    .mockRejectedValueOnce(new Error('endpoint unavailable'));
  for (let index = 0; index < 3; index++) expect((await run('write', args)).approvals).toHaveLength(1);
  snapshot.setSnapshot({});
  expect((await run('write', args)).approvals).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(3);
  expect((await run('write', args, 'normal')).approvals).toHaveLength(1);
  await expect(fs.stat(path.join(directory, 'notes.md'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('does not overwrite a file that appears while the decision is in flight', async () => {
  const target = path.join(directory, 'notes.md');
  request.mockImplementationOnce(async () => {
    await fs.writeFile(target, 'concurrent content');
    return decision(1);
  });
  expect((await run('write', { path: 'notes.md', content: 'new text' })).approvals).toHaveLength(1);
  expect(await fs.readFile(target, 'utf8')).toBe('concurrent content');
});


it('stops querying a failed decision model until the next task', async () => {
  const args = { path: 'notes.md', content: 'new text' };
  const task = { fallback: false };
  request.mockResolvedValueOnce(decision(0.6)).mockRejectedValueOnce(new Error('service unavailable'));

  expect((await run('write', args, 'smart', task)).approvals).toHaveLength(1);
  expect(task.fallback).toBe(false);
  const failure = await run('write', args, 'smart', task);
  expect(failure.approvals[0].message).toContain('本次任务已回退到审批模式');
  expect(task.fallback).toBe(true);
  expect((await run('write', args, 'smart', task)).approvals).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(2);

  expect((await run('write', args, 'smart', { fallback: false })).approvals).toEqual([]);
  expect(request).toHaveBeenCalledTimes(3);
});
