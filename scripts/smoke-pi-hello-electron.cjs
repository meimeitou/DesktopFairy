// Run with Electron 45: scripts/smoke-pi-hello-electron.cjs [path/to/app.asar]
const assert = require('node:assert/strict');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, lstatSync, statSync, symlinkSync, writeFileSync } = require('node:fs');
const { serveSftp } = require('./fixtures/sftp.cjs');
const { createServer } = require('node:http');
const { execFileSync } = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { app, BrowserWindow, ipcMain } = require('electron');

const codeRoot = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const marketplaceOnly = process.env.DESKTOPFAIRY_SKILLS_SDK_ONLY === '1';
const realProvider = process.env.DESKTOPFAIRY_PI_REAL_MODEL === '1' ? getConfiguredProvider() : undefined;
const systemTemp = os.tmpdir();
const scratch = mkdtempSync(path.join(systemTemp, 'desktopfairy-pi-smoke-'));
app.setPath('userData', scratch);
process.env.TMPDIR = scratch;
const requests = [];
const sshCommands = [];
let injectedOverflow = false;
const fixtureHome = path.join(scratch, 'profile-home');
const skillRoot = path.join(fixtureHome, '.agents', 'skills');
const skillPath = (id) => path.join(skillRoot, id, 'SKILL.md');
const nativeCases = {
  'local-write-approve': { name: 'write', args: { path: 'native/note.txt', content: 'first\nneedle\n' }, expected: /Successfully wrote/, approval: true },
  'local-write-deny': { name: 'write', args: { path: 'native/denied.txt', content: 'denied' }, expected: /denied/i, approval: true, denied: true },
  'local-write-cancel': { name: 'write', args: { path: 'native/cancelled.txt', content: 'cancelled' }, expected: /取消/, approval: true, cancel: true },
  'local-edit-approve': { name: 'edit', args: { path: 'native/note.txt', edits: [{ oldText: 'first', newText: 'edited' }] }, expected: /Successfully replaced/, approval: true },
  'local-read': { name: 'read', args: { path: 'native/note.txt', limit: 1 }, expected: /edited/ },
  'local-find': { name: 'find', args: { path: 'native', pattern: '*.txt' }, expected: /note\.txt/ },
  'local-grep': { name: 'grep', args: { path: 'native', pattern: 'needle' }, expected: /note\.txt.*needle/ },
  'local-skill-catalog': { name: 'read', args: { path: skillPath('smoke-active') }, expected: /Native Pi skill instructions/ },
  'local-skill-selected': { name: 'read', args: { path: skillPath('smoke-active') }, expected: /Native Pi skill instructions/ },
  'local-skill-after-selection': { name: 'read', args: { path: skillPath('smoke-active') }, expected: /Native Pi skill instructions/ },
  'local-ls': { name: 'ls', args: { path: 'native' }, expected: /note\.txt/ },
  'local-bash-approve': { name: 'bash', args: { command: 'test -f native/note.txt && printf "%s" "$DF_NATIVE_FIXTURE"' }, expected: /native-shell-ok/, approval: true },
  'local-bash-cancel-running': { name: 'bash', args: { command: 'sleep 2; printf late > native/late.txt' }, expected: /取消/, approval: true, cancelRunning: true },
  'local-protected-approve': { name: 'write', args: { path: 'protected/do-not-write.txt', content: 'no' }, expected: /应用数据目录/, approval: true, error: true },
};
const marketplaceRepo = 'desktopfairy-fixture/skills';
const marketplaceSkill = 'marketplace-fixture';
const marketplaceCases = {
  'marketplace-search': {
    name: 'Skills', args: { action: 'search', query: 'fixture' }, status: 'done',
    expected: /desktopfairy-fixture\/skills@marketplace-fixture/,
  },
  'marketplace-install-deny': {
    name: 'Skills', args: { action: 'install', identifier: marketplaceRepo + '@' + marketplaceSkill },
    approval: true, status: 'denied', expected: /denied|拒绝/i,
  },
  'marketplace-install-approve': {
    name: 'Skills', args: { action: 'install', identifier: marketplaceRepo + '@' + marketplaceSkill },
    approval: true, status: 'done', expected: /Skill installed/,
  },
};

