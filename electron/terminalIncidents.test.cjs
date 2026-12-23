const { createIncidents } = require('./terminalIncidents.cjs');
function rows() {
  const incidents = createIncidents();
  let n = 0;
  function run(command, extra = {}, checking = false) {
    const sequence = ++n;
    incidents.observe({ sequence, commandId:String(n), source:'user', evidence:'shell', commandCompleteness:'complete',
      trustedEnd:true, status:'exited', command, exitCode:1, cwd:'/private', output:'permission denied',
      startedAt: n*1000, ...extra }, checking);
    return incidents.summary();
  }
  return run;
}
it('groups the same service but omits unrelated records and raw text', () => {
  const run = rows();
  run('systemctl status nginx');
  run('pwd',{exitCode:0});
  const value = run('nginx -t');
  expect(value.commandIds).toEqual(['1','3']);
  expect(value.category).toBe('权限不足');
  expect(JSON.stringify(value)).not.toMatch(/private|permission|nginx/);
  expect(run('nginx -t',{exitCode:0}).id).toBeUndefined();
});
it('keeps five references and removes aged records', () => {
  const run = rows();
  for (let i=0;i<9;i++) run('foo');
  expect(run('foo')).toMatchObject({ count:10, commandIds:['10'], anchorId:'10' });
  expect(run('foo',{startedAt:400000}).commandIds).toEqual(['11']);
});
it('does not treat arbitrary 503 output or known benign statuses as failures', () => {
  for (const patch of [{exitCode:0},{exitCode:130},{interactive:true},{trustedEnd:false},{source:'agent'}]) {
    expect(rows()('echo 503',{output:'503',...patch}).id).toBeUndefined();
  }
  expect(rows()('grep foo',{output:''}).id).toBeUndefined();
  expect(rows()('curl -s -w "%{http_code}" https://example.invalid',{output:'503',exitCode:0}).category).toContain('503');
  expect(rows()('foo',{},true).id).toBeUndefined();
});
it('does not link partial commands, other hosts or muted sessions', () => {
  const run = rows();
  run('foo');
  expect(run('foo',{commandCompleteness:'first'}).commandIds).toEqual(['2']);
  const other = createIncidents();
  other.action({action:'mute'});
  expect(other.summary()).toEqual({muted:true});
  other.action({action:'unmute'});
  expect(other.summary()).toEqual({muted:false});
});

it('removes a previous error even when the next command is different or not eligible', () => {
  for (const patch of [{exitCode:0},{exitCode:130},{source:'agent'},{interactive:true},{trustedEnd:false}]) {
    const run = rows();
    run('missing');
    expect(run('pwd',patch).id).toBeUndefined();
  }
});
it('never suggests other files just because a command or a directory matches', () => {
  const run = rows();
  run('cat notes.txt',{exitCode:0,output:'private'});
  expect(run('cat missing',{output:'no such file'}).commandIds).toEqual(['2']);
  expect(run('cat other',{output:'no such file'})).toMatchObject({count:1,commandIds:['3']});
});
it('only recommends unique checks of the same explicit service', () => {
  const run = rows();
  run('systemctl status nginx-exporter');
  run('systemctl status nginx',{exitCode:0});
  run('systemctl status nginx other');
  run('journalctl -u nginx.service -n 20 --no-pager');
  run('nginx -t');
  expect(run('nginx -t')).toMatchObject({anchorId:'6',commandIds:['2','4','6'],count:2});
});

it('expires old or truncated service evidence and limits suggestions to five distinct commands', () => {
  const run = rows();
  run('systemctl status nginx');
  expect(run('nginx -t',{startedAt:302000}).commandIds).toEqual(['2']);
  expect(run('journalctl -u nginx',{startedAt:303000,truncated:true}).commandIds).toEqual(['3']);
  for (let i=1;i<=6;i++) run('journalctl -u nginx -n '+i,{startedAt:304000+i});
  expect(run('nginx -t',{startedAt:305000}).commandIds).toEqual(['6','7','8','9','10']);
});
