const { attachHistory, disposeSession, runCommand } = require('./terminalSessionState.cjs');
const osc = value => '\x1b]633;' + value + '\x07';
const prompt = osc('D;nonce;0');

function setup(sshStartup) {
  const write = vi.fn();
  const session = { sshStartup, sender: {}, sessionId: 'ssh_a', tabId: 'a', stream: { write }, promptToken: 'nonce' };
  const send = vi.fn();
  attachHistory(session, 'ssh', send);
  const control = { onTakeover: vi.fn(), onPassword: vi.fn() };
  const output = text => session.commandHistory.accept(session.control.filterEcho(text));
  const exec = (signal, detect) => runCommand(session, 'echo test', 5000, signal, null, 'call', control, detect);
  return { session, control, write, send, exec, output, input: session.control.input, state: session.control.state };
}

afterEach(() => vi.useRealTimers());

it('requires a matching prompt and refuses input in an alternate buffer, busy shell or edited line', async () => {
  const t = setup();
  t.output(osc('D;0') + '$ ');
  await expect(t.exec()).rejects.toThrow('提示符');
  t.output(prompt);
  expect(t.state()).toBe('ready');
  t.input('partial');
  t.output(prompt);
  await expect(t.exec()).rejects.toThrow('未提交');
  t.input('\r');
  t.output(osc('C'));
  await expect(t.exec()).rejects.toThrow('执行');
  t.output('\x1b[?10');
  t.output('49h');
  t.output(prompt);
  await expect(t.exec()).rejects.toThrow('交互');
  t.output('\x1b[?1049l');
  expect(t.write).not.toHaveBeenCalled();
  expect(t.state()).toBe('ready');
});

it('rechecks pending input after asynchronous foreground detection', async () => {
  const t = setup();
  t.output(prompt);
  const pending = t.exec(undefined, async () => ({kind:'shell'}));
  t.input('x');
  await expect(pending).rejects.toThrow('未提交');
  expect(t.write).not.toHaveBeenCalled();
});

it('blocks between queued commands and keeps pasted input dirty until submitted', () => {
  const t = setup();
  t.output(prompt);
  t.input('one\rtwo\r');
  t.output(osc('C') + prompt);
  expect(t.state()).toBe('running');
  t.output(osc('C') + prompt);
  expect(t.state()).toBe('ready');
  t.input('\x1b[200~partial\n\x1b[201~');
  expect(t.state()).toBe('editing');
});

it.each(['[sudo] password for alice: ', 'Enter passphrase for key /tmp/key: ', '请输入密码：', 'Verification code: '])('pauses at %s and excludes echo', async question => {
  vi.useFakeTimers();
  const t = setup();
  t.output(prompt);
  const pending = t.exec();
  t.output(osc('C'));
  for (const char of question) t.output(char);
  expect(t.state()).toBe('password');
  vi.advanceTimersByTime(12000);
  expect(t.write).toHaveBeenCalledTimes(1);
  expect(t.control.onPassword).toHaveBeenCalledOnce();
  t.input('MY_SECRET');
  t.output('MY_SECRET');
  t.input('\r');
  t.output('\r\naccepted' + prompt);
  const result = await pending;
  expect(result.output).toContain('accepted');
  expect(JSON.stringify([result,t.send.mock.calls,t.session.commandHistory.latest()])).not.toContain('MY_SECRET');
  expect(t.state()).toBe('ready');
});

it('takes over without writing and ignores a stale completion or a subsequent abort', async () => {
  const t = setup();
  const abort = new AbortController();
  t.output(prompt);
  const pending = t.exec(abort.signal);
  t.output(osc('C'));
  t.session.takeOver();
  abort.abort();
  await expect(pending).rejects.toThrow('接管');
  expect(t.control.onTakeover).toHaveBeenCalledOnce();
  expect(t.state()).toBe('recovering');
  t.output(osc('D;0'));
  await expect(t.exec()).rejects.toThrow('等待');
  expect(t.write).toHaveBeenCalledTimes(1);
  t.output(prompt);
  expect(t.state()).toBe('ready');
});

