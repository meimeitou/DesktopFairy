const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createPiLocalTools } = require('./piLocalTools.cjs');
const { getEnabledOpenAiToolDefinitions } = require('../agentBuiltinCatalog.cjs');

let base;
let savedBase;
let sdk;

beforeAll(async () => { sdk = await import('@earendil-works/pi-coding-agent'); });

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'df-pi-tools-'));
  savedBase = process.env.DF_AGENT_FS_BASE;
  process.env.DF_AGENT_FS_BASE = base;
});

afterEach(async () => {
  if (savedBase === undefined) delete process.env.DF_AGENT_FS_BASE;
  else process.env.DF_AGENT_FS_BASE = savedBase;
  await fs.rm(base, { recursive: true, force: true });
});

it('uses Pi file formats and keeps the selected local working directory', async () => {
  const tools = createPiLocalTools(sdk, { envVars: { DF_TOOL_FIXTURE: 'fixture' } });
  const run = async (name, args) => (await tools.get(name).execute(name, args)).content[0].text;
  await run('write', { path: 'notes/test.txt', content: '1: first\n2: second\n' });
  await run('edit', { path: 'notes/test.txt', edits: [{ oldText: '2: second', newText: '2: changed' }] });
  expect(await run('read', { path: 'notes/test.txt', offset: 2, limit: 1 })).toContain('2: changed');
  expect(await run('ls', { path: 'notes' })).toContain('test.txt');
  expect(await run('bash', { command: 'printf "%s " "$DF_TOOL_FIXTURE"; test -f notes/test.txt && printf yes' })).toContain('fixture yes');
});

it('rejects writes into app data through direct paths and symlinks', async () => {
  const data = path.join(base, 'app-data');
  await fs.mkdir(data);
  await fs.writeFile(path.join(data, 'untouched'), 'original');
  await fs.symlink(data, path.join(base, 'alias'));
  const tools = createPiLocalTools(sdk, { protectedDir: () => data });
  for (const target of ['app-data/untouched', 'alias/new/deep']) {
    await expect(tools.get('write').execute('w', { path: target, content: 'no' })).rejects.toThrow('应用数据目录');
  }
  await expect(tools.get('edit').execute('e', { path: 'alias/untouched', edits: [{ oldText: 'original', newText: 'no' }] })).rejects.toThrow('应用数据目录');
  expect(await fs.readdir(data)).toEqual(['untouched']);
  expect(await fs.readFile(path.join(data, 'untouched'), 'utf8')).toBe('original');
});

it('preserves find preferences and enforces plan and remote tool boundaries', () => {
  const names = (config, context) => getEnabledOpenAiToolDefinitions(config, context).map((t) => t.function.name);
  expect(names({ toolOverrides: { glob: false } }, 'local')).not.toContain('find');
  expect(names({ toolOverrides: { glob: false, find: true } }, 'local')).toContain('find');
  const plan = names({ chatMode: 'plan', toolOverrides: { bash: true } }, 'local');
  expect(plan).toEqual(expect.arrayContaining(['read', 'grep', 'find', 'ls']));
  expect(plan.some((name) => ['bash', 'edit', 'write'].includes(name))).toBe(false);
  expect(names({}, 'local')).toContain('bash');
  expect(createPiLocalTools(sdk, { context: 'terminal' }).size).toBeGreaterThan(0);
  expect(createPiLocalTools(sdk, { context: 'terminal-remote' }).size).toBeGreaterThan(0);
  expect(names({}, 'terminal')).toEqual(expect.arrayContaining(['read', 'grep', 'find', 'ls', 'Terminal']));
  expect(names({}, 'terminal-remote')).toEqual(expect.arrayContaining(['read', 'grep', 'find', 'ls', 'Terminal']));
  expect(names({}, 'terminal')).not.toContain('bash');
  expect(createPiLocalTools(sdk, { context: 'host' }).size).toBe(0);
  expect(names({}, 'host').some((name) => ['read', 'grep', 'find', 'ls'].includes(name))).toBe(false);
});
