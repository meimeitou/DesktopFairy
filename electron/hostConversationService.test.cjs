// vitest globals (globals: true) provide describe/it/expect in CJS tests
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  registerChatSessionHandlers,
  hostFingerprint,
} = require('./chatSessionService.cjs');
const {
  createHostConversationService,
} = require('./hostConversationService.cjs');

function makeHarness(sharedSnapshot) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hostconv-test-'));
  const handlers = {};
  const ipc = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const calls = { abort: [] };
  let settings = {
    sshHosts: [
      { id: 'h1', name: 'alpha', user: 'root', host: '1.2.3.4', port: 22 },
      { id: 'h2', name: 'beta', user: 'ubuntu', host: '5.6.7.8', port: 2222 },
    ],
    sshCredentials: [],
  };
  const snapshot = {
    getSnapshot: () => settings,
    setSnapshot: (s) => {
      settings = s;
      return sharedSnapshot?.setSnapshot(s) ?? 1;
    },
  };
  const topicStore = registerChatSessionHandlers({
    ipcMain: ipc,
    sessionPath: () => path.join(tmp, 'session.json'),
    topicsIndexPath: () => path.join(tmp, 'topics.json'),
    sessionsDir: () => path.join(tmp, 'sessions'),
    toolResultsDir: () => path.join(tmp, 'toolresults'),
    chatLogsDir: () => path.join(tmp, 'logs'),
    getAbortHandler: (topicId) => () => calls.abort.push(topicId),
    getSshHosts: () => settings.sshHosts,
  });
  const keychain = new Map();
  const { writeSettings } = require('./settingsStorage.cjs').createSettingsStorage({
    write(value) {
      const ref = String(keychain.size + 1);
      keychain.set(ref, value);
      return ref;
    },
    read: (ref) => keychain.get(ref),
    remove: (ref) => keychain.delete(ref),
  });
  const svc = createHostConversationService({
    topicStore,
    saveSettings: writeSettings,
    settingsSnapshot: snapshot,
    manager: { abort: (tid) => calls.abort.push(tid) },
    abortRequestApprovals: () => {},
    getWindows: () => [],
    settingsPath: () => path.join(tmp, 'da_settings.json'),
  });
  // `settings` is reassigned by setSnapshot — expose it as a live getter.
  return {
    tmp,
    handlers,
    calls,
    get settings() {
      return settings;
    },
    snapshot,
    topicStore,
    svc,
  };
}

async function createHostTopic(h, hostId) {
  const r = await h.handlers['chat:topics:create']({}, {
    agentId: 'personal-assistant',
    hostId,
  });
  expect(r.ok).toBe(true);
  return r.topic;
}

describe('hostFingerprint', () => {
  it('is stable and covers user/host/port/jump', () => {
    expect(hostFingerprint({ user: 'u', host: 'h', port: 22 })).toBe('u@h:22');
    expect(hostFingerprint({ user: 'u', host: 'h' })).toBe('u@h:22');
    expect(
      hostFingerprint({ user: 'u', host: 'h', port: 2222, proxyJump: 'j' }),
    ).toBe('u@h:2222?jump=j');
  });
});

