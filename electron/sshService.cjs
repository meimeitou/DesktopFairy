// SSH terminal session management using the ssh2 library.
// Each SSH session opens a remote shell with PTY allocation and pipes
// data bidirectionally between the renderer (xterm.js) and the SSH stream.
// Observe optional OSC markers without modifying remote configuration.
// ProxyJump 支持：若 SshHost.proxyJump 提供（格式 "[user@]host[:port]"），
// 先认证跳板机，再 forwardOut 到目标 host:port，
// 最终通过跳板机建立的 stream 连接目标。
const { Client } = require('ssh2');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomBytes } = require('crypto');
const sudoPasswords = require('./sudoPasswordCache.cjs');
const { createUtf8BoundaryMiddleware, toBuffer } = require('./utf8Boundary.cjs');

const sessions = new Map();

const terminal = require('./terminalSessionState.cjs');
const resources = require('./sshResources.cjs');

function isSshSessionBusy(sessionId) {
  const session = sessionId ? sessions.get(sessionId) : null;
  if (!session) return { busy: false };
  if (session.capture) return { busy: true, reason: 'agent' };
  if (session.commandRunning) return { busy: true, reason: 'command' };
  return { busy: false };
}

// 展开 ~/ 和 ~ 为 os.homedir()。~user/ 不处理（需要 passwd 查询）。
// 参考 tabby 第三方插件 tabby-ssh-keymap 的 ~ 展开做法。
function expandTilde(p) {
  if (typeof p !== 'string' || !p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

// 在 ~/.ssh/ 下扫描默认私钥文件，返回所有可读的 Buffer 数组。
// 对齐 tabby 的 PrivateKeyLocator 实现：扫描 ^id_[\w\d]+$ 模式的文件（不含 .pub）。
// auto 模式下用户未填 privateKeyPath 时调用，模拟系统 ssh 的默认行为。
function findDefaultPrivateKeys() {
  const sshDir = path.join(os.homedir(), '.ssh');
  let files;
  try {
    files = fs.readdirSync(sshDir);
  } catch {
    return [];
  }
  const results = [];
  for (const name of files) {
    if (!/^id_[\w\d]+$/.test(name)) continue;
    try {
      const full = path.join(sshDir, name);
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        results.push(fs.readFileSync(full));
      }
    } catch {
      // 不存在或不可读，继续
    }
  }
  return results;
}

// 解析 "[user@]host[:port]" → { username?, host, port } 或 null
function parseProxyJump(pj) {
  if (!pj || typeof pj !== 'string') return null;
  let s = pj.trim();
  if (!s) return null;
  let username;
  const atIdx = s.lastIndexOf('@');
  if (atIdx > 0) {
    username = s.slice(0, atIdx);
    s = s.slice(atIdx + 1);
  }
  let port;
  const colonIdx = s.lastIndexOf(':');
  if (colonIdx > 0) {
    const p = Number(s.slice(colonIdx + 1));
    if (Number.isFinite(p) && p > 0 && p < 65536) {
      port = p;
      s = s.slice(0, colonIdx);
    }
  }
  if (!s) return null;
  return { username, host: s, port: port || 22 };
}

// 把认证凭据注入到 connectConfig（不含 sock）。返回 { error? }。
// authMethod='auto' 时同时传入所有可用凭据（agent + privateKey + password），
// ssh2 会按服务端在 USERAUTH_FAILURE 里返回的 methods 列表依次尝试。
// 参考 tabby 的 Auto 认证模式。失败返回 { error }，成功返回 {}（cfg 原地修改）。
function applyAuth(cfg, { authMethod, password, privateKeyPath }) {
  const isAuto = authMethod === 'auto';

  // Agent
  if ((isAuto || authMethod === 'agent') && process.env.SSH_AUTH_SOCK) {
    cfg.agent = process.env.SSH_AUTH_SOCK;
  }

  // Private key
  if (isAuto || authMethod === 'privateKey') {
    if (privateKeyPath) {
      // 用户指定了路径
      const resolved = expandTilde(privateKeyPath);
      try {
        cfg.privateKey = fs.readFileSync(resolved);
      } catch (e) {
        // auto 模式下读不到不致命，继续尝试默认私钥；其他模式报错
        if (!isAuto) return { error: `无法读取私钥: ${e.message}` };
      }
    }
    // auto 模式下若还没拿到私钥，扫描 ~/.ssh/ 默认文件（对齐 tabby PrivateKeyLocator）
    // tabby 扫描 ^id_[\w\d]+$ 模式的所有文件；ssh2 只接受单个 privateKey，取第一个
    if (isAuto && !cfg.privateKey) {
      const defaultKeys = findDefaultPrivateKeys();
      if (defaultKeys.length > 0) cfg.privateKey = defaultKeys[0];
    }
  }

  // Password
  if ((isAuto ? password : authMethod === 'password') && password) {
    cfg.password = password;
    cfg.tryKeyboard = true;
  }

  return {};
}

// 由 SshHost 字段构造 ssh2 connectConfig（不含 sock）。失败返回 { error }。
function buildConnectConfig({ host, port, user, authMethod, password, privateKeyPath }) {
  const cfg = {
    host,
    port: port || 22,
    username: user,
    readyTimeout: 30000,
    keepaliveInterval: 5000,
  };
  const err = applyAuth(cfg, { authMethod, password, privateKeyPath });
  if (err.error) return err;
  return { config: cfg };
}

function attachPasswordPrompt(client, config) {
  if (!config.tryKeyboard) return;
  let answered = false;
  client.on('keyboard-interactive', (_name, _instructions, _language, prompts, finish) => {
    const [challenge] = prompts;
    // Only answer a single, hidden password prompt with the saved login password.
    if (!answered && prompts.length === 1 && challenge.echo === false
        && /^(?:password|密码|口令)\s*[:：]?$/i.test(challenge.prompt.trim())) {
      answered = true;
      finish([config.password]);
      return;
    }
    finish(prompts.map(() => ''));
  });
}

let verifyHost = async () => { throw new Error('SSH 主机指纹校验尚未初始化'); };

function configureSshHostVerifier(verifier) {
  verifyHost = verifier;
}

function connectVerified(client, config, isCurrent, onError, dial) {
  dial?.track(client);
  let active = true;
  let verificationError;
  client.once('close', () => { active = false; });
  client.on('error', (error) => {
    active = false;
    dial?.failed(verificationError ? 'trust' : failureKind(error));
    onError(verificationError || sshConnectionError(error));
  });
  attachPasswordPrompt(client, config);
  client.connect({
    ...config,
    hostVerifier(key, accept) {
      const isActive = () => active && isCurrent();
      void verifyHost({ host: config.host, port: config.port, key, isActive, automatic: dial?.automatic }).then(
        () => {
          if (dial) dial.keys = [...(dial.keys || []), require('node:crypto').createHash('sha256').update(key).digest('hex')];
          if (active) accept(isCurrent());
        },
        (error) => {
          verificationError = error.message;
          if (active) accept(false);
        },
      );
    },
  });
}

function sshConnectionError(error) {
  if (error.level === 'client-authentication') {
    return 'SSH 认证失败，请核对登录账号、绑定凭据和服务器允许的认证方式';
  }
  return error.message;
}

// 处理跳板：若有 proxyJump，先连跳板机（全套认证，缺省 auto），再 forwardOut 到目标，
// 返回 { conn, jumpConn? } 或 { error }。
// jumpAuth = { authMethod, password, privateKeyPath }；authMethod 缺省按 'auto' 处理，
// 与 ssh CLI 一致（agent + ~/.ssh 默认私钥 + 密码）。
function connectWithJump(connectConfig, proxyJump, jumpAuth = {}, isCurrent = () => true, dial) {
  const jump = parseProxyJump(proxyJump);
  if (!jump) {
    // 直连
    return new Promise((resolve) => {
      const conn = new Client();
      let settled = false;
      const done = (r) => { if (!settled) { settled = true; resolve(r); } };
      conn.on('ready', () => done({ conn }));
      connectVerified(conn, connectConfig, isCurrent, (error) => done({ error }), dial);
    });
  }
  // 跳板链：先连 jump，再 forwardOut 到目标 host:port
  return new Promise((resolve) => {
    const jumpConn = new Client();
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    const jumpConfig = {
      host: jump.host,
      port: jump.port,
      username: jump.username || connectConfig.username,
      readyTimeout: 30000,
      keepaliveInterval: 5000,
    };
    // 跳板机走全套认证（agent + privateKey + password），缺省 auto。
    // 旧版仅 agent，无法覆盖 key 在 ~/.ssh/ 但未 ssh-add 的常见场景。
    const authErr = applyAuth(jumpConfig, {
      authMethod: jumpAuth.authMethod || 'auto',
      password: jumpAuth.password,
      privateKeyPath: jumpAuth.privateKeyPath,
    });
    if (authErr.error) return resolve(authErr);
    jumpConn.on('ready', () => {
      const targetHost = connectConfig.host;
      const targetPort = connectConfig.port || 22;
      jumpConn.forwardOut('127.0.0.1', 0, targetHost, targetPort, (err, stream) => {
        if (err) {
          try { jumpConn.end(); } catch { /* already closed */ }
          return done({ error: `跳板转发失败: ${err.message}` });
        }
        if (!isCurrent()) { stream.destroy(); jumpConn.end(); return done({ error: '连接已取消' }); }
        // 用 stream 作为 sock 直连目标
        const targetConn = new Client();
        const targetCfg = { ...connectConfig, sock: stream };
        targetConn.on('ready', () => done({ conn: targetConn, jumpConn }));
        connectVerified(targetConn, targetCfg, isCurrent, (error) => {
          try { jumpConn.end(); } catch { /* already closed */ }
          done({ error: `目标连接失败: ${error}` });
        }, dial);
      });
    });
    connectVerified(jumpConn, jumpConfig, isCurrent, (error) => done({ error: `跳板连接失败: ${error}` }), dial);
  });
}

function resolveConnectionRequest(params) {
  if (!params?.savedHostId) return params || {};
  const { getSnapshot } = require('./settingsSnapshot.cjs');
  return resolveSshConnection(getSnapshot(), { hostId: params.savedHostId }).connectParams;
}

// Keep only the endpoint and last ID between attempts, never connection parameters.
const windows = new Map();
const observedWindows = new WeakSet();
function failureKind(error) {
  if (error?.level === 'client-authentication') return 'auth';
  if (error?.level === 'client-timeout' ||
      ['ECONNRESET','EPIPE','ETIMEDOUT','ENETDOWN','ENETUNREACH','EHOSTUNREACH','EAI_AGAIN','ECONNREFUSED'].includes(error?.code)) return 'network';
  return 'unknown';
}

function closeWindow(sender) {
  const slots = windows.get(sender);
  if (!slots) return;
  windows.delete(sender);
  for (const slot of slots.values()) {
    slot.pending?.cancel();
    slot.active?.finish('local-close');
  }
  slots.clear();
}

function windowSlots(sender) {
  if (!windows.has(sender)) {
    windows.set(sender, new Map());
    if (!observedWindows.has(sender)) {
      observedWindows.add(sender);
      sender.once?.('destroyed', () => closeWindow(sender));
    }
  }
  return windows.get(sender);
}

function startInteractive(sender, params, onDisconnected) {
  const { cols, rows, savedHostId, tabId, attemptId, previousSessionId, reason } = params;
  const automatic = reason === 'auto';
  const failure = (kind, error) => ({ kind, error, attemptId });
  const sessionId = 'ssh_' + require('node:crypto').randomUUID();
  const slots = windowSlots(sender);
  const key = tabId || sessionId;
  const slot = slots.get(key) || {};
  const prior = slot.previous;
  if (slot.active || slot.pending) return failure('busy','该标签已有连接或正在连接');
  if ((prior?.sessionId !== previousSessionId) || (automatic && prior?.kind !== 'network')) {
    return failure('target-changed','连接已变化，请重新选择主机');
  }
  let connectParams;
  try {
    connectParams = resolveConnectionRequest(params);
  } catch (error) { return failure('target-changed', error.message); }
  const { host, user, proxyJump, proxyJumpAuthMethod, proxyJumpPassword, proxyJumpPrivateKeyPath } = connectParams;
  if (!host || !user) return failure('target-changed', '缺少 host 或 user 参数');
  const { hostFingerprint } = require('./chatSessionService.cjs');
  const endpoint = hostFingerprint(connectParams);
  if (params.expectedFingerprint && params.expectedFingerprint !== endpoint) {
    return failure('target-changed','主机配置已变化，请重新关联');
  }
  if (prior && (prior.endpoint !== endpoint || prior.savedHostId !== savedHostId)) {
    return failure('target-changed','目标主机或跳板已变化，请重新选择主机');
  }
  const built = buildConnectConfig(connectParams);
  if (built.error) return failure('auth',built.error);
  const jumpAuth = {authMethod:proxyJumpAuthMethod, password:proxyJumpPassword, privateKeyPath:proxyJumpPrivateKeyPath};
  slots.set(key,slot);
  terminal.reserveTab(sender, tabId, sessionId);
  const promptToken = require('node:crypto').randomUUID();
  const clients = new Set();
  const current = () => slots.get(key) === slot && slot.pending === dial && !sender.isDestroyed?.();
  const safeSend = (channel, data) => {
    if (!sender.isDestroyed?.()) sender.send(channel, { ...data, attemptId });
  };
  function disconnect() {
    for (const client of clients) {
      try { client.destroy(); } catch { /* already closed */ }
    }
    clients.clear();
  }
  let session, timer, settle, kind, exitCode, exited = false;
  const ready = new Promise(resolve => { settle = resolve; });
  function fail(reason, message) {
    if (slot.pending !== dial) return;
    clearTimeout(timer);
    delete slot.pending;
    terminal.releaseTab(sender,tabId,sessionId);
    if (!prior) slots.delete(key);
    else if (reason !== 'network') prior.kind = reason;
    disconnect();
    settle(failure(reason,message));
  }
  function finish(reason) {
    if (!session || session !== slot.active) return;
    delete slot.active;
    sessions.delete(sessionId);
    const old = reason === 'local-close' || reason === 'remote-exit' || !tabId;
    require("./sftpEditorService.cjs").disconnect(session);
    resources.stop(session);
    const forwardDrafts = require('./sshForwardService.cjs').dispose(session);
    const transfers = require('./sftpTransferService.cjs').dispose(session);
    if (old) slots.delete(key);
    else slot.previous = { sessionId, attemptId, endpoint, savedHostId, kind:reason, transfers, forwardDrafts, keys:dial.keys };
    if (tabId) require('./sudoPasswordCache.cjs').clearTopic(`terminal:${tabId}`);
    terminal.disposeSession(session,onDisconnected);
    disconnect();
    if (reason !== 'local-close') safeSend('ssh:exit', { tabId, sessionId, kind:reason, exitCode });
  }
  function lost() {
    if (session) finish(exited ? 'remote-exit' : kind || 'unknown');
    else fail(kind || 'unknown','SSH 连接已关闭');
  }
  const dial = {
    attemptId, automatic,
    cancel: () => fail('local-close','已取消连接'),
    failed(value) {
      kind = value;
      if (session) lost();
    },
    track(client) {
      clients.add(client);
      client.once('close', lost);
    },
  };
  slot.pending = dial;
  timer = setTimeout(() => fail('network','SSH 连接超时'),automatic ? 30000 : 90000);
  timer.unref?.();
  connectWithJump(built.config, proxyJump, jumpAuth, current, dial).then(({conn,jumpConn,error}) => {
    if (!current()) return;
    if (error) return fail(kind || 'unknown',error);
    const shellOpts = {term:'xterm-256color', cols:cols || 80, rows:rows || 24};
    require('./sshShellStartup.cjs').openInteractiveShell(conn, shellOpts, (err, stream, sshStartup) => {
      if (!current()) { stream?.destroy(); return; }
      if (err) return fail(kind || 'unknown',err.message);
      try {
        if (savedHostId && hostFingerprint(resolveConnectionRequest(params)) !== endpoint)
          return fail('target-changed','主机设置已变化，请重新选择主机');
        session = { conn, stream, sender, promptToken, sshStartup, jumpConn, capture:null, commandRunning:false,
          editorIdentity:JSON.stringify([endpoint,dial.keys || sessionId]),
          savedHostId:savedHostId || null, savedHostFingerprint:savedHostId ? endpoint : null,
          remoteHost:host, remotePort:connectParams.port || 22, remoteUser:user, sessionId, tabId, attemptId, reconnected:!!prior || !!params.expectedFingerprint, finish };
        if (prior && dial.keys && JSON.stringify(dial.keys) === JSON.stringify(prior.keys)) {
          if (prior.transfers?.length) session.files = { jobs:prior.transfers, picks:new Map() };
          session.forwardDrafts = prior.forwardDrafts;
        }
        terminal.attachHistory(session, 'ssh', safeSend);
      } catch (e) { return fail('target-changed',e.message); }
      clearTimeout(timer);
      delete slot.pending;
      slot.active = session;
      sessions.set(sessionId,session);
      stream.once('exit', code => { exited = true; if (Number.isInteger(code)) exitCode = code; });
      stream.on('error', e => { kind = failureKind(e); lost(); });
      stream.once('close', lost);
      const attachUtf8 = readable => {
        const fixUtf8 = createUtf8BoundaryMiddleware();
        readable.on('data', data => {
          if (slot.active !== session) return;
          const complete = fixUtf8(toBuffer(data));
          if (!complete.length) return;
          const text = session.control.filterEcho(complete.toString('utf8'));
          if (!text) return;
          const frame = session.commandHistory.accept(text);
          if (frame.data || frame.boundaries) safeSend('ssh:output', { tabId, sessionId, ...frame });
        });
      };
      attachUtf8(stream);
      if (stream.stderr) attachUtf8(stream.stderr);
      settle({sessionId,attemptId});
    }, promptToken, params.cwd);
  }).catch(error => fail(kind || failureKind(error),error.message));
  return ready;
}

function registerSshHandlers({ ipcMain, onDisconnected }) {
  require('./sshForwardService.cjs').register(ipcMain, getOwnedSession);
  ipcMain.handle('ssh:create', (event, params) => startInteractive(event.sender, params || {}, onDisconnected));

  ipcMain.handle('ssh:input', (event, { sessionId, data }) => {
    const session = sessions.get(sessionId);
    if (session?.stream && session.sender === event.sender) {
      session.control.input(data);
      try { session.stream.write(data); } catch { /* dead */ }
    }
    return undefined;
  });

  ipcMain.handle('ssh:resources', ({ sender }, { sessionId, tabId, pause }) => {
    if (pause && !sessions.has(sessionId)) return;
    const session = getOwnedSession(sessionId, sender);
    terminal.assertTab(session, tabId);
    if (pause) return resources.stop(session);
    return resources.sample(session);
  });

  ipcMain.handle('ssh:resize', (event, { sessionId, cols, rows }) => {
    const session = sessions.get(sessionId);
    if (session?.stream && session.sender === event.sender) {
      try { session.stream.setWindow(rows, cols, 0, 0); } catch { /* dead */ }
    }
    return undefined;
  });

  ipcMain.handle('ssh:kill', ({sender}, {sessionId,tabId,attemptId,previousSessionId,forget,intent,epoch}) => {
    const slots = windows.get(sender);
    const slot = slots?.get(tabId);
    if (intent === 'reconnect') {
      const live = slot?.active;
      if (!live || live.sessionId !== sessionId || live.sender !== sender || live.disposed ||
          epoch !== (live.inputEpoch ?? 0) || epoch !== 0 || live.capture || live.commandRunning ||
          live.commandHistory.sequence || !['timeout','missing'].includes(live.control.startupIssue())) {
        throw new Error('终端状态已变化，已取消重新连接');
      }
      terminal.assertTab(live, tabId);
      if (live.savedHostId) {
        const params = resolveConnectionRequest({savedHostId: live.savedHostId});
        if (require('./chatSessionService.cjs').hostFingerprint(params) !== live.savedHostFingerprint) {
          throw new Error('目标主机或跳板已变化，请重新选择主机');
        }
      }
      live.finish('manual-reconnect');
      return;
    }
    if (sessionId) {
      const session = sessions.get(sessionId);
      if (session?.sender === sender) session.finish('local-close');
    } else if (attemptId && slot) {
      if (slot.pending?.attemptId === attemptId) slot.pending.cancel();
      else if (slot.active?.attemptId === attemptId) {
        slot.active.finish('local-close');
        if (!forget && slot.previous) slots.set(tabId,slot);
      }
    }
    if (forget && slot && !slot.active && !slot.pending &&
        (slot.previous?.sessionId === previousSessionId || slot.previous?.sessionId === sessionId ||
         slot.previous?.attemptId === attemptId)) slots.delete(tabId);
  });

  ipcMain.handle('ssh:busy', (_event, { sessionId }) => {
    const s = sessions.get(sessionId);
    const transferring = s?.sender === _event.sender && s.files?.jobs.some(j => require('./sftpTransferService.cjs').active(j.info));
    const forwarding = s?.sender === _event.sender ? require('./sshForwardService.cjs').activeCount(s) : 0;
    return { ok: true, transferring, forwarding, ...isSshSessionBusy(sessionId) };
  });

  // 测试连接：建立后立即断开，不分配 PTY。返回 { ok: true } 或 { ok: false, error }
  ipcMain.handle('ssh:test', async (_event, params) => {
    let connectParams;
    try {
      connectParams = resolveConnectionRequest(params);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    const { proxyJump, proxyJumpAuthMethod, proxyJumpPassword, proxyJumpPrivateKeyPath } = connectParams;
    const built = buildConnectConfig(connectParams);
    if (built.error) return { ok: false, error: built.error };
    const jumpAuth = proxyJump ? {
      authMethod: proxyJumpAuthMethod,
      password: proxyJumpPassword,
      privateKeyPath: proxyJumpPrivateKeyPath,
    } : undefined;
    const testResult = await connectWithJump(built.config, proxyJump, jumpAuth);
    if (testResult.error) return { ok: false, error: testResult.error };
    try { testResult.conn.end(); } catch { /* already closed */ }
    try { testResult.jumpConn?.end(); } catch { /* already closed */ }
    return { ok: true };
  });

  // 导入 SSH config 文件：files 为 Array<{ name, content }>
  // 返回 { hosts: SshHost[] }，去重由 renderer 处理。
  ipcMain.handle('ssh:import_configs', async (event, payload) => {
    const { parseSshConfig } = require('./sshConfigParser.cjs');
    const files = payload?.files;
    if (!Array.isArray(files)) return { hosts: [] };
    const all = [];
    for (const f of files) {
      if (!f || typeof f.content !== 'string' || !f.content) continue;
      // 默认用文件路径作分组名，便于多文件导入时区分来源
      const group = (f.path || f.name || '').trim() || undefined;
      const hosts = parseSshConfig(f.content, group);
      all.push(...hosts);
    }
    return { hosts: all };
  });
}

function killAllSshSessions() {
  for (const sender of windows.keys()) closeWindow(sender);
}

function stopSshActiveCapture(sessionId) {
  return terminal.interrupt(sessions.get(sessionId));
}

function runCommandInSshSession(sessionId, command, timeout, signal, _requireIdle, guard, toolCallId, control) {
  return terminal.runCommand(sessions.get(sessionId), command, timeout, signal, guard, toolCallId, control);
}

// 一次性连接的公共骨架：buildConnectConfig + 跳板认证 + 整体 deadline/abort +
// 迟到连接回收。keepDeadline=false 时 deadline 只覆盖连接阶段（exec 语义，fn 自管
// 执行期限）；true 时 deadline 覆盖 fn 全程（SFTP 语义，abort 可中断传输中的操作）。
// fn 返回后统一回收 conn/jumpConn，两条路径共享同一份资源生命周期规则。
async function withOneShotConnection(connectParams, { timeoutMs = 30_000, signal, keepDeadline = true, timeoutLabel }, fn) {
  const built = buildConnectConfig({
    host: connectParams?.host,
    port: connectParams?.port,
    user: connectParams?.user,
    authMethod: connectParams?.authMethod,
    password: connectParams?.password,
    privateKeyPath: connectParams?.privateKeyPath,
  });
  if (built.error) throw new Error(built.error);
  const jumpAuth = {
    authMethod: connectParams?.proxyJumpAuthMethod || 'auto',
    password: connectParams?.proxyJumpPassword,
    privateKeyPath: connectParams?.proxyJumpPrivateKeyPath,
  };
  const jumpRef = { conn: null, jumpConn: null };
  let overallSettled = false;
  let overallReject = null;
  const overallTimeout = new Promise((_resolve, rej) => { overallReject = rej; });
  const settleOverall = (message) => {
    if (overallSettled) return;
    overallSettled = true;
    try { jumpRef.conn?.end(); } catch { /* already closed */ }
    try { jumpRef.jumpConn?.end(); } catch { /* already closed */ }
    overallReject(new Error(message));
  };
  const overallTimer = setTimeout(
    () => settleOverall(`${timeoutLabel || 'SSH 操作'}超时（${Math.round(timeoutMs / 1000)}s，含连接阶段）`),
    timeoutMs,
  );
  const onOverallAbort = () => {
    clearTimeout(overallTimer);
    settleOverall('SSH 命令已取消');
  };
  if (signal?.aborted) {
    clearTimeout(overallTimer);
    throw new Error('SSH 命令已取消');
  }
  signal?.addEventListener('abort', onOverallAbort, { once: true });
  const clearOverall = () => {
    clearTimeout(overallTimer);
    signal?.removeEventListener('abort', onOverallAbort);
  };

  const connectPromise = connectWithJump(built.config, connectParams?.proxyJump, jumpAuth, () => !overallSettled);
  // The tracked chain marks a consumed connection FIRST; the recycle handler
  // is registered after it, so on the normal path it observes consumed=true.
  // A late success after timeout (overallSettled) is still recycled.
  let consumed = false;
  const trackedConnect = connectPromise.then((r) => { consumed = true; return r; });
  trackedConnect.then((result) => {
    if (consumed && !overallSettled) return;
    try { result?.conn?.end(); } catch { /* already closed */ }
    try { result?.jumpConn?.end(); } catch { /* already closed */ }
  }).catch(() => {});
  let connected;
  try {
    connected = await Promise.race([trackedConnect, overallTimeout]);
  } catch (e) {
    clearOverall();
    throw e;
  }
  const { conn, jumpConn, error } = connected;
  if (error) {
    clearOverall();
    throw new Error(error);
  }
  jumpRef.conn = conn;
  jumpRef.jumpConn = jumpConn;
  if (!keepDeadline) clearOverall();
  try {
    return await fn(conn, jumpConn, keepDeadline ? overallTimeout : null);
  } finally {
    clearOverall();
    try { conn.end(); } catch { /* already closed */ }
    if (jumpConn) { try { jumpConn.end(); } catch { /* already closed */ } }
  }
}

// 一次性 SSH 命令执行（ssh_exec 工具）：不复用会话 Map，连接 → exec → 断开。
// connectParams 形如 ssh:create 入参；返回 { stdout, stderr, exitCode } 或 reject。
async function execOnSavedHost(connectParams, command, timeoutMs = 30_000, signal, { sudo = false, sudoCache = {}, onPasswordPrompt } = {}) {
  return withOneShotConnection(connectParams, { timeoutMs, signal, keepDeadline: false, timeoutLabel: 'SSH 命令执行' }, (conn, jumpConn) =>
    new Promise((resolve, reject) => {
    // 输出缓冲上限（对齐 toolBash 的 50 KiB outputCap）：超过后保留头部并停止累积，
    // 防止失控远程命令（yes / cat /dev/zero）耗尽主进程内存。截断标记随结果返回。
    const MAX_EXEC_BUFFER = 50 * 1024;
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let settled = false;
    let timer = null;
    const nonce = randomBytes(24).toString('hex');
    const promptMarker = `__DF_SUDO_PROMPT_${nonce}__`;
    const startMarker = `__DF_SUDO_START_${nonce}__`;
    let protocolBuffer = '';
    let sudoStarted = false;
    let promptAsking = false;
    let attempts = 0;
    let lastPassword = null;
    let passwordFromCache = false;
    const inputController = new AbortController();
    const cacheArgs = [sudoCache.topicId, sudoCache.hostId, connectParams];
    const append = (buf, chunk) => {
      if (buf.length >= MAX_EXEC_BUFFER) {
        truncated = true;
        return buf;
      }
      if (buf.length + chunk.length > MAX_EXEC_BUFFER) {
        truncated = true;
        return buf + chunk.slice(0, MAX_EXEC_BUFFER - buf.length);
      }
      return buf + chunk;
    };
    const partial = () =>
      stdout + (stderr ? '\n' + stderr : '') + (truncated ? '\n…[输出超限被截断]' : '');
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      inputController.abort();
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      try { conn.end(); } catch { /* already closed */ }
      if (jumpConn) { try { jumpConn.end(); } catch { /* already closed */ } }
      fn(value);
    };
    const onAbort = () => finish(reject, new Error('SSH 命令已取消'));

    if (signal?.aborted) return finish(reject, new Error('SSH 命令已取消'));
    signal?.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      const partialOut = partial();
      finish(reject, new Error(
        `SSH 命令执行超时（${Math.round(timeoutMs / 1000)}s）` +
        (partialOut ? `\n\n已捕获的部分输出：\n${partialOut}` : '')
      ));
    }, timeoutMs);

    const armTimer = () => {
      if (settled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => finish(reject, new Error(
        `SSH 命令执行超时（${Math.round(timeoutMs / 1000)}s）` +
        (partial() ? `\n\n已捕获的部分输出：\n${partial()}` : '')
      )), timeoutMs);
    };
    const handlePrompt = async (stream) => {
      if (settled || sudoStarted || promptAsking) return;
      promptAsking = true;
      if (attempts > 0) sudoPasswords.remove(...cacheArgs);
      if (attempts >= 3) {
        finish(reject, new Error('sudo 密码认证失败，已达到三次尝试上限'));
        return;
      }
      try {
        let password = attempts === 0 ? sudoPasswords.get(...cacheArgs) : null;
        passwordFromCache = password != null;
        if (password == null) {
          if (timer) clearTimeout(timer);
          password = await onPasswordPrompt?.(inputController.signal, attempts);
          if (settled) return;
          if (typeof password !== 'string' || !password.length) {
            finish(reject, new Error('已取消 sudo 密码输入'));
            return;
          }
        }
        if (/[\r\n\0]/.test(password)) {
          finish(reject, new Error('sudo 密码不能包含换行或 NUL 字符'));
          return;
        }
        attempts++;
        lastPassword = password;
        stream.write(password + '\n');
        armTimer();
      } catch (error) {
        finish(reject, new Error(`sudo 密码输入失败：${String(error?.message || error)}`));
      } finally {
        promptAsking = false;
      }
    };
    // Only sudo's stderr is scanned before the controlled wrapper announces start.
    // Keep a rolling suffix so marker detection survives arbitrary SSH chunking.
    const consumeSudoStderr = (stream, chunk) => {
      if (sudoStarted) { stderr = append(stderr, chunk); return; }
      protocolBuffer += chunk;
      while (!sudoStarted) {
        const pi = protocolBuffer.indexOf(promptMarker);
        const si = protocolBuffer.indexOf(startMarker);
        const index = pi < 0 ? si : si < 0 ? pi : Math.min(pi, si);
        if (index < 0) {
          const keep = Math.max(promptMarker.length, startMarker.length) - 1;
          if (protocolBuffer.length > keep) {
            stderr = append(stderr, protocolBuffer.slice(0, -keep));
            protocolBuffer = protocolBuffer.slice(-keep);
          }
          return;
        }
        stderr = append(stderr, protocolBuffer.slice(0, index));
        const isStart = index === si;
        protocolBuffer = protocolBuffer.slice(index + (isStart ? startMarker.length : promptMarker.length));
        if (isStart) {
          sudoStarted = true;
          if (lastPassword != null && !passwordFromCache) sudoPasswords.put(...cacheArgs, lastPassword);
          lastPassword = null;
          stderr = append(stderr, protocolBuffer);
          protocolBuffer = '';
        } else {
          void handlePrompt(stream);
        }
      }
    };

    conn.on('error', (e) => finish(reject, new Error(String(e?.message || e))));
    const wrappedCommand = sudo
      ? `sudo -S -p ${shellQuote(promptMarker)} -- sh -c ${shellQuote(`printf %s ${shellQuote(startMarker)} >&2; exec </dev/null; ${command}`)}`
      : command;
    conn.exec(wrappedCommand, (err, stream) => {
      if (err) return finish(reject, new Error(String(err?.message || err)));
      stream.on('data', (d) => { stdout = append(stdout, d.toString()); });
      stream.stderr.on('data', (d) => {
        if (sudo) consumeSudoStderr(stream, d.toString());
        else stderr = append(stderr, d.toString());
      });
      // 远端未传 exit status（被信号杀死/通道异常）时 code 为 null —— 用 -1 标记未知，
      // 与 runCommandInSshSession / toolBash 的异常退出约定一致，不伪装成成功（0）。
      stream.on('close', (code) => {
        if (protocolBuffer) stderr = append(stderr, protocolBuffer);
        if (sudo && !sudoStarted && attempts > 0) sudoPasswords.remove(...cacheArgs);
        finish(resolve, {
        stdout,
        stderr,
        exitCode: code == null ? -1 : code,
        truncated,
      });
       });
    });
  }));
}

