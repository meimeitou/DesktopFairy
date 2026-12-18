const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { generateKeyPairSync } = require('node:crypto');
const net = require('node:net');
const { Server } = require('ssh2');
const settings = require('./settingsSnapshot.cjs');
const { createSshHostVerifier } = require('./sshHostTrust.cjs');
const { configureSshHostVerifier, registerSshHandlers, getOwnedSession, resolveSshConnection, execOnSavedHost } = require('./sshService.cjs');

it.each([
  ['direct', 'password'],
  ['jump', 'password'],
  ['direct', 'keyboard-interactive'],
  ['jump', 'keyboard-interactive'],
])('uses rotated credentials for the next %s connection via %s', async (route, targetMethod) => {
  const previous = settings.getSnapshot();
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  const clients = new Set();
  const servers = [];
  const handlers = {};
  const event = { sender: { isDestroyed: () => false, send: () => {} } };
  registerSshHandlers({ ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; } } });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-trust-'));
  const trustFile = path.join(dir, 'fingerprints.json');
  const prompts = [];
  let approve = false;
  const confirmFingerprint = async (prompt) => { prompts.push(prompt); return approve; };
  configureSshHostVerifier(createSshHostVerifier(trustFile, confirmFingerprint));
  const authentications = [];
  let keyboardPrompt = 'Password: ';
  const keyboardAnswers = [];
  async function listen(password, configure, method = 'password') {
    const server = new Server({ hostKeys: [key] }, (client) => {
      clients.add(client);
      client.on('error', () => {});
      client.on('close', () => clients.delete(client));
      client.on('authentication', (ctx) => {
        authentications.push(server.address().port);
        if (ctx.method !== method) return ctx.reject([method]);
        if (method === 'keyboard-interactive') {
          ctx.prompt([{ prompt: keyboardPrompt, echo: false }], (answers) => {
            keyboardAnswers.push(answers[0]);
            if (answers[0] === password()) ctx.accept();
            else ctx.reject([method]);
          });
          return;
        }
        if (ctx.password === password()) ctx.accept();
        else ctx.reject([method]);
      });
      client.on('ready', () => configure(client));
    });
    servers.push(server);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    return server.address().port;
  }

  let targetPassword = 'target-before';
  let jumpPassword = 'jump-before';
  try {
    const targetPort = await listen(() => targetPassword, (client) => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acceptPty) => acceptPty());
        session.on('shell', (acceptShell) => acceptShell());
        session.on('exec', (acceptExec) => {
          const stream = acceptExec();
          stream.write('connected');
          stream.exit(0);
          stream.end();
        });
      });
    }, targetMethod);
    const jumpPort = route === 'jump' ? await listen(() => jumpPassword, (client) => {
      client.on('tcpip', (accept, reject, { destIP, destPort }) => {
        if (destIP !== '127.0.0.1' || destPort !== targetPort) return reject();
        const socket = net.connect(targetPort, '127.0.0.1');
        socket.once('error', () => socket.destroy());
        socket.once('connect', () => {
          const channel = accept();
          channel.pipe(socket).pipe(channel);
          channel.once('close', () => socket.destroy());
        });
      });
    }) : null;
    const host = {
      id: 'fixture-host', name: 'fixture', host: '127.0.0.1', port: targetPort, user: 'fixture', authMethod: 'password',
      credentialId: 'target',
      ...(jumpPort && { proxyJump: `fixture@127.0.0.1:${jumpPort}`, proxyJumpAuthMethod: 'password', proxyJumpCredentialId: 'jump' }),
    };
    const publishCredentials = () => settings.setSnapshot({
      sshHosts: [host],
      sshCredentials: [{ id: 'target', password: targetPassword }, { id: 'jump', password: jumpPassword }],
    });
    publishCredentials();
    const stale = { ...resolveSshConnection(settings.getSnapshot(), { hostId: host.id }).connectParams, savedHostId: host.id };
    const addresses = (jumpPort ? [jumpPort, targetPort] : [targetPort]).map((port) => `[127.0.0.1]:${port}`);
    const controller = new AbortController();
    configureSshHostVerifier(createSshHostVerifier(trustFile, async () => {
      controller.abort();
      return true;
    }));
    await expect(execOnSavedHost(stale, 'id', 3000, controller.signal)).rejects.toThrow('已取消');
    configureSshHostVerifier(createSshHostVerifier(trustFile, confirmFingerprint));
    await expect(execOnSavedHost(stale, 'id', 3000)).rejects.toThrow('未获信任');
    expect(prompts.map(({ address }) => address)).toEqual([addresses[0]]);
    expect(await handlers['ssh:test'](event, stale)).toMatchObject({ ok: false, error: expect.stringContaining('未获信任') });
    expect(authentications).toHaveLength(0);
    expect(fs.existsSync(trustFile)).toBe(false);
    prompts.length = 0;
    approve = true;
    await expect(execOnSavedHost(stale, 'id', 3000)).resolves.toMatchObject({ exitCode: 0, stdout: 'connected' });
    const original = await handlers['ssh:create'](event, stale);
    expect(prompts.map(({ address }) => address)).toEqual(addresses);
    expect(prompts.every(({ fingerprint }) => /^SHA256:[a-zA-Z0-9+/]{43}$/.test(fingerprint))).toBe(true);
    configureSshHostVerifier(createSshHostVerifier(trustFile, confirmFingerprint));
    expect(original).toMatchObject({ sessionId: expect.any(String) });

    targetPassword = 'target-after';
    jumpPassword = 'jump-after';
    publishCredentials();
    expect(await handlers['ssh:test'](event, { ...stale, savedHostId: undefined })).toMatchObject({ ok: false });
    expect(await handlers['ssh:test'](event, stale)).toEqual({ ok: true });
    const reconnected = await handlers['ssh:create'](event, { savedHostId: host.id, cols: 80, rows: 24 });
    expect(reconnected).toMatchObject({ sessionId: expect.any(String) });
    expect(getOwnedSession(original.sessionId, event.sender).savedHostId).toBe(host.id);

    const { connectParams } = resolveSshConnection(settings.getSnapshot(), { hostId: host.id });
    await expect(execOnSavedHost(connectParams, 'echo connected', 3000)).resolves.toMatchObject({ exitCode: 0, stdout: 'connected' });
    if (targetMethod === 'keyboard-interactive') {
      keyboardPrompt = 'Verification code:';
      expect(await handlers['ssh:test'](event, { savedHostId: host.id }))
        .toMatchObject({ ok: false, error: expect.stringContaining('SSH 认证失败') });
      expect(keyboardAnswers.at(-1)).toBe('');
    }
    expect(prompts).toHaveLength(addresses.length);
    const trusted = JSON.parse(fs.readFileSync(trustFile, 'utf8'));
    for (const [index, port] of (jumpPort ? [jumpPort, targetPort] : [targetPort]).entries()) {
      fs.writeFileSync(trustFile, JSON.stringify({ ...trusted, [addresses[index]]: 'SHA256:different' }));
      authentications.length = 0;
      expect(await handlers['ssh:test'](event, stale)).toMatchObject({
        ok: false,
        error: expect.stringContaining(`SSH 主机 ${addresses[index]} 的指纹已变化`),
      });
      await expect(execOnSavedHost(connectParams, 'id', 3000)).rejects.toThrow(`SSH 主机 ${addresses[index]} 的指纹已变化`);
      expect(authentications).not.toContain(port);
      expect(prompts).toHaveLength(addresses.length);
    }
    await handlers['ssh:kill'](event, reconnected);
    await handlers['ssh:kill'](event, original);
  } finally {
    for (const client of clients) client.end();
    for (const server of servers) server.close();
    settings.setSnapshot(previous);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