function prepareMarketplaceFixture(port) {
  const repo = path.join(scratch, 'marketplace-repo');
  mkdirSync(repo);
  const skillContents = '---\nname: marketplace-fixture\ndescription: Local marketplace SDK fixture\n---\nMarketplace fixture instructions';
  const requested = path.join(repo, 'skills', marketplaceSkill);
  const sibling = path.join(repo, 'skills', 'marketplace-unselected');
  mkdirSync(requested, { recursive: true });
  mkdirSync(sibling, { recursive: true });
  writeFileSync(path.join(requested, 'SKILL.md'), skillContents);
  writeFileSync(path.join(sibling, 'SKILL.md'), '---\nname: marketplace-unselected\ndescription: Different skill in the same repo\n---\nAdditional fixture');
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '--quiet');
  git('add', 'skills');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Skill fixture');
  process.env.GIT_CONFIG_GLOBAL = path.join(scratch, 'marketplace-git-config');
  git('config', '--global', 'url.' + repo + '.insteadOf', 'https://github.com/' + marketplaceRepo + '.git');
  process.env.SKILLS_API_URL = 'http://127.0.0.1:' + port + '/fixture-skills';
  const fetch = globalThis.fetch;
  globalThis.fetch = (input, options) => {
    if (String(input).startsWith('https://api.github.com/repos/' + marketplaceRepo)) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return fetch(input, options);
  };
  return skillContents;
}
const replacementCases = {
  'web-search': { name: 'WebSearch', args: { query: 'DesktopFairy package verification' }, expected: /Pi website/ },
  'web-fetch-blocked': { name: 'WebFetch', args: { url: 'http://127.0.0.1:1' }, expected: /Blocked internal address/, error: true },
  'todo-add': { name: 'todo', args: { action: 'add', text: 'Inspect the package' }, expected: /Added todo #1/ },
  'todo-toggle': { name: 'todo', args: { action: 'toggle', id: 1 }, expected: /Todo #1 completed/ },
  'todo-list': { name: 'todo', args: { action: 'list' }, expected: /\[x\] #1: Inspect the package/ },
};
const resultTopic = 'legacy:pi-smoke-result-tools';
if (process.env.DESKTOPFAIRY_PI_PUBLIC_WEB === '1') {
  replacementCases['web-fetch-public'] = {
    name: 'WebFetch',
    args: { url: 'https://example.com', prompt: 'documentation examples' },
    expected: /"passages":\[.*documentation examples/i,
  };
}
const mcpCases = {
  'mcp-stdio-first-approve': { topic: 'stdio-state', name: 'mcp__fixture_stdio__echo', args: { text: 'count' }, expected: /stdio:1/ },
  'mcp-stdio-second-approve': { topic: 'stdio-state', name: 'mcp__fixture_stdio__echo', args: { text: 'count' }, expected: /stdio:2/ },
  'mcp-stdio-other-approve': { topic: 'stdio-other', name: 'mcp__fixture_stdio__echo', args: { text: 'count' }, expected: /stdio:1/ },
  'mcp-stdio-after-delete-approve': { topic: 'stdio-state', name: 'mcp__fixture_stdio__echo', args: { text: 'count' }, expected: /stdio:1/ },
  'mcp-stdio-approve': { name: 'mcp__fixture_stdio__echo', args: { text: 'stdio' }, expected: /stdio:stdio/ },
  'mcp-http-approve': { name: 'mcp__fixture_http__echo', args: { text: 'http' }, expected: /http:http/ },
  'mcp-http-deny': { name: 'mcp__fixture_http__echo', args: { text: 'denied' }, expected: /拒绝/, denied: true },
  'mcp-http-abort': { name: 'mcp__fixture_http__echo', args: { text: 'aborted' }, abort: true },
  'mcp-http-cancel-running': { topic: 'http-state', name: 'mcp__fixture_http__echo', args: { text: 'slow' }, expected: /取消/, error: true },
  'mcp-http-after-cancel-approve': { topic: 'http-state', name: 'mcp__fixture_http__echo', args: { text: 'after-cancel' }, expected: /http:after-cancel/ },
  'mcp-http-new-credential-approve': { topic: 'http-state', name: 'mcp__fixture_http__echo', args: { text: 'new-credential' }, expected: /http:new-credential/ },
  'mcp-http-edit-stale': { name: 'mcp__fixture_http__echo', args: { text: 'edited' }, expected: /停用或配置已变化/, error: true },
  'mcp-http-stale': { name: 'mcp__fixture_http__echo', args: { text: 'stale' }, expected: /停用或配置已变化/, error: true },
};
const playwrightCli = process.env.DESKTOPFAIRY_PLAYWRIGHT_MCP_CLI;
const mcpCalls = [];
const httpSessions = new Map();
const httpSessionsByCall = new Map();
const endedHttpSessions = new Set();
let mcpCancelled = false;

function fixtureMcpReply(message, label) {
  if (message.id === undefined) return undefined;
  const reply = { jsonrpc: '2.0', id: message.id };
  switch (message.method) {
    case 'initialize':
      return { ...reply, result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} }, serverInfo: { name: label, version: '1' },
      } };
    case 'tools/list':
      return { ...reply, result: { tools: ['echo', 'disabled'].map(name => ({
        name, description: 'Echo the supplied fixture text',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      })) } };
    case 'tools/call':
      return { ...reply, result: { content: [{ type: 'text', text: label + ':' + message.params.arguments.text }] } };
    default:
      return { ...reply, result: {} };
  }
}

const sftpCases = {
  'ssh-file-write-approve': { name: 'ssh_write', args: { path: 'nested/settings.txt', content: '1: keep\nneedle\nend\n' }, expected: /Successfully wrote.*workspace\/nested\/settings.txt/, approval: true },
  'ssh-file-edit-approve': { name: 'ssh_edit', args: { path: 'nested/settings.txt', edits: [{ oldText: 'needle', newText: 'updated' }] }, expected: /Successfully replaced/, approval: true },
  'ssh-file-link-edit-approve': { name: 'ssh_edit', args: { path: 'link.txt', edits: [{ oldText: 'original', newText: 'edited through link' }] }, expected: /Successfully replaced/, approval: true },
  'ssh-file-read': { name: 'ssh_read', args: { path: 'nested/settings.txt', offset: 2, limit: 1 }, expected: /updated/ },
  'ssh-file-skill-catalog': { name: 'Skills', args: { action: 'load', skill: skillPath('smoke-active') }, expected: /Native Pi skill instructions/ },
  'ssh-file-dir': { name: 'ssh_read', args: { path: '.' }, expected: /nested\// },
  'ssh-file-find': { name: 'ssh_glob', args: { path: 'nested', pattern: '*.txt' }, expected: /\/workspace\/nested\/settings\.txt/ },
  'ssh-file-find-inline': { name: 'ssh_glob', args: { path: 'nested/*.txt' }, expected: /\/workspace\/nested\/settings\.txt/ },
  'ssh-file-find-hidden': { name: 'ssh_glob', args: { path: 'nested', pattern: '*.txt', hidden: true }, expected: /\.hidden\.txt/ },
  'ssh-file-grep': { name: 'ssh_grep', args: { path: 'nested', pattern: 'UPDATED', case: false }, expected: /\/workspace\/nested\/settings\.txt:2: updated/ },
  'ssh-file-grep-literal': { name: 'ssh_grep', args: { path: 'pages', pattern: 'needle(21)', literal: true, skip: 1 }, expected: /\/workspace\/pages\/21\.txt:1: needle\(21\)/ },
  'ssh-file-grep-next-page': { name: 'ssh_grep', args: { path: 'pages', pattern: 'needle' }, expected: /Use skip=1/ },
  'ssh-file-grep-invalid': { name: 'ssh_grep', args: { path: 'nested', pattern: '(' }, expected: /regex parse error|unclosed group/i, error: true },
  'ssh-file-exec-approve': { name: 'ssh_exec', args: { command: 'fixture-exit-7' }, expected: /fixture-stdout.*fixture-stderr.*"exitCode":7/, approval: true },
  'ssh-file-write-deny': { name: 'ssh_write', args: { path: 'denied.txt', content: 'should not exist' }, expected: /denied|拒绝/i, approval: true, denied: true },
  'ssh-file-edit-stale': { name: 'ssh_edit', args: { path: 'nested/settings.txt', edits: [{ oldText: 'updated', newText: 'stale' }] }, expected: /身份已变化|主机绑定已变化/, approval: true, error: true },
  'ssh-file-cross-approve': { name: 'ssh_write', args: { hostId: 'fixture-other', path: 'cross-only.txt', content: 'selected remote' }, expected: /Successfully wrote/, approval: true, cross: true },
  'ssh-file-read-disconnect': { name: 'ssh_read', args: { path: 'disconnect.txt' }, expected: /response|connect|channel|closed|断开/i, error: true },
  'ssh-file-read-cancel-running': { name: 'ssh_read', args: { path: 'stall.txt' }, expected: /取消/, error: true },
  'ssh-file-grep-cancel-running': { name: 'ssh_grep', args: { path: 'stall.txt', pattern: 'fixture' }, expected: /取消/, error: true },
};
const sftpRoot = path.join(scratch, 'sftp');
const otherSftpRoot = path.join(scratch, 'sftp-other');
let sftpStalled = 0;
const terminalRequest = 'Terminal fixture';
const remoteRequest = 'SSH fixture';
const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNQSjuDFTEMLQkADDdVAWv02k4AAAAASUVORK5CYII=';

function getConfiguredProvider() {
  const file = path.join(app.getPath('appData'), 'desktop-fairy', 'da_settings.json');
  const settings = JSON.parse(readFileSync(file));
  const agent = settings.agents.find(({ id }) => id === 'personal-assistant');
  const provider = settings.providers.find(({ id, enabled }) => id === agent?.providerId && enabled);
  assert(provider && agent?.modelName, 'No configured personal assistant model');
  return { provider, model: agent.modelName };
}

function startSshFixture() {
  const { Server, utils } = require(path.join(codeRoot, 'node_modules/ssh2'));
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = privateKey.export({ type: 'pkcs1', format: 'pem' });
  const expectedKey = utils.parseKey(key).getPublicSSH();
  require(path.join(codeRoot, 'electron/sshService.cjs')).configureSshHostVerifier(async ({ host, key: received }) => {
    assert.equal(host, '127.0.0.1');
    assert.deepEqual(received, expectedKey);
  });
  return new Server({ hostKeys: [key] }, (client) => {
    let sessionRoot = sftpRoot;
    client.on('authentication', (ctx) => {
      if (['fixture', 'fixtureB'].includes(ctx.username) && ctx.method === 'password' && ctx.password === 'fixture') {
        sessionRoot = ctx.username === 'fixtureB' ? otherSftpRoot : sftpRoot;
        ctx.accept();
      } else ctx.reject(['password']);
    });
    client.on('ready', () => client.on('session', (accept) => {
      const session = accept();
      session.on('sftp', (acceptSftp) => serveSftp(acceptSftp(), sessionRoot, utils.sftp, {
        disconnect: () => client.end(), onStall: () => { sftpStalled++; },
      }));
      session.on('exec', (acceptExec, _reject, info) => {
        sshCommands.push(info.command);
        const stream = acceptExec();
        if (info.command.endsWith('fixture-exit-7')) {
          stream.write('fixture-stdout');
          stream.stderr.write('fixture-stderr');
          stream.exit(7);
          stream.end();
          return;
        }
        stream.write('pi-ssh-ok');
        stream.exit(0);
        stream.end();
      });
    }));
  });
}

async function checkPackagedDependencies() {
  const dependency = (name) => path.join(codeRoot, 'node_modules', name);
  new vm.Script(readFileSync(path.join(codeRoot, 'electron/main.cjs'), 'utf8'), { filename: 'packaged electron/main.cjs' });
  assert(existsSync(path.join(dependency('@earendil-works/pi-coding-agent'), 'dist/index.js')));
  assert(!existsSync(path.join(codeRoot, 'electron/ai/piHelloExtension.mjs')));
  const Database = require(dependency('better-sqlite3'));
  const db = new Database(':memory:');
  assert.equal(db.prepare('select 1 as value').get().value, 1);
  db.close();
  const { spawn } = require(dependency('node-pty'));
  const terminal = spawn('/usr/bin/printf', ['pty-ok']);
  let output = '';
  terminal.onData((text) => { output += text; });
  const { exitCode } = await new Promise((resolve) => terminal.onExit(resolve));
  assert.equal(exitCode, 0);
  assert.match(output, /pty-ok/);
  assert(require(path.join(codeRoot, 'electron/ocrService.cjs')).isOcrAvailable());
  assert.equal(typeof require(dependency('ssh2')).Server, 'function');
  console.log('packaged dependencies: SQLite, PTY, OCR, SSH and Pi present');
}

async function respond(req, res) {
  if (req.url.startsWith('/fixture-skills/api/search?')) {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ skills: [{
      name: marketplaceSkill, id: marketplaceRepo + '/' + marketplaceSkill, source: marketplaceRepo, installs: 2,
    }] }));
    return;
  }
  if (req.url.startsWith('/search?')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ results: [{ title: 'Pi website', url: 'https://pi.dev/guide', content: 'Pi guide' }] }));
    return;
  }
  if (req.url === '/favicon.ico') return res.writeHead(204).end();
  if (req.url === '/browser-fixture') {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>DesktopFairy Playwright fixture</title><h1>DesktopFairy Playwright fixture</h1>');
    return;
  }
  if (req.url === '/fixture-mcp') {
    const auth = req.headers.authorization;
    assert(['Bearer fixture-secret', 'Bearer fixture-rotated'].includes(auth));
    if (req.method === 'DELETE') {
      assert.equal(httpSessions.get(req.headers['mcp-session-id']), auth);
      endedHttpSessions.add(req.headers['mcp-session-id']);
      httpSessions.delete(req.headers['mcp-session-id']);
      return res.writeHead(202).end();
    }
    if (req.method !== 'POST') return res.writeHead(405).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const message = JSON.parse(body);
    if (message.method === 'initialize') {
      const id = randomUUID();
      httpSessions.set(id, auth);
      res.setHeader('Mcp-Session-Id', id);
    } else {
      assert.equal(httpSessions.get(req.headers['mcp-session-id']), auth, 'Expected the credentials of the initialized HTTP connection');
    }
    if (message.method === 'tools/call') {
      const text = message.params.arguments.text;
      assert.equal(auth, text === 'new-credential' ? 'Bearer fixture-rotated' : 'Bearer fixture-secret');
      mcpCalls.push(text);
      httpSessionsByCall.set(text, req.headers['mcp-session-id']);
      if (text === 'slow') {
        const timer = setTimeout(() => res.writeHead(504).end(), 3000);
        res.on('close', () => clearTimeout(timer));
        return;
      }
    }
    if (message.method === 'notifications/cancelled') mcpCancelled = true;
    const reply = fixtureMcpReply(message, 'http');
    if (!reply) return res.writeHead(202).end();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
    return;
  }
  assert.equal(req.url, '/v1/chat/completions');
  let body = '';
  for await (const chunk of req) body += chunk;
  const parsed = JSON.parse(body);
  const toolNames = (parsed.tools || []).map(({ function: { name } }) => name);
  assert.equal(new Set(toolNames).size, toolNames.length, 'Provider received duplicate tool names');
  requests.push(parsed);
  const inputIndex = parsed.messages.findLastIndex((message) => message.role === 'user');
  let result = parsed.messages.findLast((message) => message.role === 'tool');
  const user = JSON.stringify(parsed.messages.findLast((message) => message.role === 'user')?.content);
  const dialogMode = user?.match(/Pi dialog fixture (answer|skip|timeout|stop)/)?.[1];
  const native = nativeCases[user?.match(/Native fixture ([a-z-]+)/)?.[1]];
  const replacement = { ...replacementCases, ...mcpCases, ...sftpCases, ...marketplaceCases }[user?.match(/Replacement fixture ([a-z-]+)/)?.[1]];
  if (replacement || user?.includes('Native fixture local-skill-')) {
    result = parsed.messages.slice(inputIndex + 1).findLast((message) => message.role === 'tool');
  }
  const name = (replacement || native)?.name ?? (dialogMode ? 'pi_dialog_fixture' : user?.includes(terminalRequest) ? 'Terminal'
    : user?.includes(remoteRequest) ? 'ssh_exec'
      : user?.includes('local_extra') ? 'local_extra' : user?.includes('package_extra') ? 'package_extra' : 'pi_hello');
  const toolArguments = (replacement || native)?.args ?? (dialogMode ? { mode: dialogMode } : name === 'Terminal' ? {
    command: user.includes('nonzero') ? '(printf pi-pty-ok; exit 7)' : 'printf pi-pty-ok',
  }
    : name === 'ssh_exec' ? { hostId: 'fixture-host', command: 'printf pi-ssh-ok' }
      : { name: 'DesktopFairy' });
  const hasTool = parsed.tools?.some((tool) => tool.function.name === name);
  if (!injectedOverflow && result && hasTool && user?.includes('Overflow fixture')) {
    injectedOverflow = true;
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: {
      type: 'invalid_request_error', code: 'context_length_exceeded', message: 'This model\'s maximum context length has been exceeded.',
    } }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (delta, finishReason = null) => {
    const payload = {
      id: 'pi-smoke', object: 'chat.completion.chunk', created: 1, model: parsed.model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    };
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };
  if (!result && hasTool) {
    const calls = name === 'Terminal' && user.includes('batch-fixture')
      ? [{ command: 'sleep 0.3 && printf first-ok' }, { command: 'printf second-ok' }]
      : [toolArguments];
    send({ role: 'assistant', tool_calls: calls.map((args, index) => ({
      index, id: `call_${requests.length}_${index}`, type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    })) });
    send({}, 'tool_calls');
  } else {
    send({ role: 'assistant', content: result?.content || 'Fixture summary' });
    send({}, 'stop');
  }
  res.write(`data: ${JSON.stringify({
    id: 'pi-smoke', object: 'chat.completion.chunk', model: parsed.model, choices: [],
    usage: { prompt_tokens: 47, completion_tokens: 13, total_tokens: 60, prompt_tokens_details: { cached_tokens: 4 } },
  })}\n\n`);
  res.end('data: [DONE]\n\n');
}