it('times out with a single interrupt and awaits a new prompt even without a start marker', async () => {
  vi.useFakeTimers();
  const t = setup();
  t.output(prompt);
  const pending = t.exec();
  vi.advanceTimersByTime(6000);
  await expect(pending).rejects.toThrow('超时');
  expect(t.write.mock.calls).toEqual([['echo test\n'],['\x03']]);
  expect(t.state()).toBe('recovering');
  expect(t.session.commandHistory.snapshot().latest.status).toBe('timed-out');
  t.output(prompt);
  expect(t.state()).toBe('ready');
});

it('honors a long timeout up to the 3600s bash limit', async () => {
  vi.useFakeTimers();
  const t = setup();
  t.output(prompt);
  const pending = runCommand(t.session, 'echo test', 1_800_000, undefined, null, 'call', t.control, undefined);
  vi.advanceTimersByTime(601_000);
  // 600s no longer interrupts — the old hard cap is gone.
  expect(t.write.mock.calls).toEqual([['echo test\n']]);
  vi.advanceTimersByTime(1_200_000);
  await expect(pending).rejects.toThrow('超时');
  expect(t.write.mock.calls).toEqual([['echo test\n'], ['\x03']]);
});

it('clears paused captures on disconnect', async () => {
  const t = setup();
  t.output(prompt);
  const pending = t.exec();
  t.output(osc('C') + 'Password: ');
  disposeSession(t.session);
  await expect(pending).rejects.toThrow('断开');
  expect(t.state()).toBe('closed');
});

it('restores a fragmented shell marker after a silent password read with no trailing newline', async () => {
  const t = setup();
  t.output(prompt);
  const pending = t.exec();
  t.output(osc('C') + 'Password: ');
  t.input('private\r');
  for (const char of prompt) t.output(char);
  expect((await pending).exitCode).toBe(0);
  expect(t.state()).toBe('ready');
});

it('does not send Ctrl+C if interrupted during the foreground check', async () => {
  const t = setup();
  const controller = new AbortController();
  t.output(prompt);
  const pending = t.exec(controller.signal, async () => ({kind:'shell'}));
  controller.abort();
  await expect(pending).rejects.toThrow('取消');
  expect(t.write).not.toHaveBeenCalled();
  expect(t.state()).toBe('ready');
});

it('does not report success or inject an interrupt when the shell returns without preexec', async () => {
  vi.useFakeTimers();
  const t = setup();
  t.output(prompt);
  const pending = t.exec();
  t.output(prompt);
  await expect(pending).rejects.toThrow('退出状态未知');
  vi.advanceTimersByTime(6000);
  expect(t.write).toHaveBeenCalledTimes(1);
  expect(t.state()).toBe('ready');
});

it('holds only the first integrated SSH request for the matching prompt',async () => {
  const t=setup('integrated');
  const result = t.exec();
  t.output('Last login: test\r\n$ ' + osc('D;other;0'));
  await Promise.resolve();
  expect(t.write).not.toHaveBeenCalled();
  t.output(prompt);
  await Promise.resolve();
  expect(t.write).toHaveBeenCalledExactlyOnceWith('echo test\n');
  t.output(osc('C')+'test\r\n'+prompt);
  expect((await result).exitCode).toBe(0);
});

