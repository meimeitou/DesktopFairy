const { failureKind } = require('./sshService.cjs');
const { createSshHostVerifier } = require('./sshHostTrust.cjs');
const { disposeSession, reserveTab, assertTab } = require('./terminalSessionState.cjs');
const { AiStreamManager } = require('./ai/streamManager/AiStreamManager.cjs');

test('classifies transport errors by structured data, not the display message', () => {
  expect(failureKind({level:'client-authentication', code:'ECONNRESET'})).toBe('auth');
  expect(failureKind({message:'ECONNRESET'})).toBe('unknown');
  for (const error of [{code:'ECONNRESET'},{code:'ECONNREFUSED'},{level:'client-timeout'}]) {
    expect(failureKind(error)).toBe('network');
  }
});
test('automatic retries cannot initiate a new host trust prompt', async () => {
  const confirm = vi.fn();
  const check = createSshHostVerifier(require('node:path').join(require('node:os').tmpdir(),require('node:crypto').randomUUID()),confirm);
  await expect(check({host:'localhost',key:Buffer.from('key'),isActive:()=>true,automatic:true})).rejects.toThrow(/手动连接/);
  expect(confirm).not.toHaveBeenCalled();
});
test('teardown detaches Ctrl+C before abort, keeps fact, never tears down replacement session', () => {
  const order = [];
  const onAbort = vi.fn();
  const controller = new AbortController();
  const {signal} = controller;
  signal.addEventListener('abort',onAbort);
  const session = {sender:{},tabId:'tab',sessionId:'old',
    control:{close:vi.fn()},commandHistory:{interrupt:(id,status)=>order.push([id,status]),disconnect:vi.fn()},
    capture:{id:'cmd',onAbort,signal,reject:err=>order.push(err.message)}};
  const next = {...session,sessionId:'new'};
  reserveTab(session.sender,'tab','new');
  const stop = id => {order.push(id); controller.abort();};
  disposeSession(session,stop);
  disposeSession(session,stop);
  expect(order).toEqual([['cmd','disconnected'],'终端已断开，命令结果未知','old']);
  expect(onAbort).not.toHaveBeenCalled();
  expect(session.control.close).toHaveBeenCalledTimes(1);
  expect(session.commandHistory.disconnect).toHaveBeenCalledTimes(1);
  expect(()=>assertTab(next,'tab')).not.toThrow();
  expect(()=>assertTab(session,'tab')).toThrow();
});
test('only a running Pi stream owning the old session is stopped', () => {
  const manager = new AiStreamManager();
  function register(topic,terminalSessionId,status='streaming') {
    const entry={terminalSessionId,status,controller:new AbortController(),acceptingInput:true};
    manager.activeStreams.set(topic,entry);
    return entry;
  }
  const old = register('old','ssh_a');
  const others = [register('new','ssh_b'),register('local'),register('done','ssh_a','done')];
  manager.abortTerminal('ssh_a');
  expect(old.controller.signal.aborted).toBe(true);
  expect(old.acceptingInput).toBe(false);
  expect(others.every(e=>!e.controller.signal.aborted && e.acceptingInput)).toBe(true);
});