const provider = createServer((req, res) => void respond(req, res).catch((error) => {
  console.error(error);
  res.destroy(error);
}));

async function check(win, decision, { terminalSessionId, beforeApprove } = {}) {
  const requestId = `pi-smoke-${decision}`;
  const terminalTest = decision.startsWith('terminal-');
  const dialogMode = decision.match(/^extension-ui-(answer|skip|timeout|stop)$/)?.[1];
  const hostTest = decision.startsWith('ssh-');
  const sftp = sftpCases[decision];
  const topicId = sftp ? 'pi-smoke-ssh-file' : decision.startsWith('local-skill-') ? 'legacy:pi-smoke-skills' : mcpCases[decision]?.topic ? 'legacy:pi-smoke-' + mcpCases[decision].topic : decision.startsWith('todo-') ? 'legacy:pi-smoke-todo' : decision.startsWith('result-') ? resultTopic : ['resume', 'rewind', 'clear', 'compact'].includes(decision)
    ? 'legacy:pi-smoke-approve' : terminalTest ? `terminal:${requestId}` : hostTest ? requestId : `legacy:${requestId}`;
  const before = requests.length;
  const native = nativeCases[decision];
  const mcp = mcpCases[decision];
  const marketplace = marketplaceCases[decision];
  const replacement = sftp || mcp || marketplace || replacementCases[decision];

  const run = win.webContents.executeJavaScript(`
    (() => new Promise((resolve, reject) => {
      window.approvePiFixture = undefined;
      const requestId = ${JSON.stringify(requestId)};
      const topicId = ${JSON.stringify(topicId)};
      const decision = ${JSON.stringify(decision)};
      const toolName = ${JSON.stringify(dialogMode ? 'pi_dialog_fixture' : (replacement || native)?.name || '')} || (${terminalTest} ? 'Terminal' : ${hostTest} ? 'ssh_exec'
        : decision === 'extension' ? 'local_extra' : decision === 'extension-package' ? 'package_extra' : 'pi_hello');
      const largeHistory = ['compact-large', 'overflow'].includes(decision)
        ? Array.from({ length: 14 }, (_, index) => [
            { role: 'user', content: 'Older request ' + index + '. ' + 'token '.repeat(2400) },
            { role: 'assistant', content: 'Completed older request ' + index },
          ]).flat()
        : [];
      const messages = decision === 'compact-large' ? largeHistory : [...largeHistory, {
        role: 'user', content: ${!!realProvider}
          ? ${terminalTest ? JSON.stringify('只调用一次 Terminal 工具执行 printf pi-pty-ok，获批后原样输出命令结果，若审批拒绝就停止调用。') : JSON.stringify('只调用一次 ssh_exec 工具，在 hostId 为 fixture-host 的测试机执行 printf pi-ssh-ok，获批后原样输出命令结果，若审批拒绝就停止调用。')}
          : ${dialogMode ? JSON.stringify('Pi dialog fixture ' + dialogMode) : replacement ? JSON.stringify('Replacement fixture ' + decision) : native ? JSON.stringify('Native fixture ' + decision) : 'null'} ?? (decision === 'overflow'
          ? 'Overflow fixture. Use pi_hello to greet DesktopFairy.'
          : ${terminalTest ? JSON.stringify(terminalRequest + (decision === 'terminal-nonzero-approve' ? ' nonzero' : decision === 'terminal-batch' ? ' batch-fixture' : '')) : hostTest ? JSON.stringify(remoteRequest) : '"Use " + toolName + " to greet DesktopFairy."'}),
      }];
      if (decision === 'image') messages[0].content = [
        { type: 'text', text: messages[0].content },
        { type: 'image_url', image_url: { url: ${JSON.stringify(imageUrl)} } },
      ];
      const statuses = [];
      const dialogs = [];
      const observedTools = new Set();
      let text = '';
      let response;
      let selectedCrossHost = false;
      const unsubscribe = [];
      const finish = () => unsubscribe.forEach(stop => stop());
      unsubscribe.push(electronAPI.onChatStreamChunk(event => {
        if (event.requestId === requestId) text += event.delta || '';
      }));
      unsubscribe.push(electronAPI.onAgentStreamTool(event => {
        if (event.requestId !== requestId) return;
        if (event.toolName) observedTools.add(event.toolName);
        if (${Boolean(dialogMode)} && event.toolName === 'AskUserQuestion') {
          dialogs.push(event.status);
          if (event.status !== 'awaiting_input') return;
          const [question] = JSON.parse(event.toolArgs).questions;
          if (!question.extensionDialog) return reject(new Error('Expected a Pi dialog'));
          if (decision.endsWith('-timeout')) return;
          if (decision.endsWith('-stop')) {
            response = electronAPI.invoke('ai:stream_abort', { requestId, topicId });
            return;
          }
          const value = question.question.startsWith('Confirm') ? '拒绝' : question.options.length ? 'Beta' : '  typed answer  ';
          void electronAPI.invoke('agent:tool:answer', {
            topicId, requestId, answerId: event.approvalId, answers: decision.endsWith('-skip') ? {} : { [question.question]: value },
          }).then(ok => { if (!ok) reject(new Error('Pi dialog answer was rejected')); }, reject);
          return;
        }
        if (decision === 'ssh-file-cross-approve' && event.toolName === 'AskUserQuestion') {
          if (event.status !== 'awaiting_input') return;
          const [question] = JSON.parse(event.toolArgs).questions;
          const option = question.options.find(({ label }) => label.startsWith('Fixture other ('));
          if (!option) return reject(new Error('Cross-host question did not include the selected host'));
          selectedCrossHost = true;
          void electronAPI.invoke('agent:tool:answer', {
            topicId, requestId, answerId: event.approvalId, answers: { [question.question]: option.label },
          }).then(ok => { if (!ok) reject(new Error('Cross-host answer rejected')); }, reject);
          return;
        }
        if (event.status === 'awaiting_input') return reject(new Error('Unexpected question for ' + decision + ' (' + event.toolName + ')'));
        if (${!!realProvider} && event.toolName !== toolName && event.status !== 'awaiting_approval') return;
        statuses.push(event.status);
        if (['local-bash-cancel-running', 'mcp-http-cancel-running', 'ssh-file-read-cancel-running', 'ssh-file-grep-cancel-running'].includes(decision) && event.status === 'running') {
          response = new Promise(resolve => setTimeout(() => resolve(
            electronAPI.invoke('agent:tool:cancel', { toolCallId: event.toolCallId }),
          ), decision.startsWith('ssh-file-') ? 450 : 100));
          return;
        }
        if (event.status !== 'awaiting_approval') return;
        if (event.toolName !== toolName || Boolean(event.force) !== ${sftp ? Boolean(sftp.force) : !(terminalTest || hostTest || Boolean(native) || Boolean(mcp) || Boolean(marketplace))}) return reject(new Error('Unexpected approval card for ' + event.toolName));
        if (${!!realProvider}) {
          const args = JSON.parse(event.toolArgs);
          const expected = ${terminalTest} ? 'printf pi-pty-ok' : 'printf pi-ssh-ok';
          if (args.command !== expected || (!${terminalTest} && args.hostId !== 'fixture-host')) {
            return reject(new Error('Model proposed an unexpected fixture command'));
          }
        }
        if (decision.startsWith('mcp-') && !JSON.parse(event.toolArgs).targetLabel?.includes('Fixture MCP')) return reject(new Error('MCP target missing from approval'));
        if (decision === 'task-auto') {
          response = electronAPI.invoke('ai:tool:allow_for_task', { topicId, requestId, approvalId: event.approvalId });
          return;
        }
        if (decision.endsWith('-stale')) {
          response = new Promise(resolve => {
            window.approvePiFixture = () => resolve(electronAPI.invoke('agent:tool:approve', {
              topicId, requestId, approvalId: event.approvalId, approved: true,
            }));
          });
          return;
        }
        if (decision.endsWith('-cancel')) {
          response = electronAPI.invoke('agent:tool:cancel', { toolCallId: event.toolCallId });
          return;
        }
        response = decision === 'abort' || decision.endsWith('-abort')
          ? electronAPI.invoke('ai:stream_abort', { requestId, topicId })
          : electronAPI.invoke('agent:tool:approve', {
            topicId, requestId, approvalId: event.approvalId,
            approved: ${Boolean(dialogMode)} || ['approve', 'rewind', 'clear', 'extension', 'extension-package', 'overflow', 'ollama', 'reasoning', 'image', 'turn-limit', 'local-bash-cancel-running', 'mcp-http-cancel-running'].includes(decision) || decision.endsWith('-approve'),
          });
      }));
      unsubscribe.push(electronAPI.onChatStreamDone(async event => {
        if (event.requestId !== requestId) return;
        finish();
        resolve({
          statuses, dialogs, text, response: await response, aborted: event.aborted, usage: event.usage,
          observedTools: [...observedTools], maxTurnsReached: event.maxTurnsReached, selectedCrossHost,
        });
      }));
      unsubscribe.push(electronAPI.onChatStreamError(event => {
        if (event.requestId === requestId) { finish(); reject(new Error(event.message)); }
      }));
      electronAPI.invoke('ai:stream_open', {
        topicId, requestId, messages,
        selectedSkillIds: decision === 'local-skill-selected' ? ['smoke-manual'] : undefined,
        terminalSessionId: ${JSON.stringify(terminalSessionId)},
        compact: decision.startsWith('compact'),
        userMessage: decision.startsWith('compact') ? undefined : { id: requestId },
        rewindMessageId: decision === 'rewind' ? 'pi-smoke-approve' : undefined,
        contextEpoch: decision === 'clear' ? 'smoke-clear' : '',
        agentConfig: decision === 'ollama' ? { id: 'smoke-ollama' } : {
          id: decision.startsWith('mcp-') ? 'smoke-mcp' : 'smoke', reasoningEffort: decision === 'reasoning' ? 'low' : undefined,
          ...(decision === 'terminal-batch' ? { chatMode: 'full-auto' } : {}),
          ...(['full-auto', 'plan'].includes(decision) ? { chatMode: decision } : {}),
          ...(decision === 'turn-limit' ? { maxTurns: 1 } : {}),
        },
      }).then(result => {
        if (result.mode !== 'started') reject(new Error('Stream failed to start for ' + decision + ': ' + result.mode));
      }, reject);
    }))()
  `);
  if (beforeApprove) {
    const deadline = Date.now() + 5000;
    while (!(await win.webContents.executeJavaScript('Boolean(window.approvePiFixture)'))) {
      assert(Date.now() < deadline, 'SSH approval did not appear');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await beforeApprove();
    await win.webContents.executeJavaScript('window.approvePiFixture()');
  }
  const output = await run;

  if (decision.startsWith('local-skill-') || decision === 'ssh-file-skill-catalog') {
    const prompt = requests[before].messages
      .filter(({ role }) => role === 'system' || role === 'developer')
      .map(({ content }) => content).join('\n');
    assert.match(prompt, /<available_skills>/);
    assert.match(prompt, /<name>smoke-active<\/name>/);
    assert(!prompt.includes('smoke-disabled') && !prompt.includes('<name>smoke-manual</name>'));
    assert.equal(prompt.includes('Explicitly selected skill body'), decision === 'local-skill-selected');
    if (decision === 'ssh-file-skill-catalog') {
      assert.match(prompt, /Skills\(action="load"\)/);
      assert(!requests[before].tools.some(({ function: tool }) => tool.name === 'read'));
    } else {
      assert.match(prompt, /Use the read tool to load a skill/);
      assert.match(prompt, /<name>package-skill<\/name>/);
    }
  }

  if (native) {
    const expected = native.approval ? ['awaiting_approval'] : [];
    if (native.cancelRunning) {
      expected.push('running', 'error');
      assert.equal(output.response.ok, true);
    } else if (native.cancel) expected.push('error');
    else if (native.denied) expected.push('denied');
    else expected.push('running', native.error ? 'error' : 'done');
    assert.deepEqual(output.statuses.filter((status) => status !== 'streaming'), expected);
    assert.match(output.text, native.expected);
    const tools = requests[before].tools.map((tool) => tool.function.name);
    assert(tools.includes(native.name) && !tools.includes('glob'));
  } else if (sftp) {
    const statuses = output.statuses.filter((status) => status !== 'streaming');
    assert.deepEqual(statuses, [...(sftp.approval ? ['awaiting_approval'] : []),
      ...(sftp.denied ? ['denied'] : ['running', sftp.error ? 'error' : 'done'])]);
    assert.match(output.text, sftp.expected);
    if (sftp.cross) assert(output.selectedCrossHost);
    if (['ssh-file-find', 'ssh-file-find-inline'].includes(decision)) assert(!output.text.includes('.hidden.txt'));
    if (decision === 'ssh-file-read') assert(!output.text.includes('1: keep') && !output.text.includes('end'));
  } else if (mcp) {
    const statuses = output.statuses.filter((status) => status !== 'streaming');
    assert.deepEqual(statuses, ['awaiting_approval', ...(mcp.abort ? ['error'] : mcp.denied ? ['denied'] : ['running', mcp.error ? 'error' : 'done'])], decision + ': ' + output.text);
    if (mcp.abort) assert.equal(output.aborted, true);
    else assert.match(output.text, mcp.expected);
    const tools = requests[before].tools.map((tool) => tool.function.name);
    assert(tools.includes(mcp.name));
    assert(!tools.some((name) => name.endsWith('__disabled') || name.includes('fixture_unbound')));
  } else if (marketplace) {
    const statuses = output.statuses.filter((status) => status !== 'streaming');
    assert.deepEqual(statuses, [
      ...(marketplace.approval ? ['awaiting_approval'] : []),
      ...(marketplace.status === 'denied' ? ['denied'] : ['running', marketplace.status]),
    ], output.text);
    assert.match(output.text, marketplace.expected);
  } else if (dialogMode) {
    assert(output.statuses.includes('awaiting_approval'));
    assert.equal(output.response, true);
    if (dialogMode === 'stop') {
      assert.equal(output.aborted, true);
      assert.deepEqual(output.dialogs, ['awaiting_input', 'error']);
    } else {
      assert.equal(output.statuses.at(-1), 'done');
      assert.deepEqual(output.dialogs, dialogMode === 'answer'
        ? ['awaiting_input', 'done', 'awaiting_input', 'done', 'awaiting_input', 'done']
        : ['awaiting_input', dialogMode === 'timeout' ? 'error' : 'done']);
      assert.match(output.text, dialogMode === 'answer' ? /choice=Beta approved=false input=  typed answer  / : /selection dismissed/);
    }
  } else if (replacement) {
    const statuses = output.statuses.filter((status) => status !== 'streaming');
    assert(!statuses.includes('awaiting_approval'));
    assert.equal(statuses.at(-1), replacement.error ? 'error' : 'done');
    assert.match(output.text, replacement.expected);
    const tools = requests[before].tools.map((tool) => tool.function.name);
    assert(tools.includes(replacement.name) && !tools.includes('TodoWrite'));
  } else if (realProvider) {
    assert(output.observedTools.every((name) => name === (terminalTest ? 'Terminal' : 'ssh_exec') || (hostTest && name === 'ssh_hosts')),
      `Unexpected model tool choices: ${output.observedTools.join(', ')}`);
    const statuses = output.statuses.filter((status) => status !== 'streaming');
    assert.equal(output.response, true);
    if (decision.endsWith('-approve')) {
      assert.deepEqual(statuses, ['awaiting_approval', 'running', 'done']);
      assert.match(output.text, terminalTest ? /pi-pty-ok/ : /pi-ssh-ok/);
    } else if (decision.endsWith('-deny')) {
      assert.deepEqual(statuses, ['awaiting_approval', 'denied']);
    } else {
      assert.equal(output.aborted, true);
      assert.deepEqual(statuses, ['awaiting_approval', 'error']);
    }
  } else if (decision === 'terminal-batch') {
    const results = requests[before + 1].messages.filter(message => message.role === 'tool');
    assert.equal(results.length, 2);
    assert.match(results[0].content, /first-ok/);
    assert.match(results[1].content, /second-ok/);
    assert.deepEqual(output.statuses.filter(status => status !== 'streaming'), ['running', 'done', 'running', 'done']);
  } else if (decision === 'plan') {
    const names = requests[before].tools.map(tool => tool.function.name);
    assert(names.includes('read') && !names.some(name => ['pi_hello', 'bash', 'write', 'edit'].includes(name)));
    assert.deepEqual(output.statuses, []);
  } else if (decision === 'full-auto' || decision === 'task-auto') {
    const expected = decision === 'task-auto' ? ['awaiting_approval', 'running', 'done'] : ['running', 'done'];
    assert.deepEqual(output.statuses.filter(status => status !== 'streaming'), expected);
    if (decision === 'task-auto') assert.equal(output.response, true);
    assert.match(output.text, /Hello, DesktopFairy!/);
  } else if (decision === 'resume') {
    assert.match(output.text, /Hello, DesktopFairy!/);
    assert.deepEqual(output.statuses, []);
    assert(requests[before].messages.some((message) => message.role === 'tool'));
    assert.equal(requests.length - before, 1);
  } else if (decision === 'compact') {
    assert.match(output.text, /没有可压缩的上下文/);
    assert.deepEqual(output.statuses, []);
    assert.equal(requests.length - before, 0);
  } else if (decision === 'compact-large') {
    assert.match(output.text, /Fixture summary/);
    assert.deepEqual(output.statuses, []);
    assert.equal(requests.length - before, 1);
    assert.equal(requests[before].tools?.length ?? 0, 0);
  } else if (decision === 'overflow') {
    assert(injectedOverflow);
    assert.equal(output.response, true);
    assert.match(output.text, /Hello, DesktopFairy!/);
    assert.deepEqual(output.statuses.filter((status) => status !== 'streaming'), ['awaiting_approval', 'running', 'done']);
    assert(requests.slice(before).some((request) => !request.tools?.length), 'expected SDK compaction request');
    assert.equal(requests.length - before, 4);
  } else if (decision === 'turn-limit') {
    assert.equal(output.maxTurnsReached, true);
    assert.equal(output.response, true);
    assert.equal(requests.length - before, 1);
    assert(output.statuses.includes('done'));
  } else {
    if (decision.endsWith('-cancel')) assert.equal(output.response.ok, true);
    else assert.equal(output.response, true);
    const tools = requests[before].tools.map((tool) => tool.function.name);
    assert(tools.includes(terminalTest ? 'Terminal' : hostTest ? 'ssh_exec' : 'pi_hello'));
    if (terminalTest) {
      assert(!tools.includes('bash'));
      assert(['read', 'write', 'edit', 'grep', 'find', 'ls'].every(name => tools.includes(name)));
    }
    if (hostTest) assert(!tools.some((name) => ['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls'].includes(name)));
    if (hostTest) assert(!tools.includes('Terminal'));
    const statuses = output.statuses.filter((status) => status !== 'streaming');
    if (['approve', 'rewind', 'clear', 'extension', 'extension-package', 'ollama', 'reasoning', 'image'].includes(decision) || decision.endsWith('-approve')) {
      const expected = terminalTest ? /pi-pty-ok/ : hostTest ? /pi-ssh-ok/
        : decision.startsWith('extension') ? /Local extension, DesktopFairy!/ : /Hello, DesktopFairy!/;
      assert.match(output.text, expected);
      if (decision === 'terminal-nonzero-approve') assert.match(output.text, /"exitCode":7/);
      assert.deepEqual(statuses, ['awaiting_approval', 'running', 'done']);
      assert.equal(requests.length - before, 2);
      assert.equal(requests[before].messages.some((message) => message.role === 'tool'), false);
      if (decision === 'ollama') {
        assert.equal(requests[before].model, 'ollama-fixture');
        assert.deepEqual(output.usage, { promptTokens: 94, completionTokens: 26 });
      }
      if (decision === 'reasoning') assert.equal(requests[before].reasoning_effort, 'low');
      if (decision === 'image') {
        const user = requests[before].messages.findLast(({ role }) => role === 'user');
        const image = user.content.find((part) => part.type === 'image_url');
        assert.match(image?.image_url?.url || '', /^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/);
      }
    } else if (decision === 'deny' || decision.endsWith('-deny')) {
      assert.match(output.text, /用户拒绝执行|User denied tool execution/);
      assert.deepEqual(statuses, ['awaiting_approval', 'denied']);
      assert.equal(requests.length - before, 2);
    } else if (decision.endsWith('-cancel')) {
      assert.match(output.text, /取消/);
      assert.equal(output.aborted, undefined);
      assert.deepEqual(statuses, ['awaiting_approval', 'error']);
      assert.equal(requests.length - before, 2);
    } else if (decision === 'ssh-stale') {
      assert.match(output.text, /身份已变化|主机绑定已变化/);
      assert(!statuses.includes('done'));
      assert.equal(requests.length - before, 2);
    } else {
      assert.equal(output.aborted, true);
      assert.deepEqual(statuses, ['awaiting_approval', 'error']);
      assert.equal(requests.length - before, 1);
    }
  }
  console.log(decision, output.statuses.join(' -> '));
}

const timeout = setTimeout(() => {
  console.error('Pi smoke timed out');
  app.exit(1);
}, realProvider ? 120000 : 60000);

app.whenReady().then(async () => {
  if (codeRoot.endsWith('.asar')) await checkPackagedDependencies();
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const { port } = provider.address();
  mkdirSync(path.join(sftpRoot, 'workspace'), { recursive: true });
  const fixtureWorkspace = path.join(sftpRoot, 'workspace');
  mkdirSync(path.join(fixtureWorkspace, 'nested'));
  writeFileSync(path.join(fixtureWorkspace, 'nested', '.hidden.txt'), 'hidden fixture');
  const pages = path.join(fixtureWorkspace, 'pages');
  mkdirSync(pages);
  for (let i = 1; i <= 21; i++) writeFileSync(path.join(pages, String(i).padStart(2, '0') + '.txt'), 'needle(' + i + ')');
  mkdirSync(otherSftpRoot);
  for (const name of ['disconnect.txt', 'stall.txt']) writeFileSync(path.join(sftpRoot, 'workspace', name), 'fixture');
  writeFileSync(path.join(sftpRoot, 'workspace', 'target.txt'), 'original', { mode: 0o640 });
  symlinkSync('target.txt', path.join(sftpRoot, 'workspace', 'link.txt'));
  const ssh = startSshFixture();
  await new Promise((resolve) => ssh.listen(0, '127.0.0.1', resolve));
  process.env.DF_AGENT_FS_BASE = scratch;
  mkdirSync(path.join(scratch, 'protected'));
  const extensionPath = path.join(scratch, 'local-extension.mjs');
  const extensionCode = (name) => `export default function (pi) {
    pi.registerTool({
      name: '${name}', label: 'Local extra', description: 'Return a greeting',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      async execute(_id, { name }) {
        return { content: [{ type: 'text', text: 'Local extension, ' + name + '!' }], details: {} };
      },
    });
    if ('${name}' === 'local_extra') pi.registerTool({
      name: 'pi_dialog_fixture', label: 'Pi dialog fixture', description: 'Exercise SDK dialogs',
      parameters: { type: 'object', properties: { mode: { type: 'string' } }, required: ['mode'] },
      async execute(_id, { mode }, signal, _update, ctx) {
        if (!ctx.hasUI) throw new Error('Pi dialog host unavailable');
        const choice = await ctx.ui.select('Choose a label', ['Alpha', 'Beta'], { signal, timeout: mode === 'timeout' ? 150 : 9000 });
        if (mode !== 'answer') return { content: [{ type: 'text', text: choice ?? 'selection dismissed' }] };
        const approved = await ctx.ui.confirm('Confirm preference', 'May the plugin continue?', { signal, timeout: 9000 });
        const input = await ctx.ui.input('Enter a label', 'Label', { signal, timeout: 9000 });
        return { content: [{ type: 'text', text: 'choice=' + choice + ' approved=' + approved + ' input=' + input + ' end' }] };
      },
    });
  }`;
  writeFileSync(extensionPath, extensionCode('local_extra'));
  const packagePath = path.join(scratch, 'local-package');
  mkdirSync(packagePath);
  writeFileSync(path.join(packagePath, 'package.json'), JSON.stringify({
    name: 'desktopfairy-pi-smoke-extension', type: 'module', pi: { extensions: ['./entry.mjs'], skills: ['./skills'] },
  }));
  writeFileSync(path.join(packagePath, 'entry.mjs'), extensionCode('package_extra'));
  const packagedSkill = path.join(packagePath, 'skills', 'package-skill');
  mkdirSync(packagedSkill, { recursive: true });
  writeFileSync(path.join(packagedSkill, 'SKILL.md'), '---\nname: package-skill\ndescription: Skill shipped in an enabled Pi package\n---\nPackaged skill instructions');

  const disabledPath = path.join(scratch, 'disabled-extension.mjs');
  writeFileSync(disabledPath, 'throw new Error("Disabled extension was loaded");');
  for (const [id, contents] of [
    ['smoke-active', '---\nname: smoke-active\ndescription: Enabled Pi skill fixture\n---\nNative Pi skill instructions'],
    ['smoke-disabled', '---\nname: smoke-disabled\ndescription: Disabled skill fixture\n---\nDisabled body'],
    ['smoke-manual', '---\nname: smoke-manual\ndescription: Manual skill fixture\ndisable-model-invocation: true\n---\nExplicitly selected skill body'],
  ]) {
    mkdirSync(path.dirname(skillPath(id)), { recursive: true });
    writeFileSync(skillPath(id), contents);
  }
  // The fixture has its own skill directory, including the public Skills tool's path.
  os.homedir = () => fixtureHome;
  syncBuiltinESMExports();
  const marketplaceSkillContents = realProvider ? undefined : prepareMarketplaceFixture(port);
  const settingsSnapshot = require(path.join(codeRoot, 'electron/settingsSnapshot.cjs'));
  const stdioFixture = path.join(scratch, 'mcp-stdio.cjs');
  const stdioCode = [
    "const read = require('node:readline').createInterface({ input: process.stdin });",
    fixtureMcpReply.toString(),
    "let calls = 0; const fs = require('node:fs');",
    "process.on('exit', () => fs.appendFileSync(process.env.SMOKE_MCP_EXIT_LOG, calls + '\\n'));",
    "process.on('SIGTERM', () => process.exit(0));",
    "read.on('line', line => { const message = JSON.parse(line); if (message.method === 'tools/call' && message.params.arguments.text === 'count') message.params.arguments.text = ++calls; const reply = fixtureMcpReply(message, process.env.SMOKE_MCP_LABEL); if (reply) console.log(JSON.stringify(reply)); });",
  ];
  writeFileSync(stdioFixture, stdioCode.join('\n'));
  const { upsertServer, getServerById } = require(path.join(codeRoot, 'electron/mcpServerService.cjs'));
  const httpServer = { id: 'fixture_http', name: 'Fixture MCP HTTP', type: 'streamableHttp',
    baseUrl: 'http://127.0.0.1:' + port + '/fixture-mcp', headers: { Authorization: 'Bearer fixture-secret' }, disabledToolNames: ['disabled'] };
  const stdioExitLog = path.join(scratch, 'mcp-stdio-exit.txt');
  const stdioServer = { id: 'fixture_stdio', name: 'Fixture MCP stdio', type: 'stdio',
    command: 'node', args: [stdioFixture], env: { SMOKE_MCP_LABEL: 'stdio', SMOKE_MCP_EXIT_LOG: stdioExitLog }, disabledToolNames: ['disabled'] };
  upsertServer(httpServer);
  upsertServer(stdioServer);
  upsertServer({ ...stdioServer, id: 'fixture_unbound' });
  const mcpServerIds = [httpServer.id, stdioServer.id];
  if (playwrightCli) {
    const browserServer = { id: 'fixture_browser', name: 'Fixture MCP Playwright', type: 'stdio',
      command: 'node', env: { TMPDIR: systemTemp }, args: [playwrightCli, '--headless', '--isolated', '--executable-path', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '--output-dir', path.join(scratch, 'playwright-output')] };
    upsertServer(browserServer);
    mcpServerIds.push(browserServer.id);
    mcpCases['mcp-playwright-navigate-approve'] = {
      topic: 'playwright-state', name: 'mcp__fixture_browser__browser_navigate', args: { url: 'http://127.0.0.1:' + port + '/browser-fixture' },
      expected: /DesktopFairy Playwright fixture/,
    };
    mcpCases['mcp-playwright-isolated-approve'] = {
      topic: 'playwright-other', name: 'mcp__fixture_browser__browser_snapshot', args: {}, expected: /about:blank/,
    };
    mcpCases['mcp-playwright-snapshot-approve'] = {
      topic: 'playwright-state', name: 'mcp__fixture_browser__browser_snapshot', args: {}, expected: /DesktopFairy Playwright fixture/,
    };
  }

  settingsSnapshot.setSnapshot({
    webSearch: { provider: 'searxng', searxngUrl: `http://127.0.0.1:${port}` },
    providers: [
      { ...(realProvider?.provider ?? { enabled: true, type: 'openai', apiHost: `http://127.0.0.1:${port}`, models: ['fixture'] }), id: 'smoke' },
      { id: 'ollama', enabled: true, type: 'ollama', apiHost: `http://127.0.0.1:${port}/api`, models: ['ollama-fixture'] },
    ],
    agents: [
      { id: 'smoke', providerId: 'smoke', modelName: realProvider?.model ?? 'fixture', maxTurns: 4, enabledSkillIds: ['smoke-active'], toolOverrides: { bash: true }, envVars: { DF_NATIVE_FIXTURE: 'native-shell-ok' } },
      { id: 'smoke-mcp', providerId: 'smoke', modelName: 'fixture', maxTurns: 4, mcpServerIds },
      { id: 'smoke-ollama', providerId: 'ollama', modelName: 'ollama-fixture', maxTurns: 4 },
    ],
    piExtensions: [
      ...(!realProvider ? [{ path: path.join(__dirname, 'fixtures/piHelloExtension.mjs'), enabled: true }] : []),
      { path: extensionPath, enabled: true }, { path: packagePath, enabled: true },
      { path: disabledPath, enabled: false },
    ],
    sshHosts: [{
      id: 'fixture-host', name: 'Fixture host', host: '127.0.0.1', port: ssh.address().port,
      user: 'fixture', authMethod: 'password', password: 'fixture',
    }, {
      id: 'fixture-other', name: 'Fixture other', host: '127.0.0.1', port: ssh.address().port,
      user: 'fixtureB', authMethod: 'password', password: 'fixture',
    }],
  });
  const { registerToolApprovalHandlers } = require(path.join(codeRoot, 'electron/agentToolApproval.cjs'));
  const { registerToolAbortHandlers } = require(path.join(codeRoot, 'electron/agentToolAbort.cjs'));
  const { registerAiStreamHandlers, manager } = require(path.join(codeRoot, 'electron/aiStreamService.cjs'));
  const { createHostConversationService } = require(path.join(codeRoot, 'electron/hostConversationService.cjs'));
  const { registerPtyHandlers, killAllSessions, getOwnedSession, killSessionsForSender } = require(path.join(codeRoot, 'electron/ptyService.cjs'));
  const { installChatRendererRecovery } = require(path.join(codeRoot, 'electron/chatRendererRecovery.cjs'));
  registerToolApprovalHandlers(ipcMain, manager);
  registerToolAbortHandlers(ipcMain);
  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(codeRoot, 'electron/preload.cjs') },
  });
  const hostTopics = new Map(['approve', 'deny', 'abort', 'cancel', 'stale'].map((decision) => {
    const id = `pi-smoke-ssh-${decision}`;
    return [id, { id, host: { hostId: 'fixture-host', grants: {}, cwdByHost: {} } }];
  }));
  hostTopics.set('pi-smoke-ssh-file', { id: 'pi-smoke-ssh-file', host: {
    hostId: 'fixture-host', grants: {}, cwdByHost: {},
  } });
  const hostConversationService = createHostConversationService({
    topicStore: {
      getTopic: (id) => hostTopics.get(id),
      updateHostState(id, update) {
        const topic = hostTopics.get(id);
        topic.host = update(topic.host);
        return true;
      },
    },
    settingsSnapshot, manager, getWindows: () => [win],
  });
  assert(hostConversationService.setCwd('pi-smoke-ssh-file', 'fixture-host', '/workspace'));
  registerPtyHandlers({ ipcMain, onDisconnected: sessionId => manager.abortTerminal(sessionId) });
  const contents = win.webContents;
  installChatRendererRecovery(contents, () => false, () => {
    manager.detachWindow(contents);
    killSessionsForSender(contents);
  });
  registerAiStreamHandlers(ipcMain, { getWindows: () => [win], getParentWindow: () => win, hostConversationService, protectedDir: () => path.join(scratch, 'protected') });
  try {
    await win.loadURL('data:text/html,<title>Pi approval smoke</title>');
    if (!realProvider && !marketplaceOnly) {
      const { createToolResultStore } = require(path.join(codeRoot, 'electron/ai/toolResultStore.cjs'));
      const text = '无关输出\n'.repeat(11000) + '😀'.repeat(420) + ' 原始证据 HTTP_503，请重试';
      const resultId = await createToolResultStore({ topicId: resultTopic }).put(text);
      replacementCases['result-search'] = {
        name: 'search_tool_result', args: { resultId, query: '重试', maxTokens: 40 }, expected: /重试/,
      };
      replacementCases['result-read'] = {
        name: 'read_tool_result', args: { resultId, offset: text.indexOf('原始证据'), maxTokens: 40 }, expected: /原始证据 HTTP_503，请重试/,
      };
    }
    const decisions = realProvider || marketplaceOnly ? [] : [
      'approve', 'resume', 'rewind', 'clear', 'compact', 'compact-large', 'deny', 'abort',
      'plan', 'full-auto', 'task-auto', 'extension', 'extension-ui-answer', 'extension-ui-skip', 'extension-ui-timeout', 'extension-ui-stop',
      'overflow', 'ollama', 'reasoning', 'image', 'turn-limit',
      'extension-package', ...Object.keys(nativeCases), ...Object.keys(replacementCases),
    ];
    for (const decision of decisions) await check(win, decision);
    if (!realProvider) {
      await check(win, 'marketplace-search');
      await check(win, 'marketplace-install-deny');
      assert(!existsSync(skillPath(marketplaceSkill)));
      await check(win, 'marketplace-install-approve');
      assert.equal(readFileSync(skillPath(marketplaceSkill), 'utf8'), marketplaceSkillContents);
      assert(!existsSync(skillPath('marketplace-unselected')));
      assert(!existsSync(path.join(fixtureHome, '.claude')));
      assert(!existsSync(path.join(fixtureHome, '.agents', '.skill-lock.json')));
      if (marketplaceOnly) return;
    }
    if (!realProvider) {
      for (const decision of Object.keys(mcpCases)) {
        const beforeApprove = decision === 'mcp-http-edit-stale'
          ? () => upsertServer({ ...getServerById(httpServer.id), headers: { Authorization: 'Bearer modified' } })
          : decision === 'mcp-http-stale'
            ? () => upsertServer({ ...getServerById(httpServer.id), isActive: false })
            : undefined;
        if (decision === 'mcp-stdio-after-delete-approve') {
          const { deletePiSession } = require(path.join(codeRoot, 'electron/ai/piSessionHistory.cjs'));
          deletePiSession('legacy:pi-smoke-stdio-state');
          const deadline = Date.now() + 4000;
          while (!existsSync(stdioExitLog) || !readFileSync(stdioExitLog, 'utf8').split('\n').includes('2')) {
            assert(Date.now() < deadline, 'Deleting the topic did not close its stateful stdio process');
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        }
        if (decision === 'mcp-http-new-credential-approve') {
          upsertServer({ ...httpServer, headers: { Authorization: 'Bearer fixture-rotated' } });
        }
        await check(win, decision, { beforeApprove });
        if (decision === 'mcp-http-edit-stale' || decision === 'mcp-http-new-credential-approve') upsertServer(httpServer);
      }
      assert.deepEqual(mcpCalls, ['http', 'slow', 'after-cancel', 'new-credential']);
      assert.equal(httpSessionsByCall.get('slow'), httpSessionsByCall.get('after-cancel'));
      assert.notEqual(httpSessionsByCall.get('after-cancel'), httpSessionsByCall.get('new-credential'));
      assert(endedHttpSessions.has(httpSessionsByCall.get('after-cancel')), 'Credential rotation did not terminate the old server session');
      assert(mcpCancelled, 'remote MCP did not receive a cancellation notification');
    }
    if (!realProvider) {
      assert.equal(readFileSync(path.join(scratch, 'native/note.txt'), 'utf8'), 'edited\nneedle\n');
      for (const file of ['native/denied.txt', 'native/cancelled.txt', 'native/late.txt', 'protected/do-not-write.txt']) {
        assert(!existsSync(path.join(scratch, file)));
      }
    }
    const { sessionId } = await win.webContents.executeJavaScript(`electronAPI.invoke('pty:create', {
      shell: '/bin/zsh', cwd: ${JSON.stringify(scratch)}
    })`);
    const terminal = getOwnedSession(sessionId, win.webContents);
    const promptDeadline = Date.now() + 10000;
    while (terminal.control.state() !== 'ready') {
      assert(Date.now() < promptDeadline, 'PTY did not return its first trusted prompt');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (realProvider) console.log('real model:', realProvider.model);
    for (const decision of realProvider ? ['approve', 'deny', 'abort'] : ['approve', 'deny', 'abort', 'cancel']) {
      await check(win, `terminal-${decision}`, { terminalSessionId: sessionId });
      await check(win, `ssh-${decision}`);
    }
    if (!realProvider) {
      await check(win, 'terminal-nonzero-approve', { terminalSessionId: sessionId });
      await check(win, 'terminal-batch', { terminalSessionId: sessionId });
    }
    if (!realProvider) {
      const savedSettings = settingsSnapshot.getSnapshot();
      try {
        await check(win, 'ssh-stale', {
          beforeApprove() {
            settingsSnapshot.setSnapshot({
              ...savedSettings,
              sshHosts: savedSettings.sshHosts.map((host) => ({ ...host, user: 'changed-after-approval-card' })),
            });
          },
        });
      } finally {
        settingsSnapshot.setSnapshot(savedSettings);
      }
    }
    if (!realProvider) {
      for (const decision of Object.keys(sftpCases)) {
        const saved = settingsSnapshot.getSnapshot();
        try {
          await check(win, decision, decision === 'ssh-file-edit-stale' ? {
            beforeApprove() {
              settingsSnapshot.setSnapshot({ ...saved, sshHosts: saved.sshHosts.map(host => ({ ...host, user: 'changed-while-waiting' })) });
            },
          } : {});
          if (sftpCases[decision].name === 'ssh_grep') {
            assert(!readdirSync(scratch).some((entry) => entry.startsWith('desktopfairy-ssh-grep-')));
          }
        } finally {
          if (decision === 'ssh-file-edit-stale') settingsSnapshot.setSnapshot(saved);
        }
      }
      assert.equal(sftpStalled, 2, 'Both cancelled tools opened the stalled remote file');
      assert(sshCommands.includes("cd '/workspace' && fixture-exit-7"));
      const remote = path.join(sftpRoot, 'workspace');
      assert.equal(readFileSync(path.join(remote, 'nested/settings.txt'), 'utf8'), '1: keep\nupdated\nend\n');
      assert(!existsSync(path.join(remote, 'denied.txt')));
      assert(!existsSync(path.join(remote, 'cross-only.txt')));
      assert(!existsSync(path.join(sftpRoot, 'cross-only.txt')));
      assert.equal(readFileSync(path.join(otherSftpRoot, 'cross-only.txt'), 'utf8'), 'selected remote');
      assert.deepEqual(readdirSync(path.join(remote, 'nested')).sort(), ['.hidden.txt', 'settings.txt']);
      assert(lstatSync(path.join(remote, 'link.txt')).isSymbolicLink());
      assert.equal(statSync(path.join(remote, 'target.txt')).mode & 0o777, 0o640);
      assert.equal(readFileSync(path.join(remote, 'target.txt'), 'utf8'), 'edited through link');
    }
    assert.equal(sshCommands.filter((command) => command.includes('printf pi-ssh-ok')).length, 1);
    manager.attach('idle-reload-test', contents);
    const loaded = require('node:events').once(contents, 'did-finish-load');
    contents.reload();
    await loaded;
    assert(terminal.disposed, 'Reload left the old PTY alive');
    assert.throws(() => getOwnedSession(sessionId, contents));
    assert(!manager.pendingListeners.has('idle-reload-test'));
    console.log('PASS PTY and topic cleanup on document reload');
  } finally {
    killAllSessions();
    await require(path.join(codeRoot, 'electron/ai/piMcp.cjs')).closeAllTopicMcp();
    ssh.close();
    win.destroy();
  }
}).then(() => {
  console.log('PASS Pi Electron smoke');
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
}).finally(() => { clearTimeout(timeout); provider.close(); });
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