/** Single-quote shell escaping for `cd '<path>'` prefixes. */
function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/**
 * Resolve a saved host (by id first, then exact name) from settings into
 * connectParams for execOnSavedHost/withSftp. Mirrors renderer resolveCred:
 * credentialId → sshCredentials, legacy inline fields as fallback.
 */
function resolveSshConnection(settings, { hostId, hostName, passwordOverride } = {}) {
  const hosts = Array.isArray(settings?.sshHosts) ? settings.sshHosts : [];
  let target = null;
  if (hostId) {
    target = hosts.find((h) => h && h.id === hostId) || null;
    if (!target) {
      throw new Error(`未找到 id 为 "${hostId}" 的已保存主机`);
    }
  } else if (hostName) {
    const matches = hosts.filter((h) => h && h.name === hostName);
    const describe = (h) => `${h.name} (${h.user || '?'}@${h.host || '?'}:${h.port || 22})`;
    if (matches.length === 0) {
      throw new Error(
        hosts.length === 0
          ? '暂无已保存的 SSH 主机，请先在终端设置中添加'
          : `未找到名为 "${hostName}" 的已保存主机。可用主机：${hosts.map(describe).join('; ')}`,
      );
    }
    if (matches.length > 1) {
      throw new Error(`主机名 "${hostName}" 不唯一，请让用户确认目标：${matches.map(describe).join('; ')}`);
    }
    target = matches[0];
  } else {
    throw new Error('hostId 或 hostName 至少提供一个');
  }

  const creds = Array.isArray(settings?.sshCredentials) ? settings.sshCredentials : [];
  const cred = creds.find((c) => c && c.id === target.credentialId);
  const password = passwordOverride ?? cred?.password ?? target.password;
  const privateKeyPath = cred?.privateKeyPath ?? target.privateKeyPath;
  if (target.authMethod !== 'auto' && target.authMethod !== 'agent' && !password && !privateKeyPath) {
    const err = new Error(`主机 "${target.name}" 缺少可用凭据`);
    err.code = 'SSH_MISSING_CREDENTIAL';
    err.hostId = target.id;
    throw err;
  }
  const jumpCred = creds.find((c) => c && c.id === target.proxyJumpCredentialId);
  return {
    hostId: target.id,
    hostName: target.name,
    connectParams: {
      host: target.host,
      port: target.port,
      user: target.user,
      authMethod: target.authMethod,
      password,
      privateKeyPath,
      proxyJump: target.proxyJump,
      proxyJumpAuthMethod: target.proxyJumpAuthMethod || 'auto',
      proxyJumpPassword: jumpCred?.password ?? target.proxyJumpPassword,
      proxyJumpPrivateKeyPath: jumpCred?.privateKeyPath ?? target.proxyJumpPrivateKeyPath,
    },
  };
}

