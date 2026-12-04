const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

it('refreshes changed bundled skill instructions even at the same app version', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktopfairy-builtin-skills-'));
  const source = path.join(root, 'resources', 'agent-skills', 'find-skills');
  const target = path.join(root, '.agents', 'skills', 'find-skills');
  const modulePath = require.resolve('./builtinSkills.cjs');
  const originalHome = os.homedir;
  const originalLoad = Module._load;
  const cached = require.cache[modulePath];
  const version = '0.6.0';
  try {
    fs.mkdirSync(source, { recursive: true });
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(source, 'SKILL.md'), 'Use DesktopFairy Skills');
    fs.writeFileSync(path.join(target, 'SKILL.md'), 'Use npx');
    fs.writeFileSync(path.join(target, '.version'), version);
    os.homedir = () => root;
    Module._load = function (id, parent, ...args) {
      if (id === 'electron' && parent?.filename === modulePath) {
        return { app: { getAppPath: () => root, getVersion: () => version } };
      }
      return originalLoad.call(this, id, parent, ...args);
    };
    delete require.cache[modulePath];
    const { installBuiltinSkills } = require(modulePath);

    expect(await installBuiltinSkills()).toEqual({ installed: 1 });
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('Use DesktopFairy Skills');
    expect(await installBuiltinSkills()).toEqual({ installed: 0 });

    fs.writeFileSync(path.join(source, 'SKILL.md'), 'Revised tool instructions');
    expect(await installBuiltinSkills()).toEqual({ installed: 1 });
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('Revised tool instructions');
  } finally {
    Module._load = originalLoad;
    os.homedir = originalHome;
    if (cached) require.cache[modulePath] = cached;
    else delete require.cache[modulePath];
    fs.rmSync(root, { recursive: true, force: true });
  }
});