describe('hostConversationService', () => {
  it('validates a captured SSH operation in a host conversation', async () => {
    const h = makeHarness();
    try {
      const topic = await createHostTopic(h, 'h1');
      const rt = h.svc.resolveHostRuntime(topic.id);
      const operation = rt.captureOperation('h1');
      expect(rt.assertOperation(operation)).toBe(true);

      h.settings.sshHosts[0].password = 'changed';
      expect(() => rt.assertOperation(operation)).toThrow(/凭据已变化/);

      h.topicStore.deleteTopicsByHost('h1');
      expect(() => rt.assertOperation(operation)).toThrow(/主机绑定已变化/);
    } finally {
      fs.rmSync(h.tmp, { recursive: true, force: true });
    }
  });

  it('resolveHostRuntime throws for non-host topics and missing hosts', async () => {
    const h = makeHarness();
    const r = await h.handlers['chat:topics:create']({}, {
      agentId: 'personal-assistant',
    });
    expect(() => h.svc.resolveHostRuntime(r.topic.id)).toThrow(/未绑定主机运行环境/);
    expect(() => h.svc.resolveHostRuntime('nonexistent')).toThrow(/不存在/);
  });

  it('default host is granted at creation; cross-host grant via ensureGrant', async () => {
    const h = makeHarness();
    const topic = await createHostTopic(h, 'h1');
    const rt = h.svc.resolveHostRuntime(topic.id);
    expect(rt.grants['h1']).toBe(rt.fingerprint);
    // cross-host ungranted → force
    expect(rt.forceApproval('ssh_read', { hostId: 'h2' }, rt)).toBe(true);
    h.svc.ensureGrant(topic.id, 'h2');
    const rt2 = h.svc.resolveHostRuntime(topic.id);
    expect(rt2.forceApproval('ssh_read', { hostId: 'h2' }, rt2)).toBe(false);
    expect(rt2.grants['h2']).toBe(rt2.fingerprintOf('h2'));
  });

  it('forceApproval: ssh_hosts write always forces; list does not', () => {
    const h = makeHarness();
    const rt = { defaultHostId: 'h1', grants: {}, fingerprintOf: () => 'fp' };
    expect(h.svc.forceApproval('ssh_hosts', { action: 'delete' }, rt)).toBe(true);
    expect(h.svc.forceApproval('ssh_hosts', { action: 'list' }, rt)).toBe(false);
    expect(h.svc.forceApproval('ssh_hosts', {}, rt)).toBe(true);
  });

  it('update with identity change clears grants and cwd for affected topics', async () => {
    const h = makeHarness();
    const topic = await createHostTopic(h, 'h1');
    h.svc.setCwd(topic.id, 'h1', '/var/log');
    expect(h.svc.getCwd(topic.id, 'h1')).toBe('/var/log');

    const result = await h.svc.applyHostSettingsMutation({
      action: 'update',
      host: 'alpha',
      fields: { port: 2222 },
    });
    expect(result.ok).toBe(true);
    expect(h.settings.sshHosts[0].port).toBe(2222);

    const t = h.topicStore.getTopic(topic.id);
    expect(Object.keys(t.host.grants)).toHaveLength(0);
    expect(Object.keys(t.host.cwdByHost)).toHaveLength(0);
    expect(h.svc.getCwd(topic.id, 'h1')).toBe(null);
  });

  it('deleteTopicsByHost aborts streams before deleting topic files', async () => {
    const h = makeHarness();
    const topic = await createHostTopic(h, 'h1');
    // session file exists → deletion must follow abort
    const sessionFile = path.join(h.tmp, 'sessions', `${topic.id}.json`);
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, '{"version":2}');

    const order = [];
    const origAbort = h.calls.abort.push.bind(h.calls.abort);
    h.calls.abort.push = (tid) => { order.push('abort'); origAbort(tid); };

    const removed = h.topicStore.deleteTopicsByHost('h1');
    expect(removed).toBe(1);
    expect(order[0]).toBe('abort');
    expect(fs.existsSync(sessionFile)).toBe(false);
    expect(h.topicStore.getTopic(topic.id)).toBe(null);
  });

  it('preserves the host and its on-disk conversation when settings sync fails, then deletes on retry', async () => {
    const sharedSnapshot = require('./settingsSnapshot.cjs');
    const { persistSettingsSync } = require('./settingsSync.cjs');
    const previous = sharedSnapshot.getSnapshot();
    const h = makeHarness(sharedSnapshot);
    try {
      sharedSnapshot.setSnapshot(h.settings);
      const topic = await createHostTopic(h, 'h1');
      const sessionFile = path.join(h.tmp, 'sessions', `${topic.id}.json`);
      fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
      fs.writeFileSync(sessionFile, '{"version":2}');
      const settingsFile = path.join(h.tmp, 'da_settings.json');
      fs.writeFileSync(settingsFile, JSON.stringify(h.settings));
      const next = { ...h.settings, sshHosts: h.settings.sshHosts.filter(({ id }) => id !== 'h1') };

      const temporaryFile = settingsFile + '.terminal-migration.tmp';
      fs.mkdirSync(temporaryFile);
      expect(persistSettingsSync(settingsFile, next, h.svc.deleteTopicsByHost)).toMatchObject({ persisted: false });
      expect(sharedSnapshot.getSnapshot()).toBe(h.settings);
      expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8'))).toEqual(h.settings);
      expect(h.topicStore.getTopic(topic.id)).toBeTruthy();
      expect(fs.readFileSync(sessionFile, 'utf8')).toBe('{"version":2}');
      expect(h.calls.abort).toEqual([]);

      fs.rmdirSync(temporaryFile);
      expect(persistSettingsSync(settingsFile, next, h.svc.deleteTopicsByHost)).toMatchObject({ persisted: true });
      expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8'))).toEqual(next);
      expect(sharedSnapshot.getSnapshot()).toBe(next);
      expect(h.topicStore.getTopic(topic.id)).toBeNull();
      expect(fs.existsSync(sessionFile)).toBe(false);
      expect(h.calls.abort).toEqual([topic.id]);
    } finally {
      sharedSnapshot.setSnapshot(previous);
      fs.rmSync(h.tmp, { recursive: true, force: true });
    }
  });

  it('delete via applyHostSettingsMutation removes topics and settings entry', async () => {
    const h = makeHarness();
    const topic = await createHostTopic(h, 'h1');
    const result = await h.svc.applyHostSettingsMutation({
      action: 'delete',
      host: 'alpha',
    });
    expect(result.ok).toBe(true);
    expect(h.topicStore.getTopic(topic.id)).toBe(null);
    expect(h.settings.sshHosts.some((x) => x.id === 'h1')).toBe(false);
    expect(h.calls.abort).toContain(topic.id);
  });

  it('getCwd treats identity mismatch as stale (null)', async () => {
    const h = makeHarness();
    const topic = await createHostTopic(h, 'h1');
    h.svc.setCwd(topic.id, 'h1', '/data');
    // change host identity behind the service's back
    h.settings.sshHosts[0].port = 2200;
    expect(h.svc.getCwd(topic.id, 'h1')).toBe(null);
  });

  it('update rejects a duplicate name and an empty field set', async () => {
    const h = makeHarness();
    const dup = await h.svc.applyHostSettingsMutation({
      action: 'update',
      host: 'alpha',
      fields: { name: 'beta' },
    });
    expect(dup.ok).toBe(false);
    expect(h.settings.sshHosts.find((x) => x.id === 'h1').name).toBe('alpha');

    const empty = await h.svc.applyHostSettingsMutation({
      action: 'update',
      host: 'alpha',
      fields: {},
    });
    expect(empty.ok).toBe(false);
  });

  it('does not mutate the live snapshot when the settings write fails', async () => {
    const h = makeHarness();
    const before = JSON.stringify(h.settings);
    // Block creation of the settings directory with a regular file.
    fs.writeFileSync(path.join(h.tmp, 'blocked-dir'), '');
    const svc = createHostConversationService({
      topicStore: h.topicStore,
      settingsSnapshot: h.snapshot,
      manager: { abort: () => {} },
      abortRequestApprovals: () => {},
      getWindows: () => [],
      settingsPath: () => path.join(h.tmp, 'blocked-dir', 'da_settings.json'),
    });
    const result = await svc.applyHostSettingsMutation({
      action: 'add',
      fields: { name: 'gamma', host: '9.9.9.9', user: 'root' },
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(h.settings)).toBe(before);
  });

  it('searchSavedHosts ranks exact names ahead of partial address matches', () => {
    const h = makeHarness();
    h.settings.sshHosts.push({ id: 'h3', name: 'alpha-backup', user: 'r', host: '10.1.1.8' });
    h.snapshot.setSnapshot(h.settings);
    expect(h.svc.searchSavedHosts('alpha').map((x) => x.id)).toEqual(['h1', 'h3']);
    expect(h.svc.searchSavedHosts('5.6.7.8').map((x) => x.id)).toEqual(['h2']);
    expect(h.svc.searchSavedHosts('no-such')).toEqual([]);
  });

  it('resolveHostIdByName returns the id only for a unique exact name', async () => {
    const h = makeHarness();
    expect(h.svc.resolveHostIdByName('alpha')).toBe('h1');
    expect(h.svc.resolveHostIdByName('nope')).toBe(null);
    h.settings.sshHosts.push({ id: 'h3', name: 'alpha', user: 'r', host: 'x' });
    h.snapshot.setSnapshot(h.settings);
    expect(h.svc.resolveHostIdByName('alpha')).toBe(null);
  });
});

