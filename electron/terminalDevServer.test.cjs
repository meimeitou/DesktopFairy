const { serviceInfo, serviceAction } = require('./terminalDevServer.cjs');

function fixture() {
  const running = { commandId:'run', source:'user', evidence:'shell', command:'npm run dev -- --port 5321', output:'Local: http://localhost:5321/\n' };
  const rows = [{ commandId:'failure', source:'user', trustedEnd:true, status:'exited', exitCode:1,
    commandCompleteness:'complete', command:'npm run dev', output:'Error: Port 5320 is already in use' }];
  const session = {
    commandHistory:{ running, snapshot: () => ({ recent:rows }), get:id => rows.find(r=>r.commandId===id) },
    control:{ state: () => 'ready' },
  };
  return { session, rows, running };
}

it('limits the port suggestion to complete failed dev commands and the immediately following check', () => {
  const { session, rows } = fixture();
  const info = serviceInfo(session);
  expect(info).toMatchObject({ kind:'conflict', port:5320, alternative:'npm run dev -- --port 5321' });
  rows.unshift({...rows[0], commandId:'check', command:info.check, exitCode:0, output:'node 3488 dev 20u IPv4 0t0 TCP *:5320 (LISTEN)'});
  expect(serviceInfo(session)).toMatchObject({ kind:'listener', pid:'3488', process:'node' });
  rows[0].cwd = '/different';
  expect(serviceInfo(session)).toBeUndefined();
  rows.shift();
  for (const input of [{command:'npm run dev; echo bad'}, {output:'Port 65535 is already in use'}, {interactive:true}, {trustedEnd:false}]) {
    const saved = rows[0];
    rows[0] = { ...saved, ...input };
    expect(serviceInfo(session)).toBeUndefined();
    rows[0] = saved;
  }
});

it('checks the live command, destination and SSH tunnel, never falling back to the local machine', async () => {
  const { session, running } = fixture();
  session.control.state = () => 'running';
  const action = { commandId:running.commandId, action:'verify', port:5321 };
  expect(serviceInfo(session)).toMatchObject({kind:'running',port:5321});
  await expect(serviceAction(session, {...action, port:9000}, () => session)).rejects.toThrow();
  await expect(serviceAction(session, {...action, action:'stop'}, () => null)).rejects.toThrow();
  running.output = 'Local: http://example.org:5321/\n';
  expect(serviceInfo(session).kind).toBe('starting');
  running.output = 'Local: http://localhost:5321/\n';
  const targets = [];
  session.stream = {};
  session.conn = { forwardOut(from, local, host, port, done) {
    targets.push({host, port});
    setImmediate(() => done(new Error('tunnel unavailable')));
  }};
  await expect(serviceAction(session, action, () => session)).rejects.toThrow('tunnel unavailable');
  expect(targets).toEqual([{host:'127.0.0.1',port:5321}]);
});
