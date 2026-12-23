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
