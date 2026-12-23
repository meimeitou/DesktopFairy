const { EventEmitter } = require('node:events');
const { detectShell, openInteractiveShell, startupCommand } = require('./sshShellStartup.cjs');

function connection(reply, code = 0) {
  const channel = new EventEmitter();
  channel.close = vi.fn();
  const conn = {
    shell: vi.fn((opts, done) => done(null, 'plain')),
    exec: vi.fn((_cmd, opts, done) => {
      if (done) return done(null, 'integrated');
      opts(null, channel);
      if (reply == null) return;
      for (const part of reply) channel.emit('data', Buffer.from(part));
      channel.emit('close', code);
    }),
  };
  return { conn, channel };
}

it.each([
  ['bash', 'banner\nDF_SHELL:/usr/bin/bash:5.1.16(1)-release:\n'],
  ['zsh', '\r\nDF_SHELL:/bin/zsh::5.9\r\n'],
])('opens %s through an independent exec channel and passes PTY dimensions', async (shell, reply) => {
  const { conn } = connection(reply);
  const pty = { cols: 90, rows: 24 };
  const done = vi.fn();
  await openInteractiveShell(conn, pty, done);
  expect(conn.exec).toHaveBeenCalledTimes(2);
  expect(conn.exec).toHaveBeenLastCalledWith(startupCommand(shell), { pty }, expect.any(Function));
  expect(conn.shell).not.toHaveBeenCalled();
  expect(done).toHaveBeenCalledWith(null, 'integrated', 'integrated');
});

it.each([
  ['DF_SHELL:/bin/sh:5.1:\n', 0],
  ['DF_SHELL:/bin/fish::\n', 0],
  ['DF_SHELL:/bin/zsh:5.1:\n', 0],
  ['DF_SHELL:/bin/bash:5.1:\n', 1],
  ['Password:', 0],
])('falls back without writing to an unknown or restricted shell (%s)', async (reply, code) => {
  const { conn } = connection(reply, code);
  const done = vi.fn();
  await openInteractiveShell(conn, {}, done);
  expect(conn.exec).toHaveBeenCalledTimes(1);
  expect(done).toHaveBeenCalledWith(null, 'plain', 'plain');
});

it('closes a slow probe, ignoring late results', async () => {
  const { conn, channel } = connection(null);
  expect(await detectShell(conn, 5)).toEqual({shell:undefined, timedOut:true});
  expect(channel.close).toHaveBeenCalledOnce();
  channel.emit('data', 'DF_SHELL:/bin/zsh::5.9\n');
  channel.emit('close', 0);
  expect(conn.exec).toHaveBeenCalledOnce();
});

it('falls back when the PTY exec request is refused', async () => {
  const { conn } = connection('DF_SHELL:/bin/zsh::5.9');
  const original = conn.exec.getMockImplementation();
  conn.exec.mockImplementation((cmd, opts, done) => done ? done(new Error('unsupported')) : original(cmd, opts));
  const done = vi.fn();
  await openInteractiveShell(conn, {}, done);
  expect(done).toHaveBeenCalledWith(null, 'plain', 'plain');
});

it('reports a disconnect during detection without leaving the open pending', async () => {
  const disconnected = () => { throw new Error('Not connected'); };
  const done = vi.fn();
  await openInteractiveShell({ exec: disconnected, shell: disconnected }, {}, done);
  expect(done).toHaveBeenCalledWith(expect.objectContaining({ message: 'Not connected' }));
});

