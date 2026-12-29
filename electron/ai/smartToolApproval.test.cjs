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
const decision = (noul) => Response.json({ answers: { ordinaryChange: { type: 'noul', noul }, lowRisk: { type: 'noul', noul } } });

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

async function run(name, args, mode = 'smart', smartApproval, overrides = {}) {
  const approvals = [];
  const result = await executeAgentTool({ id: 'tool', function: { name, arguments: JSON.stringify(args) } }, {
    context: 'local',
    requestId: 'smart-test',
    agentConfig: { chatMode: mode },
    smartApproval,
    nativeTool: tools.get(name),
    ...overrides,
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
    ['bash', { command: 'sudo ls' }],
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

it('reviews a complete bash script and runs it unchanged only on high confidence', async () => {
  const command = 'for n in 1 2; do printf "%s" "$n"; done';
  const nativeTool = { execute: vi.fn(async () => '12') };
  const attempt = () => run('bash', { command }, 'smart', {}, { nativeTool });
  expect((await attempt()).result.nativeResult).toBe('12');
  expect(nativeTool.execute.mock.calls[0][1].command).toBe(command);
  expect(JSON.parse(request.mock.lastCall[1].body).state).toEqual({ environment: 'local', command });
  for (const answer of [decision(0.89), decision('1'), new DOMException('timeout', 'TimeoutError')]) {
    if (answer instanceof Error) request.mockRejectedValueOnce(answer);
    else request.mockResolvedValueOnce(answer);
    expect((await attempt()).approvals).toHaveLength(1);
  }
  expect(nativeTool.execute).toHaveBeenCalledTimes(1);
  expect((await run('bash', { command }, 'normal')).approvals).toHaveLength(1);
  expect((await run('bash', { command }, 'smart', { fallback: true })).approvals).toHaveLength(1);
  snapshot.setSnapshot({});
  expect((await attempt()).approvals).toHaveLength(1);
});

it('reviews a bound SSH command and rechecks the captured host after the decision', async () => {
  const operation = { hostId: 'saved' };
  const hostRuntime = {
    defaultHostId: 'saved',
    fingerprintOf: () => 'fingerprint',
    captureOperation: () => operation,
    forceApproval: () => false,
    assertOperation: vi.fn(() => { throw new Error('目标主机已变化'); }),
  };
  const args = { command: 'printf 123 | wc -c' };
  const result = await run('ssh_exec', args, 'smart', {}, { hostRuntime });
  expect(JSON.parse(request.mock.lastCall[1].body).state).toEqual({ command: args.command, environment: 'remote_ssh' });
  expect(result.approvals).toHaveLength(0);
  expect(hostRuntime.assertOperation).toHaveBeenCalledWith(operation);
  expect(result.result.resultText).toContain('目标主机已变化');
  hostRuntime.assertOperation.mockImplementation(() => true);
  snapshot.setSnapshot({ ...config, sshHosts: [{ id: 'saved', name: 'fixture', host: 'localhost', user: 'tester', authMethod: 'password', password: 'fixture' }] });
  const execRemote = vi.spyOn(require('../sshService.cjs'), 'execOnSavedHost')
    .mockResolvedValue({ stdout: 'ok', stderr: '', exitCode: 0 });
  const allowed = await run('ssh_exec', args, 'smart', {}, { hostRuntime });
  expect(allowed.approvals).toHaveLength(0);
  expect(execRemote.mock.calls[0][1]).toBe(args.command);
  execRemote.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: 'no matches' });
  const failed = await run('ssh_exec', args, 'smart', {}, { hostRuntime });
  expect(failed.approvals).toHaveLength(0);
  expect(JSON.parse(failed.result.resultText).exitCode).toBe(1);
  expect(execRemote).toHaveBeenCalledTimes(2);
  request.mockResolvedValueOnce(decision(0.8));
  expect((await run('ssh_exec', args, 'smart', {}, { hostRuntime })).approvals).toHaveLength(1);
  hostRuntime.forceApproval = () => true;
  expect((await run('ssh_exec', args, 'smart', {}, { hostRuntime })).approvals).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(4);
});

it.each(['normal', 'smart'])('offers task approval for bound terminal SSH sudo in %s mode', async (mode) => {
  snapshot.setSnapshot({ ...config, sshHosts: [{ id: 'saved', name: 'fixture', host: 'localhost', user: 'tester' }] });
  const hostRuntime = {
    defaultHostId: 'saved',
    fingerprintOf: () => 'fingerprint',
    forceApproval: () => false,
  };
  const execute = vi.fn(async () => 'ok');
  const attempt = (taskAuto) => run('ssh_exec', { command: 'id', sudo: true }, mode, {}, {
    context: 'host', hostRuntime, nativeTool: { execute }, getBypassApproval: () => taskAuto,
  });
  expect((await attempt(false)).approvals).toMatchObject([{ force: false }]);
  expect((await attempt(true)).approvals).toHaveLength(0);
  expect(execute).toHaveBeenCalledTimes(1);
  if (mode === 'smart') {
    hostRuntime.forceApproval = () => true;
    expect((await attempt(true)).approvals).toHaveLength(0);
  }
});

it('assesses a complete SSH pipeline and executes it once on the bound host', async () => {
  snapshot.setSnapshot({ ...config, sshHosts: [{ id: 'saved', name: 'fixture', host: 'localhost', user: 'tester', authMethod: 'password', password: 'fixture' }] });
  const hostRuntime = {
    defaultHostId: 'saved', fingerprintOf: () => 'fingerprint',
    captureOperation: () => ({ hostId: 'saved' }), assertOperation: vi.fn(), forceApproval: () => false,
  };
  const execRemote = vi.spyOn(require('../sshService.cjs'), 'execOnSavedHost')
    .mockResolvedValue({ exitCode: 0, stdout: 'fixture', stderr: '' });
  const command = 'hostname && uname -a && cat /etc/os-release | head -5 && uptime';
  const result = await run('ssh_exec', { command }, 'smart', {}, { hostRuntime });
  expect(result.approvals).toHaveLength(0);
  expect(JSON.parse(request.mock.lastCall[1].body).state.command).toBe(command);
  expect(execRemote.mock.calls[0][1]).toBe(command);
  expect(result.result.resultText).toContain('fixture');
  request.mockResolvedValueOnce(decision(0.5));
  expect((await run('ssh_exec', { command }, 'smart', {}, { hostRuntime })).approvals).toHaveLength(1);
  expect(execRemote).toHaveBeenCalledTimes(1);
});

it('reviews diagnostics in the live terminal and asks when there is pending user input', async () => {
  const session = {};
  vi.spyOn(require('../sshService.cjs'), 'getOwnedSession').mockReturnValue(session);
  const execute = vi.spyOn(require('../terminalAgentService.cjs'), 'runCommandInRenderer')
    .mockResolvedValue({ exitCode: 0, output: 'fixture' });
  const attempt = (command) => run('Terminal', { command }, 'smart', {}, {
    context: 'terminal-remote', terminalSessionId: 'ssh_fixture',
  });
  const command = 'cat /etc/os-release | head -5';
  expect((await attempt(command)).approvals).toHaveLength(0);
  expect(execute.mock.calls[0][1]).toMatchObject({ command, requireIdle: true });
  const risky = 'pwd && echo bad > file';
  request.mockResolvedValueOnce(decision(0.01));
  expect((await attempt(risky)).approvals).toHaveLength(1);
  expect(JSON.parse(request.mock.lastCall[1].body).state).toEqual({ environment: 'interactive_terminal', command: risky });
  session.pendingUserInput = true;
  expect((await attempt('pwd')).approvals).toHaveLength(1);
  expect(execute).toHaveBeenCalledTimes(1);
});

it('returns the actual local working directory for approved pwd', async () => {
  const { approvals, result } = await run('bash', { command: 'pwd' });
  expect(approvals).toHaveLength(0);
  expect(result.nativeResult.content[0].text.trim()).toBe(await fs.realpath(directory));
});

it('lets the decision model auto-approve low-risk browser navigation in smart mode', async () => {
  const { commandMentionsSudo } = require('../agentTools.cjs');
  expect(commandMentionsSudo('sudo ls')).toBe(true);
  expect(commandMentionsSudo('ls')).toBe(false);
  expect(commandMentionsSudo('su\\do ls')).toBe(true);
  expect(commandMentionsSudo('sud""o -s')).toBe(true);
  expect(commandMentionsSudo("'sudo' -s")).toBe(true);
  expect(commandMentionsSudo('echo sudo docs')).toBe(true);
  // Assignments and quote concatenation still contain the literal word after
  // unquoting — a conservative false positive is safe.
  expect(commandMentionsSudo('s=sudo; $s -s')).toBe(true);

  // Browser tools are safe-listed in normal mode; smart mode must not be stricter
  // than normal when the decision model approves.
  const result = await run('browser_navigate', { url: 'https://example.com' }, 'smart');
  expect(result.approvals).toHaveLength(0);
  request.mockResolvedValueOnce(decision(0.1));
  const rejected = await run('browser_navigate', { url: 'https://example.com' }, 'smart');
  expect(rejected.approvals).toHaveLength(1);
});

it('carries the policy reason through denied results to the model', async () => {
  const result = await run('bash', { command: 'pwd' }, 'plan');
  expect(result.result.denied).toBe(true);
  expect(JSON.parse(result.result.resultText).error).toBe('只读模式禁止执行该操作');
});
