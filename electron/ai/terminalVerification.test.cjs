const { verification, judge } = require('./terminalVerification.cjs');

const check = { description: '健康检查', kind: 'outputEquals', code: 0, text: '200', command: 'check' };
const row = { status: 'exited', evidence: 'shell', trustedEnd: true, exitCode: 0, command: 'check',
  commandCompleteness: 'complete', output: '200', source: 'user', commandId: 'current', sequence: 2 };
function fixture() {
  const target = { topicId: 'chat', rootRequestId: 'r' };
  const session = { commandHistory: { sequence: 1 }, lastDiagnosis: { topicId: 'chat', requestId: 'r' },
    control: { assertReady() {} } };
  const { id } = verification(session, { ...target, action: 'begin', checks: [check] });
  const apply = args => verification(session, { ...target, id, action: 'evaluate', ...args });
  return { session, apply, current: session.verification };
}

it('requires real shell evidence for automatic verification, not tool success', () => {
  expect(judge(check, row).state).toBe('passed');
  expect(judge(check, { ...row, output: '503' }).state).toBe('failed');
  for (const patch of [{ output: '' }, { truncated: true }, { interactive: true }, { exitCode: 130 },
    { trustedEnd: false }, { evidence: 'capture' }, { commandCompleteness: 'first' }, { status: 'cancelled' }]) {
    expect(judge(check, { ...row, ...patch }).state).toBe('inconclusive');
  }
});

it('requires a fresh command and explicit selection before user confirmation', () => {
  const { current, apply } = fixture();
  current.observe({ ...row, sequence: 1 });
  expect(current.snapshot().candidates).toHaveLength(0);
  current.observe(row);
  expect(current.snapshot().results[0].state).toBe('pending');
  expect(() => apply({ expectedRevision: 1, confirm: true })).toThrow();
  expect(() => apply({ expectedRevision: 1, index: 0, commandId: 'other' })).toThrow();
  const result = apply({ expectedRevision: 1, index: 0, commandId: 'current' });
  expect(result.results[0].state).toBe('passed');
  expect(() => apply({ expectedRevision: 1, confirm: true })).toThrow();
  expect(apply({ expectedRevision: result.revision, confirm: true }).confirmed).toBe(true);
});

it('binds commands to the exact request, confirmed text and tool id', () => {
  const { session, current } = fixture();
  expect(() => current.authorize('a', 'other', 't')).toThrow();
  current.authorize('a', 'check', 't');
  expect(() => current.authorize('a', 'check', 'another')).toThrow();
  const execute = requestId => current.observe({ ...row, source: 'agent', tool: { topicId: 'chat', requestId, toolCallId: 't' } });
  execute('b');
  expect(current.snapshot().results[0].state).toBe('inconclusive');
  execute('a');
  expect(current.snapshot().results[0].state).toBe('passed');
  delete session.verification;
  expect(() => current.authorize('b', 'check', 't')).toThrow();
});

it('checks only complete text and finite standalone decimals', () => {
  function test(kind, output, text, op) { return judge({...check,kind,text,op},{...row,output}).state; }
  expect(test('contains','Service active','active')).toBe('passed');
  expect(test('notContains','Service active','ERROR')).toBe('passed');
  expect(test('notContains','','ERROR')).toBe('inconclusive');
  expect(test('notContains','ERROR','ERROR')).toBe('failed');
  expect(test('number','89.5','90','lt')).toBe('passed');
  expect(test('number','90','90','lt')).toBe('failed');
  for (const value of ['90%', '89\n90','NaN','1e+3','99999999999999999']) expect(test('number',value,'90','lt')).toBe('inconclusive');
});
it('does not reuse consumed verification slots on a new Pi request', () => {
  const {current} = fixture();
  current.authorize('req1','check','call');
  expect(() => current.authorize('req2','check','call')).toThrow();
});

it('does not silently retry an already sent subset after an interrupted verification', () => {
  const {session} = fixture();
  const target = {topicId:'chat',rootRequestId:'r'};
  const {id} = verification(session,{...target,action:'begin',checks:[check,{...check,command:'check2'}]});
  const v = session.verification;
  v.authorize('first','check','a');
  expect(()=>v.authorize('second','check','b')).toThrow();
  const read = () => verification(session,{...target,id,action:'read'});
  expect(read().results.map(r=>r.state)).toEqual(['inconclusive','pending']);
  verification(session,{...target,action:'begin',checks:[check]});
  expect(read).toThrow();
  expect(()=>v.authorize('second','check2','b')).toThrow();
});