describe('terminal host runtime', () => {
  it('shares grants/cwd across turns of one session, isolates sessions, and rejects changed identities', () => {
    const h = makeHarness();
    const session = { savedHostId: 'h1', savedHostFingerprint: hostFingerprint(h.settings.sshHosts[0]) };
    let alive = true;
    const check = () => { if (!alive) throw new Error('closed'); };
    const rt = h.svc.resolveTerminalRuntime(session, 'ssh_1', check);
    expect(rt.defaultHostId).toBe('h1');
    expect(rt.forceApproval('ssh_read', { hostId: 'h2' }, rt)).toBe(true);
    rt.ensureGrant(rt.topicId, 'h2');
    rt.setCwd(rt.topicId, 'h1', '/srv');
    const nextTurn = h.svc.resolveTerminalRuntime(session, 'ssh_1', check);
    expect(nextTurn.isGranted('h2')).toBe(true);
    expect(nextTurn.getCwd(nextTurn.topicId, 'h1')).toBe('/srv');
    const other = h.svc.resolveTerminalRuntime({ savedHostId: 'h1', savedHostFingerprint: session.savedHostFingerprint }, 'ssh_2', check);
    expect(other.isGranted('h2')).toBe(false);
    expect(other.getCwd(other.topicId, 'h1')).toBeNull();
    h.snapshot.setSnapshot({ ...h.settings, sshHosts: h.settings.sshHosts.map((host) => host.id === 'h2' ? { ...host, user: 'changed' } : host) });
    expect(nextTurn.isGranted('h2')).toBe(false);
    h.snapshot.setSnapshot({ ...h.settings, sshHosts: h.settings.sshHosts.filter((host) => host.id !== 'h1') });
    expect(() => nextTurn.assertValid()).toThrow(/删除|变化/);
    alive = false;
    expect(() => rt.assertValid()).toThrow('closed');
  });

  it('keeps unbound terminals ungranted and requires explicit saved-host targets', () => {
    const h = makeHarness();
    const rt = h.svc.resolveTerminalRuntime({}, 'pty_1', () => {});
    expect(rt.defaultHostId).toBeNull();
    expect(rt.isGranted('h1')).toBe(false);
    expect(rt.forceApproval('ssh_exec', { hostId: 'h1' }, rt)).toBe(true);
  });

  it('normal mode asks for cross-host confirmation and denial grants nothing', async () => {
    const h = makeHarness();
    const rt = h.svc.resolveTerminalRuntime({ savedHostId: 'h1', savedHostFingerprint: hostFingerprint(h.settings.sshHosts[0]) }, 'ssh_1', () => {});
    const { executeAgentTool } = require('./agentTools.cjs');
    const { dispatchUserAnswer, clearAllToolApprovals } = require('./agentToolApproval.cjs');
    const events = [];
    const result = await executeAgentTool({ id: 'forced', function: { name: 'ssh_read', arguments: JSON.stringify({ path: '/etc/hostname', hostId: 'h2' }) } }, {
      requestId: 'cross-host-force-test', context: 'terminal-ssh', hostRuntime: rt,
      agentConfig: { chatMode: 'normal' }, bypassApproval: true, allowedToolNames: new Set(['ssh_read']),
      safeSend: (_ch, event) => {
        events.push(event);
        if (event.status === 'awaiting_input') queueMicrotask(() => {
          dispatchUserAnswer(event.approvalId, { unused: '不执行' });
        });
      },
    });
    expect(JSON.parse(result.resultText).error).toMatch(/没有确认/);
    expect(events.some((event) => event.status === 'awaiting_input' && event.toolName === 'AskUserQuestion')).toBe(true);
    expect(events.some((event) => event.status === 'awaiting_approval')).toBe(false);
    expect(rt.isGranted('h2')).toBe(false);
    clearAllToolApprovals();
  });
});