it('does not downgrade a slow but successful SSH probe to a plain PTY', async () => {
  vi.useFakeTimers();
  try {
    const {conn,channel} = connection(null);
    const done = vi.fn();
    const opening = openInteractiveShell(conn, {}, done, 'nonce');
    await vi.advanceTimersByTimeAsync(2600);
    channel.emit('data', 'DF_SHELL:/bin/bash:5.2:\n');
    channel.emit('close', 0);
    await opening;
    expect(conn.shell).not.toHaveBeenCalled();
    expect(conn.exec).toHaveBeenLastCalledWith(startupCommand('bash','nonce'), {pty:{}},expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('opens a manual shell with a timeout reason and discards a late channel',async () => {
  vi.useFakeTimers();
  try {
    const {conn,channel} = connection(null);
    const done=vi.fn();
    const opening=openInteractiveShell(conn,{},done);
    await vi.advanceTimersByTimeAsync(10000);
    await opening;
    expect(channel.close).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledWith(null,'plain','timeout');
    channel.emit('data','DF_SHELL:/bin/bash:5.2:\n');
    channel.emit('close',0);
    expect(conn.exec).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

describe('SSH foreground shell verification', () => {
  const {detectChildShell} = require('./sshShellStartup.cjs');
  const {execFileSync} = require('node:child_process');
  const login = '42 1 Ss bash\n';
  function inspect(rows) {
    const {conn,channel} = connection(null);
    const result = detectChildShell(conn, 42);
    const command = conn.exec.mock.calls[0][0];
    // Exercise the actual remote awk program against deterministic ps rows.
    const reply = execFileSync('/bin/sh', ['-c', 'ps() { cat; }; ' + command], {
      input:login+rows+'\n', encoding:'utf8',
    });
    channel.emit('data', reply);
    channel.emit('close', 0);
    return result;
  }

  it.each([
    ['43 42 S+ sudo\n44 43 S+ su\n45 44 S+ bash','bash'],
    ['43 42 S+ sudo\n44 43 Ss sudo\n45 44 S su\n46 45 S+ -zsh','zsh'],
    ['43 42 S su\n44 43 S+ /bin/bash','bash'],
    ['43 42 S+ sudo',undefined],
    ['43 42 S+ sudo\n44 43 S bash\n45 44 S+ vim',undefined],
    ['43 42 S+ sudo\n44 43 S+ fish',undefined],
    ['43 1 S+ su\n44 43 S+ bash',undefined],
    ['43 42 S+ bash',undefined],
    ['43 42 S+ su\n44 43 S+ bash\n45 43 S+ zsh',undefined],
  ])('checks only the foreground child of the bound login shell (%#)',async (rows,shell) => {
    expect(await inspect(rows)).toBe(shell);
  });

  it('rejects a non-numeric parent identifier and closes a late probe',async () => {
    const {conn,channel} = connection(null);
    expect(await detectChildShell(conn, '42; echo')).toBeUndefined();
    expect(conn.exec).not.toHaveBeenCalled();
    vi.useFakeTimers();
    try {
      const result = detectChildShell(conn, 42);
      await vi.advanceTimersByTimeAsync(3200);
      expect(channel.close).toHaveBeenCalledOnce();
      expect(await result).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });
});

it('keeps Bash prompt array hooks without mistaking login for the first user command', () => {
  const { spawnSync } = require('node:child_process');
  const bash = ['/opt/homebrew/bin/bash', '/usr/local/bin/bash', '/bin/bash'].find(bin =>
    spawnSync(bin, ['--noprofile', '--norc', '-c', '(( BASH_VERSINFO[0]*100 + BASH_VERSINFO[1] >= 501 ))']).status === 0);
  if (!bash) return;
  // Reproduce login files appending a system prompt hook, without reading
  // real startup files or changing the machine's shell configuration.
  const profile = 'PROMPT_COMMAND=("$PROMPT_COMMAND" "echo DF_SYSTEM_HOOK")';
  const command = startupCommand('bash', 'nonce').replace('exec -a -bash "$BASH" -i',
    `exec "$BASH" --noprofile --rcfile <(echo '${profile}') -i`);
  const result = spawnSync(bash, ['--noprofile', '--norc', '-c', command], {
    input: 'false\ntrue\nexit\n', encoding:'utf8', timeout:4000,
    env:{PATH:'/bin:/usr/bin',HOME:'/tmp',HISTFILE:'/dev/null',TERM:'dumb'},
  });
  expect(result.status).toBe(0);
  expect(result.stdout.match(/633;E;[^\x07]+/g)).toEqual(['633;E;false','633;E;true','633;E;exit']);
  expect(result.stdout.match(/633;D;nonce;\d/g)).toEqual(['633;D;nonce;0','633;D;nonce;1','633;D;nonce;0']);
  expect(result.stdout.match(/DF_SYSTEM_HOOK/g)).toHaveLength(3);
});
