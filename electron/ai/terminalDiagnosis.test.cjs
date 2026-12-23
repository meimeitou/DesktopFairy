const { claim, prepare, redact } = require('./terminalDiagnosis.cjs');
const { createTerminalCommandHistory } = require('../terminalCommandHistory.cjs');

it('claims only the requested command once, never a later result', () => {
  const session = { commandHistory: createTerminalCommandHistory() };
  const run = (cmd, code) => session.commandHistory.accept(`\x1b]633;E;${cmd}\x07\x1b]633;C\x07\x1b]633;D;${code}\x07`);
  run('false', 1);
  const { commandId } = session.commandHistory.snapshot().latest;
  run('another', 7);
  const job = prepare(session, { topicId: 'original', source: { kind: 'command', commandId } });
  expect(() => claim(session, 'other', job)).toThrow();
  const text = claim(session, 'original', job);
  expect(text).toContain('false');
  expect(text).not.toContain('another');
  expect(() => claim(session, 'original', job)).toThrow();
  expect(() => prepare(session, { topicId: 'original', source: { kind: 'command', commandId: 'missing' } })).toThrow();
});

it('expires references, blocks oversized snapshots and requires a review after redaction', () => {
  const session = {};
  const job = prepare(session, { topicId: 'a', source: { kind: 'screen', text: 'hello\npassword=SECRET\nremove' } });
  expect(job.preview).not.toContain('SECRET');
  expect(() => claim(session, 'a', job)).toThrow();
  expect(claim(session, 'a', { ...job, lines: [3] })).toContain('hello');
  const next = prepare(session, { topicId: 'a', source: { kind: 'selection', text: 'ok' } });
  session.pendingDiagnosis.expires = 0;
  expect(() => claim(session, 'a', next)).toThrow();
  expect(() => prepare(session, { topicId: 'a', source: { kind: 'screen', text: '界'.repeat(3000) } })).toThrow();
});

it('removes common credentials and private key fragments', () => {
  const data = 'Authorization: Bearer SECRET\nhttps://user:SECRET@test\n--password "SECRET VALUE"\napi_key=SECRET\n-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET';
  expect(redact(data)).not.toContain('SECRET');
});

it('freezes ordered, redacted groups and keeps existing drafts intact across previews', () => {
  const { stage, reserve } = require('./terminalDiagnosis.cjs');
  const session = { commandHistory: createTerminalCommandHistory() };
  const run = cmd => {
    session.commandHistory.accept('\x1b]633;E;' + cmd + '\x07\x1b]633;C\x07password=FAKE\nREMOVE\n' + '中🙂'.repeat(560) + '\x1b]633;D;0\x07');
    return session.commandHistory.snapshot().latest.commandId;
  };
  const original = prepare(session, { topicId: 'a', source: { kind: 'screen', text: 'keep' } });
  const ids = ['first','second','third','fourth','fifth'].map(run);
  const combine = commandIds => prepare(session, { topicId: 'a', source: { kind: 'commands', commandIds } });
  expect(() => combine([...ids,'extra'])).toThrow();
  expect(() => combine([ids[0], 'missing'])).toThrow();
  expect(combine([ids[0],ids[0]]).parts).toHaveLength(1);
  const preview = combine([...ids].reverse());
  expect(preview.parts.map(p => p.commandId)).toEqual(ids);
  expect(JSON.stringify(preview)).not.toMatch(/FAKE|�/);
  const freeze = selections => stage(session, { topicId: 'a', evidenceId: preview.evidenceId, selections });
  expect(() => freeze([{ partId: 'E1', lineIndexes: [99999] }])).toThrow();
  const staged = freeze(preview.parts.map(p => ({ partId: p.partId,
    lineIndexes: p.lines.flatMap((line, i) => line.includes('REMOVE') ? [] : [i]) })));
  expect(claim(session, 'a', original)).toContain('keep');
  for (let i = 0; i < 21; i++) run('expired');
  expect(reserve(session, 'a', staged).text).toContain('first');
  const text = claim(session, 'a', staged);
  expect(text).not.toMatch(/REMOVE|FAKE|expired/);
  expect(Buffer.byteLength(text.split('\n').at(-1))).toBeLessThanOrEqual(16384);
  expect(() => claim(session, 'a', staged)).toThrow();
});

it('keeps only selected lines and a separately numbered history reference when preparing suggestions', async () => {
  const {stage, reserve} = require('./terminalDiagnosis.cjs');
  const {createCase} = require('./diagnosisCase.cjs');
  const session = { commandHistory:createTerminalCommandHistory() };
  const input = prepare(session,{topicId:'topic',preview:true,source:{kind:'screen',text:'removed\nincluded'}});
  const selected = stage(session,{topicId:'topic',evidenceId:input.evidenceId,
    selections:[{partId:'E1',lineIndexes:[input.parts[0].lines.indexOf('included')]}],reference:'history'});
  const {evidence} = reserve(session,'topic',selected);
  const task = createCase(session,'topic','root','problem',evidence);
  const request = {kind:'checks',generationId:'g'};
  const preview = await task.generate({...request,action:'preview'});
  expect(preview.data.evidence.E1).toContain('included');
  expect(preview.data.evidence.H1).toContain('history');
  expect(JSON.stringify(preview.data)).not.toContain('removed');
  await task.generate({...request,action:'cancel'});
  await expect(task.generate({...request,action:'run',previewId:preview.previewId})).rejects.toThrow();
  expect(reserve(session,'topic',selected).evidence).toEqual(evidence);
});