describe('approval target identity', () => {
  it('does not grant a different host identity if the target changed while its approval card was open', async () => {
    const h = makeHarness();
    const rt = h.svc.resolveTerminalRuntime({ savedHostId: 'h1', savedHostFingerprint: hostFingerprint(h.settings.sshHosts[0]) }, 'ssh_1', () => {});
    const { executeAgentTool } = require('./agentTools.cjs');
    const { dispatchUserAnswer, clearAllToolApprovals } = require('./agentToolApproval.cjs');
    const result = await executeAgentTool({ id: 'changed-target', function: { name: 'ssh_read', arguments: JSON.stringify({ path: '/srv/config', host: 'beta' }) } }, {
      requestId: 'changed-target-request', context: 'terminal-ssh', hostRuntime: rt,
      agentConfig: { chatMode: 'normal' }, allowedToolNames: new Set(['ssh_read']),
      safeSend: (_ch, event) => {
        if (event.status !== 'awaiting_input') return;
        queueMicrotask(() => {
          h.snapshot.setSnapshot({ ...h.settings, sshHosts: h.settings.sshHosts.map((host) => host.id === 'h2' ? { ...host, host: '9.9.9.9' } : host) });
          const questions = JSON.parse(event.toolArgs).questions;
          dispatchUserAnswer(event.approvalId, { [questions[0].question]: questions[0].options[0].label });
        });
      },
    });
    expect(JSON.parse(result.resultText).error).toContain('身份已变化');
    expect(rt.isGranted('h2')).toBe(false);
    clearAllToolApprovals();
  });
});