/**
 * One-shot SFTP session (ssh_read/glob/grep/write/edit): connect → sftp → fn → disconnect.
 * Shares withOneShotConnection with execOnSavedHost; the deadline stays armed
 * through transfers so abort can tear the connection mid-read/write.
 */
async function withSftp(connectParams, fn, { timeoutMs = 30_000, signal } = {}) {
  return withOneShotConnection(connectParams, { timeoutMs, signal, keepDeadline: true, timeoutLabel: 'SSH SFTP 操作' }, async (conn, _jumpConn, overallTimeout) => {
    const sftp = await Promise.race([
      new Promise((resolve, reject) => {
        conn.sftp((err, sftpSession) => {
          if (err) reject(new Error(`远端不支持 SFTP（${String(err?.message || err)}），文件工具不可用；命令仍可用 ssh_exec`));
          else resolve(sftpSession);
        });
      }),
      overallTimeout,
    ]);
    try {
      return await Promise.race([fn(sftp), overallTimeout]);
    } finally {
      try { sftp.end(); } catch { /* already closed */ }
    }
  });
}

function getOwnedSession(sessionId, sender) {
  const session = sessions.get(sessionId);
  if (!session || session.sender !== sender || sender.isDestroyed?.()) throw new Error('SSH 终端会话不可用或不属于当前窗口');
  return session;
}

module.exports = {
  failureKind,
  configureSshHostVerifier,
  registerSshHandlers,
  getOwnedSession,
  killAllSshSessions,
  killSshSessionsForSender: closeWindow,
  runCommandInSshSession,
  stopSshActiveCapture,
  isSshSessionBusy,
  execOnSavedHost,
  shellQuote,
  resolveSshConnection,
  withSftp,
};
