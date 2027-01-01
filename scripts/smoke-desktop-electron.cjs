// Exercise the packaged agent with a loopback-only provider, never real credentials.
const { app, safeStorage } = require('electron');
const { createServer } = require('node:http');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'desktopfairy smoke 中文 '));
app.setPath('userData', profile);
process.env.DF_AGENT_FS_BASE = profile;
const load = file => require(path.join(root, 'electron', file));

function checkWindows() {
  assert(safeStorage.isEncryptionAvailable());
  const { createSettingsStorage } = load('settingsStorage.cjs');
  const file = path.join(profile, 'da_settings.json');
  const settings = { providers: [{ apiKey: 'fixture-key' }], sshCredentials: [{ password: '测试密码' }] };
  createSettingsStorage().writeSettings(file, settings);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /fixture-key|测试密码/);
  assert.deepEqual(createSettingsStorage().readSettings(file), settings);

  const { allowedPath } = load('knowledge/vaultFiles.cjs');
  for (const name of ['aux.md', '文档/nul.md', 'note:stream.md', 'private./test.md']) assert(!allowedPath(name));
  assert(allowedPath('项目/笔记.md'));

  const native = path.join(root + '.unpacked', 'node_modules');
  assert(!fs.existsSync(path.join(root, 'node_modules/node-pty')));
  assert(!fs.existsSync(path.join(native, 'node-pty')));
  for (const binary of [
    'better-sqlite3/prebuilds/win32-x64.node',
    'selection-hook/prebuilds/win32-x64/selection-hook.node',
  ]) assert(fs.existsSync(path.join(native, binary)), binary);
}

async function run() {
  if (root.endsWith('.asar')) {
    assert.deepEqual(fs.readdirSync(root).sort(), ['dist', 'electron', 'node_modules', 'package.json']);
  }
  if (process.platform === 'win32') checkWindows();
  if (process.platform === 'darwin') assert(load('ocrService.cjs').isOcrAvailable(), 'macOS OCR');
  const { createPiAgentStream } = load('ai/piAgent.cjs');
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    function send(delta, reason) {
      const event = { id: 'smoke', object: 'chat.completion.chunk', created: 1, model: 'fixture',
        choices: [{ index: 0, delta, finish_reason: reason }] };
      res.write('data: ' + JSON.stringify(event) + '\n\n');
    }
    send({ role: 'assistant', content: 'Hello 桌面' }, null);
    send({}, 'stop');
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const topicId = 'desktop-smoke';
    const { stream } = await createPiAgentStream({
      topicId, messages: [{ role: 'user', content: 'hello' }],
      toolDefinitions: [], maxTurns: 2, systemPrompt: 'Say hello.',
      toolDeps: { topicId, requestId: 'smoke', context: 'local', sessionEnabledSkillIds: [] },
      apiConfig: { modelName: 'fixture', providerType: 'openai', apiKey: 'fixture',
        apiHost: 'http://127.0.0.1:' + server.address().port + '/v1' },
      signal: AbortSignal.timeout(30000),
    });
    let text = '';
    for await (const part of stream) {
      if (part.type === 'error') throw new Error(part.errorText);
      if (part.type === 'text-delta') text += part.delta;
    }
    assert.equal(text, 'Hello 桌面');
    const { piSessionPath } = load('ai/piChatPaths.cjs');
    assert.match(fs.readFileSync(piSessionPath(topicId), 'utf8'), /Hello 桌面/);
  } finally { server.close(); }
}

app.whenReady().then(run).then(() => {
  console.log('PASS desktop chat, streamed reply and persisted Pi session on', process.platform);
  app.exit(0);
}, error => {
  console.error(error);
  app.exit(1);
});