describe('saved host discovery before operating', () => {
  async function requestTarget(h, args, answer) {
    const snapshot = require('./settingsSnapshot.cjs');
    const previous = snapshot.getSnapshot();
    for (const host of h.settings.sshHosts) host.authMethod = 'agent';
    snapshot.setSnapshot(h.settings);
    const rt = h.svc.resolveTerminalRuntime({}, 'local-session', () => {});
    // Mark alpha granted to catch accidental reuse of a fuzzy match.
    rt.ensureGrant(rt.topicId, 'h1');
    const events = [];
    const { executeAgentTool } = require('./agentTools.cjs');
    const approval = require('./agentToolApproval.cjs');
    try {
      const result = await executeAgentTool({ id: 'discover', function: { name: 'ssh_cwd', arguments: JSON.stringify(args) } }, {
        requestId: 'host-discovery-test', context: 'terminal', hostRuntime: rt,
        agentConfig: { chatMode: 'normal' }, bypassApproval: true, allowedToolNames: new Set(['ssh_cwd']),
        safeSend: (_channel, event) => {
          events.push(event);
          if (event.status === 'awaiting_input') queueMicrotask(() => {
            const question = JSON.parse(event.toolArgs).questions[0];
            approval.dispatchUserAnswer(event.approvalId, { [question.question]: typeof answer === 'function' ? answer(question) : answer });
          });
        },
      });
      return { result: JSON.parse(result.resultText), events, rt };
    } finally { approval.clearAllToolApprovals(); snapshot.setSnapshot(previous); }
  }

  it('asks about a missing match and offers the current saved list without granting anything', async () => {
    const h = makeHarness();
    const { result, events, rt } = await requestTarget(h, { host: 'unknown-machine' }, '都不是，请先确认新机器配置');
    const event = events.find((e) => e.status === 'awaiting_input');
    const question = JSON.parse(event.toolArgs).questions[0];
    expect(question.question).toContain('没有与「unknown-machine」匹配');
    expect(question.options).toHaveLength(2);
    expect(result.ok).toBe(false);
    expect(result.hostClarification).toContain('新机器配置');
    expect(rt.isGranted('h2')).toBe(false);
    expect(events.some((e) => e.status === 'done')).toBe(true);
  });

  it('asks again for a fuzzy match even when that host was already granted', async () => {
    const h = makeHarness();
    const { result, events } = await requestTarget(h, { host: 'alp' }, (q) => q.options[0].label);
    expect(events.some((e) => e.status === 'awaiting_input')).toBe(true);
    expect(result.ok).toBe(true);
  });

  it('asks for a target when no host is bound and none was specified', async () => {
    const h = makeHarness();
    const { result, events, rt } = await requestTarget(h, {}, (q) => q.options[1].label);
    expect(JSON.parse(events.find((e) => e.status === 'awaiting_input').toolArgs).questions[0].question).toContain('未指定');
    expect(rt.isGranted('h2')).toBe(true);
    expect(result.ok).toBe(true);
  });

  it('does not silently pick a duplicate name from a user answer', async () => {
    const h = makeHarness();
    h.settings.sshHosts[1].name = 'alpha';
    const { result, events, rt } = await requestTarget(h, { host: 'alpha' }, 'alpha');
    expect(events.some((e) => e.status === 'awaiting_input')).toBe(true);
    expect(result.ok).toBe(false);
    expect(rt.isGranted('h2')).toBe(false);
  });

  it('asks rather than guessing a connection when the saved list is empty', async () => {
    const h = makeHarness();
    h.settings.sshHosts.splice(0);
    const { result, events } = await requestTarget(h, { host: 'production' }, '需要新增主机');
    const question = JSON.parse(events.find((e) => e.status === 'awaiting_input').toolArgs).questions[0];
    expect(question.options).toEqual([]);
    expect(result.ok).toBe(false);
  });

  it('allows an exact already-confirmed target without asking again', async () => {
    const h = makeHarness();
    const { result, events } = await requestTarget(h, { host: 'alpha' }, '');
    expect(result.ok).toBe(true);
    expect(events.some((e) => e.status === 'awaiting_input')).toBe(false);
  });

  it('asks when a supplied name and hostId disagree even if the named host was granted', async () => {
    const h = makeHarness();
    const { result, events } = await requestTarget(h, { host: 'alpha', hostId: 'h2' }, (q) => q.options[1].label);
    const question = JSON.parse(events.find((e) => e.status === 'awaiting_input').toolArgs).questions[0];
    expect(question.question).toContain('名称与 hostId');
    expect(question.options).toHaveLength(2);
    expect(result.ok).toBe(true);
  });

  it('lists the live settings snapshot without returning credentials', async () => {
    const snapshot = require('./settingsSnapshot.cjs');
    const previous = snapshot.getSnapshot();
    snapshot.setSnapshot({ sshHosts: [{ id: 'new-host', name: 'latest', host: 'example', user: 'u', password: 'do-not-expose' }] });
    try {
      const result = JSON.parse(await require('./agentBuiltinSshExecutors.cjs').executeSshBuiltinTool('ssh_hosts', { action: 'list' }, {}));
      expect(result.hosts[0].name).toBe('latest');
      expect(JSON.stringify(result)).not.toContain('do-not-expose');
    } finally { snapshot.setSnapshot(previous); }
  });

  it('requires listing and resolving uncertainty in the main-process prompt', () => {
    const { buildAgentSystemPrompt } = require('./agentService.cjs');
    const prompt = buildAgentSystemPrompt({ enabledSkillIds: [] }, 'terminal', null, ['ssh_hosts', 'ssh_exec', 'AskUserQuestion', 'read'], []);
    expect(prompt).toContain('你仍是当前默认助手');
    expect(prompt).toContain('当前对话绑定了旁边这个终端标签');
    expect(prompt).toContain('用户说的「本机」默认指当前绑定主机');
    expect(prompt).toContain('本地文件工具读写的就是这台绑定主机');
    expect(prompt).not.toContain('终端页右侧已经打开的助手');
    const remotePrompt = buildAgentSystemPrompt({ enabledSkillIds: [] }, 'terminal', { kind: 'remote', remoteHost: 'root@example' }, ['ssh_hosts', 'ssh_exec', 'Terminal', 'AskUserQuestion', 'read'], []);
    expect(remotePrompt).toContain('用户说的「本机」默认指当前绑定主机（root@example）');
    expect(remotePrompt).toContain('不要用这些本地文件工具去操作绑定主机上的文件');
    expect(remotePrompt).not.toContain('当前没有绑定主机');
    expect(prompt).toContain('本轮未开放 Terminal');
    expect(remotePrompt).toContain('ssh_exec 仅可用于本轮明确确认的另一台已保存主机');
    const localPrompt = buildAgentSystemPrompt({ enabledSkillIds: [] }, 'local', null, ['bash', 'read'], []);
    expect(localPrompt).toContain('当前没有绑定主机。用户说的「本机」默认指安装 DesktopFairy 的这台电脑');
    const terminalLocalPrompt = buildAgentSystemPrompt({ enabledSkillIds: [] }, 'terminal-local', null, ['bash', 'read'], []);
    expect(terminalLocalPrompt).toContain('当前没有绑定主机。用户说的「本机」默认指安装 DesktopFairy 的这台电脑');
    expect(prompt).toContain('必须先调用 ssh_hosts(action="list")');
    expect(prompt).toContain('先通过 AskUserQuestion 澄清目标');
    expect(prompt).toContain('用户口中的“机器 id”只是目标线索');
    expect(prompt).toContain('即使只有一台');
    expect(prompt).toContain('确认后只使用列表返回的真实 hostId');
    expect(prompt).not.toContain('模糊描述可原样传给');
    expect(prompt).not.toContain('不要自己再调用 AskUserQuestion');
  });
});

describe('terminal assistant task approvals', () => {
  it.each([
    ['full-auto', false, false],
    ['normal', true, false],
    ['normal', false, true],
  ])('honors mode %s and task allowance %s', async (chatMode, taskAuto, needsApproval) => {
    const { executeAgentTool } = require('./agentTools.cjs');
    const { dispatchToolApproval } = require('./agentToolApproval.cjs');
    const h = makeHarness();
    const rt = h.svc.resolveTerminalRuntime({}, 'pty_1', () => {});
    const approvals = [];
    const result = await executeAgentTool({ id: 'saved-host', function: {
      name: 'ssh_hosts', arguments: JSON.stringify({ action: 'add' }),
    } }, {
      requestId: 'terminal-task', context: 'terminal', hostRuntime: rt,
      agentConfig: { chatMode }, getBypassApproval: () => taskAuto,
      nativeTool: { execute: async () => 'executed' },
      safeSend: (_channel, event) => {
        if (event.status !== 'awaiting_approval') return;
        approvals.push(event);
        queueMicrotask(() => dispatchToolApproval(event.approvalId, true));
      },
    });
    expect(approvals.map((event) => event.force)).toEqual(needsApproval ? [false] : []);
    expect(result.nativeResult).toBe('executed');
  });
});

