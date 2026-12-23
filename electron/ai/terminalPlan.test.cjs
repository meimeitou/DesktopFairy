const { createPlan, batchCheck } = require('./terminalPlan.cjs');
const { parseResult, createCase } = require('./diagnosisCase.cjs');
const { formatReport, sanitize } = require('./diagnosisReport.cjs');
function fixture() {
  const session = { inputEpoch:1, control:{assertReady(){}} };
  const plan = createPlan(session, () => {});
  function act(action, extra = {}) {
    const {id:planId,revision,steps} = plan.snapshot();
    return plan.apply({action,planId,revision,stepId:steps[0]?.id,mode:'normal',...extra});
  }
  const steps = ['uname -s','uptime','echo changed'].map(command => ({ command, title:command }));
  const {steps:[first,second,third]} = act('save',{steps});
  const request = (attempt,cancel) => {
    const r = plan.reserve(attempt,'req','normal',()=>true,cancel);
    r.commit();
    return r;
  };
  const record = (code = 0) => {
    session.inputEpoch += 2;
    plan.observe({trustedEnd:true,evidence:'shell',commandCompleteness:'complete',command:first.command,
      status:'exited',exitCode:code,commandId:'record',tool:{requestId:'req',toolCallId:'call'}});
  };
  return {act,request,first,second,third,record,session,plan};
}
it('accepts only a single matching call, and needs real shell completion before advancing', () => {
  const {act,request,first,second,record,plan} = fixture();
  const {attempt} = act('batch');
  const r = request(attempt);
  expect(() => request(attempt)).toThrow();
  expect(() => act('next',{stepId:second.id})).toThrow();
  r.preflight(first.command,'call');
  r.authorize(first.command,'call');
  record(); r.finish(true);
  expect(plan.snapshot().steps[0].commandId).toBe('record');
  const next = act('next',{stepId:second.id});
  expect(next.attempt.stepId).toBe(second.id);
  expect(() => r.authorize(first.command,'call')).toThrow();
});
it('does not grant a modified command, a second call, or a stale approval', () => {
  for (const action of ['modified','second','edit','pause','stop']) {
    const {act,request,first,session} = fixture();
    const r = request(act('batch').attempt);
    if (action === 'modified') expect(() => r.preflight('pwd','call')).toThrow();
    else r.preflight(first.command,'call');
    if (action === 'second') expect(() => r.preflight(first.command,'second')).toThrow();
    if (action === 'edit') session.inputEpoch++;
    if (action === 'pause' || action === 'stop') act(action);
    expect(() => r.authorize(first.command,'call')).toThrow();
  }
});
it('stops after cancellation, paused write, unknown or failed shell and manual input', () => {
  for (const why of ['cancel','pause','no-result','error','edit']) {
    const {act,request,first,second,session,record} = fixture();
    const r = request(act('batch').attempt);
    r.preflight(first.command,'call'); r.authorize(first.command,'call');
    if (why === 'pause') act('pause');
    if (why === 'edit') session.inputEpoch++;
    if (why !== 'no-result') record(why === 'error' ? 1 : 0);
    r.finish(why !== 'cancel');
    expect(() => act('next',{stepId:second.id})).toThrow();
  }
});
it('never batches changes or executes in read-only mode', () => {
  const {act,third} = fixture();
  expect(() => act('single',{mode:'plan'})).toThrow();
  expect(() => act('single',{stepId:third.id})).toThrow();
  expect(() => act('batch',{stepId:third.id})).toThrow();
  expect(act('single',{stepId:third.id,confirmCommand:third.command}).busy).toBe(true);
  for (const cmd of ['uptime; pwd','uname -s | cat','sudo df','systemctl status x','echo test','pwd > file']) expect(batchCheck(cmd)).toBe(false);
});
it('parses isolated drafts without accepting execution, status or credential fields', () => {
  const parse = command => parseResult('checks',JSON.stringify({checks:[{description:'检查',kind:'exit',code:0,command}]}));
  expect(parse('uptime').checks[0].kind).toBe('exit');
  expect(parse('echo test').checks[0].kind).toBe('manual');
  expect(() => parse('uptime\nwhoami')).toThrow();
  expect(() => parse('echo token=abcdef')).toThrow();
  expect(() => parseResult('plan','{"steps":[],"approved":true}')).toThrow();
  expect(() => parseResult('report','{"confirmed":true}')).toThrow();
  expect(() => parseResult('checks','not-json')).toThrow();
  expect(parseResult('checks','{"question":"预期？"}').question).toBe('预期？');
});
it('retains separate verification attempts and sanitizes reports without inventing recovery', () => {
  const session = { commandHistory:{ sequence:0 } };
  const item = createCase(session,'topic','r','故障 token=abcd','');
  const checks = [{description:'健康检查',command:'private command',kind:'outputEquals',text:'200',code:0}];
  const add = (id,reason,state,confirmed=false) => item.record({id,checks,results:[{reason,state}],confirmed});
  add('a','503','failed'); add('b','200','passed');
  const report = () => formatReport({...item.read({}),subject:item.subject});
  expect(report()).toContain('验证未通过');
  expect(report()).not.toMatch(/private command|abcd|用户确认已恢复/);
  add('b','200','passed',true);
  expect(item.read({}).verifications.length).toBe(2);
  expect(report()).toMatch(/503[\s\S]*用户确认已恢复[\s\S]*200/);
  expect(sanitize('host@machine /Users/name 10.0.0.1')).not.toMatch(/machine|name|10\.0\.0\.1/);
});

it('counts only the visible batch and preserves facts on edit', () => {
  const {act,first,second,third,plan} = fixture();
  const {steps,batchIds,revision} = act('save',{steps:[first,second,third,{title:'later',command:'pwd'}]});
  expect(batchIds).toEqual(steps.slice(0,2).map(s=>s.id));
  expect(act('select',{selected:false}).batchIds).toEqual([steps[1].id]);
  expect(() => act('batch',{revision})).toThrow();
  expect(() => act('batch',{stepId:steps[3].id})).toThrow();
  expect(() => act('select',{stepId:steps[2].id,selected:true})).toThrow();
  act('skip');
  act('save',{steps:[second]});
  expect(plan.snapshot().steps[0]).toMatchObject({state:'skipped',id:steps[0].id});
});
it('invalidates a late reservation without cancelling a later attempt', () => {
  const {act,plan} = fixture();
  const {attempt} = act('batch');
  const stale = plan.reserve(attempt,'r','normal',()=>true);
  act('pause',{attemptId:attempt.attemptId});
  expect(()=>stale.commit()).toThrow();
  const later = act('retry');
  expect(()=>act('pause',{attemptId:attempt.attemptId})).toThrow();
  expect(plan.snapshot()).toEqual(later);
});
it('publishes expiration only for reservations without a request', () => {
  vi.useFakeTimers();
  try {
    const {act,plan,request} = fixture();
    const {attempt} = act('batch');
    vi.advanceTimersByTime(15000);
    expect(plan.snapshot()).toMatchObject({continuous:false,busy:false});
    expect(()=>request(attempt)).toThrow();
    request(act('retry').attempt);
    vi.advanceTimersByTime(16000);
    expect(plan.snapshot().busy).toBe(true);
  } finally { vi.useRealTimers(); }
});