it.each(['input','password','abort','close','timeout'])('never sends a held initial command after %s',async reason => {
  vi.useFakeTimers();
  const t=setup('integrated');
  const cancel = new AbortController();
  const result = expect(t.exec(cancel.signal)).rejects.toThrow();
  if (reason==='abort') cancel.abort();
  if (reason==='input') t.input('pwd\r');
  if (reason==='password') t.output('Password: ');
  if (reason==='close') disposeSession(t.session);
  if (reason==='timeout') await vi.advanceTimersByTimeAsync(5000);
  if (reason!=='close') t.output(prompt);
  await result;
  expect(t.write).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('rejects a competing request and rechecks the original guard after startup',async () => {
  const t = setup('integrated');
  const first = runCommand(t.session, 'echo test', 5000, undefined, () => {throw new Error('stale binding');});
  await expect(t.exec()).rejects.toThrow('正在等待');
  t.output(prompt);
  await expect(first).rejects.toThrow('stale binding');
  expect(t.write).not.toHaveBeenCalled();
});

it('reports a probe timeout on a plain SSH channel without trusting a visible prompt',async () => {
  const session = {sessionId:'ssh_plain', sshStartup:'timeout', stream:{write:vi.fn()},promptToken:'nonce'};
  attachHistory(session,'ssh',vi.fn());
  session.commandHistory.accept('Last login: test\r\nuser@host:~$ ');
  expect(session.commandHistory.snapshot()).toMatchObject({activity:'unknown',sshProbeTimedOut:true});
  await expect(runCommand(session,'pwd')).rejects.toThrow('探测超时');
  expect(session.stream.write).not.toHaveBeenCalled();
});

it('never defers a diagnosis until a future prompt',async()=>{
  const t = setup('integrated');
  t.control.isDiagnosis = true;
  await expect(t.exec()).rejects.toThrow('未发送命令');
  t.output(prompt);
  expect(t.write).not.toHaveBeenCalled();
});

it('uses a single startup deadline and ignores late readiness for an expired request',async()=>{
  vi.useFakeTimers();
  const session={sshStartup:'integrated',stream:{write:vi.fn()},promptToken:'nonce'};
  attachHistory(session,'ssh',vi.fn());
  expect(session.commandHistory.snapshot().startupIssue).toBe('initializing');
  await vi.advanceTimersByTimeAsync(3700);
  const rejected=expect(runCommand(session,'pwd')).rejects.toThrow('提示符');
  await vi.advanceTimersByTimeAsync(300);
  await rejected;
  expect(session.commandHistory.snapshot().startupIssue).toBe('missing');
  session.commandHistory.accept(prompt);
  expect(session.stream.write).not.toHaveBeenCalled();
  expect(session.control.state()).toBe('ready');
  expect(session.commandHistory.snapshot().startupIssue).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it('records ordinary Pi facts once without adding them to an existing diagnosis or expiring verification', async () => {
  const {createCase} = require('./ai/diagnosisCase.cjs');
  const t = setup('integrated');
  t.output(prompt);
  const live = t.session.liveCase = createCase(t.session,'chat','root','故障',[]);
  live.record({id:'check',checks:[],results:[{timestamp:1,state:'passed'}]});
  const onFact = vi.fn();
  Object.assign(t.control,{topicId:'chat',requestId:'ordinary',onFact});
  const first = t.exec();
  t.output(osc('C')+'text'+osc('D;nonce;7'));
  await first;
  expect(onFact).toHaveBeenCalledTimes(1);
  const fact = onFact.mock.calls[0][0];
  expect(fact).toMatchObject({sawStart:true,trustedEnd:true,exitCode:7,status:'exited',tool:{requestId:'ordinary'}});
  expect(fact).not.toHaveProperty('isDiagnosis');
  expect(fact).not.toHaveProperty('command');
  expect(fact).not.toHaveProperty('output');
  expect(live.read({}).attempts).toEqual([]);
  expect(live.read({}).verifications[0].outdated).toBeUndefined();
  Object.assign(t.control,{requestId:'investigate',isDiagnosis:true});
  const second = t.exec();
  t.output(osc('C')+prompt);
  await second;
  expect(live.read({}).attempts).toHaveLength(1);
  expect(onFact).toHaveBeenCalledTimes(2);
  disposeSession(t.session);
  expect(onFact).toHaveBeenCalledTimes(2);
});

it('only promotes exact unedited Bash submissions with trusted completion', () => {
  const t = setup();
  t.output(osc('DF1;bash') + prompt);
  const command = 'echo hello';
  const finish = () => {
    t.output(osc('E;' + command) + osc('C') + prompt);
    return t.session.commandHistory.snapshot().latest.commandCompleteness;
  };
  t.input('echo ');
  t.input('hello');
  t.input('\r');
  expect(finish()).toBe('complete');
  for (const line of ['echo hello | cat\r','echo hello; false\r','echo hello\x1b[A\r','echo hellx\x7fo\r','echo hello\rpwd\r']) {
    t.input(line);
    expect(finish()).toBe('first');
  }
  expect(finish()).toBe('first');
});

function enterSu(command = 'sudo su', password = true, shell = 'bash') {
  vi.useFakeTimers();
  const t = setup('integrated');
  const channel = new (require('node:events').EventEmitter)();
  t.session.conn = { exec: vi.fn((cmd, done) => {
    expect(cmd).toContain('root=541');
    done(null, channel);
    if (shell) {
      channel.emit('data', 'DF_CHILD_SHELL:' + shell);
      channel.emit('close', 0);
    }
  }) };
  t.channel = channel;
  t.output(osc('DFpid;other;80') + osc('DFpid;nonce;541') + osc('DF1;bash') + prompt + '$ ');
  t.input(command + '\r');
  t.output(command + '\r\n' + osc('E;' + command) + osc('C'));
  if (password) {
    t.output('[sudo] password for user: ');
    expect(t.state()).toBe('password');
    t.input('dummy\r');
    t.output('\r\n');
  }
  t.output('\x1b[?2004h[root@demo user]# ');
  return t;
}

it('distinguishes the sudo su child prompt from a busy command without trusting prompt text', async () => {
  const t = enterSu();
  t.input('true\r');
  t.output('true\r\n[root@demo user]# ');
  expect(t.state()).toBe('nested');
  await expect(t.exec()).rejects.toThrow('子 Shell');
  expect(t.write).not.toHaveBeenCalled();
  t.input('exit\r');
  t.output('exit\r\n' + prompt + '$ ');
  expect(t.state()).toBe('ready');
});

it.each(['sudo su -', 'sudo -i', 'sudo -s', 'su - root'])('auto-detects %s once after the prompt settles', async command => {
  const t = enterSu(command, false);
  expect(t.state()).toBe('recognizing');
  await vi.advanceTimersByTimeAsync(100);
  t.output('\x1b[0m');
  await vi.advanceTimersByTimeAsync(100);
  expect(t.write).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(t.write).toHaveBeenCalledTimes(1);
  disposeSession(t.session);
});

it.each(['sleep 100', 'sudo su -c id', 'sudo cat', 'echo sudo su'])('does not write to %s', async command => {
  const t = enterSu(command, false);
  expect(t.state()).toBe('running');
  await vi.advanceTimersByTimeAsync(500);
  expect(t.session.conn.exec).not.toHaveBeenCalled();
  expect(t.write).not.toHaveBeenCalled();
});

it.each(['bash','zsh'])('attaches a real %s child once and discards its prompt token on exit', async shell => {
  if (!require('node:fs').existsSync('/bin/' + shell)) return;
  const t = enterSu('sudo su', true, shell);
  expect(t.state()).toBe('recognizing');
  await vi.advanceTimersByTimeAsync(200);
  expect(t.write).toHaveBeenCalledTimes(1);
  const script = t.write.mock.calls[0][0];
  expect(script.trimEnd()).not.toMatch(/[\r\n]|nonce/);
  const run = require('node:child_process').spawnSync('/bin/' + shell,
    shell === 'bash' ? ['--noprofile', '--norc', '-i'] : ['-f', '-i'], {
      input: [script.trimEnd(), 'echo test', 'exit', ''].join('\n'),
      env: { PATH:'/usr/bin:/bin', HOME:'/tmp', HISTFILE:'/dev/null', TERM:'dumb' },
      encoding:'utf8', timeout:3000,
    });
  expect(run.status).toBe(0);
  const key = run.stdout.match(/DFchild;[^;]+;([a-f0-9]{32})/)?.[1];
  expect(key).toBeTruthy();
  expect(script).not.toContain(key);
  const start = run.stdout.indexOf(osc('E;echo test'));
  expect(start).toBeGreaterThan(0);
  t.output(script + '\n');
  for (const char of run.stdout.slice(0,start)) t.output(char);
  expect(t.state()).toBe("ready");
  expect(t.session.commandHistory.snapshot()).toMatchObject({inChild:true,activity:'ready',detectedShell:shell});
  expect(t.session.commandHistory.latest()).toBeNull();
  expect(JSON.stringify(t.send.mock.calls)).not.toContain(key);
  const result = t.exec();
  const end = run.stdout.indexOf(osc('E;exit'),start);
  t.output(run.stdout.slice(start,end));
  await expect(result).resolves.toMatchObject({exitCode:0,output:expect.stringContaining('test')});
  t.input('exit\r');
  t.output(run.stdout.slice(end) + prompt);
  expect(t.session.control.inChild).toBe(false);
  expect(t.session.commandHistory.snapshot().detectedShell).toBe('bash');
  t.input('sleep 1\r');
  t.output(osc('E;sleep 1') + osc('C') + osc('D;' + key + ';0'));
  expect(t.state()).toBe('running');
  t.output(prompt);
  expect(t.state()).toBe('ready');
});

it('rejects unrelated markers, late responses and repeated setup', async () => {
  const t = enterSu();
  await vi.advanceTimersByTimeAsync(200);
  const id = t.write.mock.calls[0][0].match(/DFchild;([^;]+);/)[1];
  const key = 'a'.repeat(32);
  expect(t.state()).toBe('recognizing');
  t.output('\r\n' + osc('DFchild;wrong;' + key) + osc('D;' + key + ';0'));
  expect(t.state()).toBe('recognizing');
  vi.advanceTimersByTime(9000);
  t.output(osc('DFchild;' + id + ';' + key) + osc('D;' + key + ';0'));
  expect(t.state()).not.toBe('ready');
  expect(t.write).toHaveBeenCalledTimes(1);
});

it.each(['partial', 'password', 'vim', 'disconnect', 'exit', 'interrupt', 'paste'])(
  'discards a delayed probe after %s', async event => {
    const t = enterSu('sudo su', false, null);
    await vi.advanceTimersByTimeAsync(200);
    expect(t.session.conn.exec).toHaveBeenCalledOnce();
    if (event === 'partial') t.input('a');
    if (event === 'password') t.output('\r\nPassword: ');
    if (event === 'vim') t.output('\x1b[?1049h# ');
    if (event === 'disconnect') disposeSession(t.session);
    if (event === 'exit') t.output(prompt + '$ ');
    if (event === 'interrupt') t.input('\x03');
    if (event === 'paste') t.input('\x1b[200~cmd\x1b[201~');
    t.channel.emit('data', 'DF_CHILD_SHELL:bash');
    t.channel.emit('close', 0);
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.write).not.toHaveBeenCalled();
  },
);

it('does not type into a second sudo password prompt, then recognizes a split child prompt', async () => {
  const t = enterSu();
  t.output('\r\n[sudo] password for user: ');
  await vi.advanceTimersByTimeAsync(800);
  expect(t.session.conn.exec).not.toHaveBeenCalled();
  t.input('dummy\r');
  t.output('dummy\r\n\x1b[32m[root@demo');
  await vi.advanceTimersByTimeAsync(400);
  expect(t.write).not.toHaveBeenCalled();
  t.output(' tmp]\x1b[0m# ');
  await vi.advanceTimersByTimeAsync(300);
  expect(t.write).toHaveBeenCalledOnce();
  expect(JSON.stringify(t.send.mock.calls)).not.toContain('dummy');
  disposeSession(t.session);
});

it('stays manual when the foreground process cannot be verified', async () => {
  const t = enterSu('sudo su', true, 'fish');
  await vi.advanceTimersByTimeAsync(9000);
  expect(t.state()).toBe('nested');
  expect(t.write).not.toHaveBeenCalled();
  t.output('\r\n# ');
  await vi.advanceTimersByTimeAsync(500);
  expect(t.session.conn.exec).toHaveBeenCalledOnce();
});