describe('ssh_hosts tool lifecycle', () => {
  it('binds a named credential, lists safe references, selects the new host, updates and deletes by ID', async () => {
    const snapshot = require('./settingsSnapshot.cjs');
    const previous = snapshot.getSnapshot();
    const h = makeHarness(snapshot);
    h.settings.sshCredentials = [
      { id: 'cred-360', name: '360 主机', password: 'fixture-password' },
      { id: 'cred-jump', name: '跳板机', privateKeyPath: '/fixture/private-key' },
    ];
    snapshot.setSnapshot(h.settings);
    const rt = h.svc.resolveTerminalRuntime({}, 'pty_crud', () => {});
    const approval = require('./agentToolApproval.cjs');
    const { executeAgentTool } = require('./agentTools.cjs');
    const run = async (name, args, { chatMode = 'full-auto', answer, approve } = {}) => {
      const result = await executeAgentTool({ id: name, function: { name, arguments: JSON.stringify(args) } }, {
        requestId: 'ssh-host-crud', context: 'terminal', hostRuntime: rt, agentConfig: { chatMode },
        safeSend: (_channel, event) => {
          if (event.status === 'awaiting_approval') queueMicrotask(() => approval.dispatchToolApproval(event.approvalId, approve === true));
          if (event.status === 'awaiting_input') queueMicrotask(() => {
            const question = JSON.parse(event.toolArgs).questions[0];
            approval.dispatchUserAnswer(event.approvalId, { [question.question]: answer });
          });
        },
      });
      return JSON.parse(result.resultText);
    };
    const manage = (args, options) => run('ssh_hosts', args, options);
    try {
      const fields = { name: 'priv04v', host: 'priv04v.example', user: 'ops', authMethod: 'password',
        credentialId: '360 主机', proxyJump: 'ops@jump.example', proxyJumpCredentialId: '跳板机' };
      expect(await manage({ action: 'add', fields: { ...fields, user: '' } })).toMatchObject({ ok: false });
      expect(await manage({ action: 'add', fields: { ...fields, password: 'inline-secret' } })).toMatchObject({ ok: false });
      expect(await manage({ action: 'add', fields: { ...fields, credentialId: 'unknown' } }))
        .toMatchObject({ ok: false, error: expect.stringContaining('ssh_hosts(action="list")') });
      h.settings.sshCredentials.push({ id: 'duplicate', name: '360 主机' });
      expect(await manage({ action: 'add', fields })).toMatchObject({ ok: false, error: expect.stringContaining('名称不唯一') });
      h.settings.sshCredentials.pop();
      expect(await manage({ action: 'add', fields }, { chatMode: 'normal', approve: false })).toMatchObject({ ok: false });
      expect(h.settings.sshHosts).toHaveLength(2);
      const added = await manage({ action: 'add', fields });
      expect(added).toMatchObject({ ok: true, hostEntry: { id: expect.any(String), credential: '360 主机' } });
      const id = added.hostEntry.id;
      expect(h.settings.sshHosts.at(-1)).toMatchObject({ credentialId: 'cred-360', proxyJumpCredentialId: 'cred-jump' });
      const listed = await manage({ action: 'list' }, { chatMode: 'plan' });
      expect(listed.credentials).toEqual([{ id: 'cred-360', name: '360 主机' }, { id: 'cred-jump', name: '跳板机' }]);
      expect(listed.hosts).toContainEqual(added.hostEntry);
      expect(JSON.stringify([listed, added])).not.toMatch(/fixture-password|fixture\/private-key/);
      expect(await run('ssh_cwd', { hostId: id }, { answer: id })).toMatchObject({ ok: true });
      expect(rt.isGranted(id)).toBe(false);
      const connectParams = rt.resolveConnectParams(id);
      expect(connectParams).toMatchObject({ password: 'fixture-password', proxyJumpPrivateKeyPath: '/fixture/private-key' });
      expect(await manage({ action: 'delete', hostId: id, host: 'alpha' }))
        .toMatchObject({ ok: false, error: expect.stringContaining('不一致') });
      expect(await manage({ action: 'add', fields })).toMatchObject({ ok: false });
      expect(await manage({ action: 'update', hostId: id, fields: { user: 'blocked' } }, { chatMode: 'plan' })).toMatchObject({ ok: false });
      expect(await manage({ action: 'update', hostId: id, fields: { name: 'priv04v-new', credentialId: 'cred-360', proxyJumpCredentialId: null } }))
        .toMatchObject({ ok: true, hostEntry: { id, name: 'priv04v-new', proxyJumpCredentialId: null } });
      const topic = await createHostTopic(h, id);
      expect(await manage({ action: 'delete', hostId: id })).toMatchObject({ ok: true });
      expect(h.topicStore.getTopic(topic.id)).toBeFalsy();
      expect(h.calls.abort).toContain(topic.id);
      const saved = JSON.parse(fs.readFileSync(path.join(h.tmp, 'da_settings.json'), 'utf8'));
      expect(saved.sshHosts.some((host) => host.id === id)).toBe(false);
      expect(JSON.stringify(saved)).not.toContain('fixture-password');
      expect((await manage({ action: 'list' })).hosts.some((host) => host.id === id)).toBe(false);
    } finally {
      approval.clearAllToolApprovals();
      snapshot.setSnapshot(previous);
      fs.rmSync(h.tmp, { recursive: true, force: true });
    }
  });
});

