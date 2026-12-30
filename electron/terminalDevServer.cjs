const http = require('node:http');
const { stripVTControlCharacters } = require('node:util');

// Only recognize these exact launch forms. No command text, URL, or suggested
// port supplied by the renderer or a model is passed on to the network.
const launch = /^(npm run dev|pnpm (?:run )?dev|yarn dev|vite)(?:(?: --)? --port[ =](\d{1,5}))?$/;
const portNumber = n => n >= 1024 && n <= 65535 ? Number(n) : undefined;

function conflict(row) {
  if (!row?.trustedEnd || row.status !== 'exited' || !row.exitCode || row.source !== 'user' ||
      row.commandCompleteness !== 'complete' || row.interactive || row.truncated) return;
  const match = row.command.trim().match(launch);
  if (!match) return;
  const port = portNumber(row.output.match(/\bPort (\d{1,5}) is already in use\b/i)?.[1]);
  if (!port || port === 65535 || match[2] && Number(match[2]) !== port) return;
  return {
    kind: 'conflict', port, check: 'lsof -nP -iTCP:' + port + ' -sTCP:LISTEN',
    alternative: match[1] + (match[1] === 'npm run dev' ? ' --' : '') + ' --port ' + (port + 1),
  };
}

function serviceInfo(session) {
  if (session.capture) return;
  const history = session.commandHistory;
  const state = session.control.state();
  if (state === 'running') {
    const row = history.running;
    if (!row || row.source !== 'user' || row.interactive || row.evidence !== 'shell') return;
    const match = row.command.trim().match(launch);
    if (!match) return;
    const info = { commandId: row.commandId, kind: 'starting' };
    const output = stripVTControlCharacters(row.output);
    const port = portNumber(output.match(/\bLocal:\s+http:\/\/(?:localhost|127\.0\.0\.1):(\d{1,5})\/(?:\s|$)/)?.[1]);
    if (!port || (match[2] && Number(match[2]) !== port)) return info;
    return { ...info, kind: 'running', port };
  }
  if (state !== 'ready') return;
  const { recent } = history.snapshot(true);
  const latest = history.get(recent[0]?.commandId);
  const data = conflict(latest);
  if (data) return { ...data, commandId: latest.commandId };
  if (!latest?.trustedEnd || latest.exitCode !== 0 || latest.interactive || latest.source !== 'user' ||
      latest.commandCompleteness !== 'complete') return;
  const prior = history.get(recent[1]?.commandId);
  const original = conflict(prior);
  if (!original || latest.command.trim() !== original.check || prior.cwd !== latest.cwd) return;
  const listener = latest.output.split('\n').map(line => line.match(/^([\w.-]+)\s+(\d+)\s+.*:(\d+)\s+\(LISTEN\)\s*$/))
    .find(m => m && Number(m[3]) === original.port);
  if (listener) return { ...original, kind: 'listener', commandId: latest.commandId, process: listener[1], pid: listener[2] };
}

// HEAD on loopback only, with no cookies, redirection, shell input or response body.
// A failed SSH tunnel must never fall back to the desktop's network.
function probe(session, port) {
  return new Promise((resolve, reject) => {
    const host = '127.0.0.1';
    const options = { host, port, method: 'HEAD', path: '/', headers: { Connection: 'close' } };
    if (session.stream) {
      options.createConnection = (_, done) => {
        session.conn.forwardOut(host, 0, host, port, (error, socket) => {
          if (req.destroyed) { socket?.destroy(); return; }
          done(error, socket);
        });
      };
    }
    const req = http.request(options, res => {
      const status = res.statusCode;
      res.destroy();
      resolve(status);
    });
    const timer = setTimeout(() => {
      reject(new Error('验证超时'));
      req.destroy();
    }, 4000);
    req.once('error', reject);
    req.once('close', () => clearTimeout(timer));
    req.end();
  });
}

async function serviceAction(session, { action, commandId, port }, check) {
  const info = serviceInfo(session);
  if (action === 'inspect') return info?.commandId === commandId ? info : undefined;
  function validate() {
    const live = serviceInfo(session);
    if (check() !== session || live?.kind !== 'running' || live.commandId !== commandId || live.port !== port)
      throw Error('开发服务已变化，请重新确认');
  }
  validate();
  if (action === 'stop') {
    session.control.input('\x03');
    (session.stream || session.ptyProcess).write('\x03');
    return;
  }
  if (action !== 'verify') throw Error('未知验证操作');
  const status = await probe(session, port);
  validate();
  return { ...info, status };
}

module.exports = { serviceInfo, serviceAction };