describe('interactive terminal command routing', () => {
  const {executeAgentTool} = require('./agentTools.cjs');
  const {dispatchUserAnswer} = require('./agentToolApproval.cjs');
  function setup(quick = false) {
    const h = makeHarness();
    onTestFinished(() => fs.rmSync(h.tmp, {recursive:true,force:true}));
    h.settings.sshHosts.push({...h.settings.sshHosts[0],id:'alias',name:'duplicate',user:'bob',proxyJump:'jump'});
    const session = quick ? {remoteHost:'1.2.3.4',remotePort:22} :
      {savedHostId:'h1',savedHostFingerprint:hostFingerprint(h.settings.sshHosts[0])};
    const runtime = () => h.svc.resolveTerminalRuntime(session,'ssh_1',()=>{});
    const rt = runtime();
    const execute = vi.fn(async ()=>'ran');
    const questions = [];
    const call = (args,hostRuntime=rt) => executeAgentTool({id:'tool',function:{name:'ssh_exec',arguments:JSON.stringify({command:'pwd',...args})}},{
      context:'terminal', terminalSessionId:'ssh_1', hostRuntime, requestId:'turn', agentConfig:{chatMode:'full-auto'},
      nativeTool:{execute},safeSend:(_,event)=>{
        if (event.status !== 'awaiting_input') return;
        questions.push(event);
        queueMicrotask(()=>dispatchUserAnswer(event.approvalId,{choice:'h2'}));
      },
    });
    return {rt,call,execute,questions,runtime,session,hosts:h.settings.sshHosts};
  }
  it.each([false,true])('blocks default and alias before approval, quick=%s',async quick=>{
    const {call,execute,questions,rt}=setup(quick);
    rt.ensureGrant(rt.topicId,'alias');
    for (const args of [{},{hostId:'h1'},{host:'alpha'},{hostId:'alias',sudo:true}]) {
      expect((await call(args)).resultText).toContain('Terminal');
    }
    expect(execute).not.toHaveBeenCalled();
    expect(questions).toHaveLength(0);
  });
  it('rejects direct independent execution before credential lookup and after target drift', async () => {
    const {rt,hosts}=setup();
    const { executeBuiltinTool } = require('./agentBuiltinExecutors.cjs');
    const deps = {hostRuntime:rt, terminalSessionId:'ssh_1'};
    const run = args => executeBuiltinTool('ssh_exec', {command:'pwd', ...args}, deps);
    for (const args of [{},{host:'duplicate'},{hostId:'alias'}]) {
      expect(await run(args)).toContain('Terminal');
    }
    rt.ensureGrant(rt.topicId,'h2');
    expect(await run({hostId:'h2'})).toContain('本轮尚未确认');
    rt.commands.confirm('h2');
    hosts[1].port++;
    expect(await run({hostId:'h2'})).toContain('配置已变化');
  });
  it('does not prompt for approval of a command that cannot enter an unintegrated child shell', async () => {
    const {rt, session, execute} = setup();
    const sent = [];
    session.control = {state: () => 'nested', assertReady() { throw new Error('子 Shell 尚未启用命令识别'); }};
    const result = await executeAgentTool({id:'nested',function:{name:'Terminal',arguments:'{"command":"pwd"}'}}, {
      context:'terminal', terminalSessionId:'ssh_1', hostRuntime:rt, requestId:'turn', agentConfig:{chatMode:'smart'},
      nativeTool:{execute}, safeSend:(_,event) => sent.push(event),
    });
    expect(result.resultText).toContain('子 Shell');
    expect(sent.some(e => e.status === 'awaiting_approval')).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(['already running', 'became busy'])('keeps the same turn usable when a command was never sent (%s)', async phase => {
    const {rt, session} = setup();
    const {attachHistory, runCommand} = require('./terminalSessionState.cjs');
    Object.assign(session, {sessionId:'ssh_1', stream:{write:vi.fn()}, promptToken:'nonce'});
    attachHistory(session, 'ssh', () => {});
    const prompt = '\x1b]633;D;nonce;0\x07';
    const start = '\x1b]633;C\x07';
    const output = text => session.commandHistory.accept(text);
    output(prompt);
    if (phase === 'already running') output(start);
    const renderer = vi.spyOn(require('./terminalAgentService.cjs'), 'runCommandInRenderer')
      .mockImplementation((_sender, {command, timeout, signal, guard, toolCallId, control}) => {
        if (phase === 'became busy' && toolCallId === 'busy') output(start);
        const result = runCommand(session, command, timeout, signal, guard, toolCallId, control);
        if (session.capture) output(start + 'ready-again\r\n' + prompt);
        return result;
      });
    onTestFinished(() => renderer.mockRestore());
    const run = id => executeAgentTool({id, function:{name:'Terminal', arguments:'{"command":"pwd"}'}}, {
      context:'terminal', terminalSessionId:'ssh_1', hostRuntime:rt, requestId:'turn',
      topicId:rt.topicId, agentConfig:{chatMode:'full-auto'}, safeSend:() => {},
    });
    expect((await run('busy')).resultText).toContain('终端正在执行命令');
    expect(session.stream.write).not.toHaveBeenCalled();
    output(prompt);
    expect((await run('next')).resultText).toContain('ready-again');
    expect(session.stream.write.mock.calls).toEqual([['pwd\n']]);
  });
  it('allows a new command in the same turn only after a trusted prompt following timeout', async () => {
    const {rt, session} = setup();
    const {attachHistory, runCommand, interrupt} = require('./terminalSessionState.cjs');
    Object.assign(session, {sessionId:'ssh_1', stream:{write:vi.fn()}, promptToken:'nonce'});
    attachHistory(session, 'ssh', () => {});
    const prompt = '\x1b]633;D;nonce;0\x07';
    session.commandHistory.accept(prompt);
    const control = {topicId:rt.topicId, requestId:'turn', onFact(fact) {
      if (fact.status === 'timed-out') rt.commands.waitForPrompt(fact.tool.toolCallId);
    }};
    const pending = runCommand(session, 'slow', 5000, null, rt.commands.assertActive, 'first', control);
    interrupt(session, 'timed-out');
    await expect(pending).rejects.toThrow('超时');
    expect(rt.commands.isRecovering('first')).toBe(true);
    expect(rt.commands.isRecovering('other')).toBe(false);
    session.commandHistory.accept('\x1b]633;D;0\x07');
    expect(rt.commands.assertActive).toThrow('正在等待 Shell 返回');
    session.commandHistory.accept(prompt);
    expect(rt.commands.assertActive).not.toThrow();
    expect(rt.commands.isRecovering('first')).toBe(false);
    const next = runCommand(session, 'pwd', 5000, null, rt.commands.assertActive, 'next', control);
    session.commandHistory.accept('\x1b]633;C\x07/tmp\r\n' + prompt);
    await expect(next).resolves.toMatchObject({exitCode:0});
    expect(session.stream.write.mock.calls).toEqual([['slow\n'], ['\x03'], ['pwd\n']]);
  });
  it.each(['input','stop','child'])('keeps timeout recovery blocked after %s', reason => {
    const {rt, session} = setup();
    session.control = {state: () => 'ready'};
    rt.commands.waitForPrompt('first');
    if (reason === 'input') session.manualEpoch = 1;
    if (reason === 'stop') rt.commands.stop();
    if (reason === 'child') session.control.inChild = true;
    expect(rt.commands.assertActive).toThrow('本轮终端操作已停止');
  });
  it('blocks subsequent command calls after manual activity until a new user request', async () => {
    const {rt,call,execute,session,questions,runtime}=setup();
    const check = rt.commands.pinInput();
    session.manualEpoch = 1;
    expect(check).toThrow('用户已操作');
    expect((await call({hostId:'h2'})).resultText).toContain('本轮终端操作已停止');
    expect(questions).toHaveLength(0);
    expect(execute).not.toHaveBeenCalled();
    await call({hostId:'h2'},runtime());
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it('does not ask or guess an ambiguous SSH target in automatic mode', async () => {
    const {call, execute, questions, hosts} = setup();
    hosts[1].name = 'duplicate';
    expect((await call({host:'duplicate'})).resultText).toContain('无法唯一确定');
    expect(questions).toHaveLength(0);
    expect(execute).not.toHaveBeenCalled();
  });
  it.each([['full-auto',false], ['normal',true]])('skips child shell and extension approvals in %s (task auto %s)', async (chatMode, taskAuto) => {
    const {rt, session, execute} = setup();
    session.control = {inChild:true, state:() => 'ready'};
    const events = [];
    const deps = {
      context:'terminal', terminalSessionId:'ssh_1', hostRuntime:rt, requestId:'turn',
      agentConfig:{chatMode}, getBypassApproval:() => taskAuto,
      nativeTool:{execute}, safeSend:(_,event) => events.push(event.status),
    };
    await executeAgentTool({id:'child', function:{name:'Terminal', arguments:'{"command":"pwd"}'}}, deps);
    expect(execute).toHaveBeenCalledTimes(1);
    const {requestInlineToolApproval} = require('./agentTools.cjs');
    expect(await requestInlineToolApproval({id:'ext', function:{name:'custom'}}, deps, {}, '{}', {force:true})).toBe('approved');
    const {bindPiExtensionUi} = require('./ai/piExtensionUi.cjs');
    const controller = new AbortController();
    const ui = bindPiExtensionUi({}, deps, controller.signal);
    expect(await ui.confirm('continue?')).toBe(true);
    controller.abort();
    expect(await ui.confirm('continue?')).toBe(false);
    expect(events).toEqual(['running','running']);
  });
  it('auto-confirms an exact independent target in each automatic request',async()=>{
    const {rt,call,execute,questions,runtime}=setup();
    rt.ensureGrant(rt.topicId,'h2');
    await call({hostId:'h2'});
    await call({hostId:'h2'});
    expect(questions).toHaveLength(0);
    await call({hostId:'h2'},runtime());
    expect(questions).toHaveLength(0);
    expect(execute).toHaveBeenCalledTimes(3);
  });
});
