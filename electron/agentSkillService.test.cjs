const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadSelectedSkills, loadPiSkills, scanSkills, executeSkillsTool } = require('./agentSkillService.cjs');

let root;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'selected-skills-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
function skill(id, content) {
  fs.mkdirSync(path.join(root, id), { recursive: true });
  fs.writeFileSync(path.join(root, id, 'SKILL.md'), content);
}

it('loads every explicitly selected skill regardless of automatic discovery settings', async () => {
  skill('review', '---\nname: Review\ndescription: Review code\n---\nReview instructions');
  skill('pdf', 'PDF instructions');
  const result = await loadSelectedSkills(['review', 'pdf', 'review'], root);
  expect(result.errors).toEqual({});
  expect(result.ids).toEqual(['review', 'pdf']);
  expect(result.prompt).toContain('Review instructions');
  expect(result.prompt).toContain('PDF instructions');
  expect(result.prompt).toContain(path.join(root, 'review', 'SKILL.md'));
  expect(result.prompt).not.toContain('description: Review code');
});

it('rejects the whole selection if any file is missing, unreadable, or empty', async () => {
  skill('good', 'Good instructions');
  skill('empty', '---\nname: empty\n---\n');
  fs.mkdirSync(path.join(root, 'unreadable', 'SKILL.md'), { recursive: true });
  const result = await loadSelectedSkills(['good', 'missing', 'empty', 'unreadable'], root);
  expect(Object.keys(result.errors)).toEqual(['missing', 'empty', 'unreadable']);
  expect(result.prompt).toBe('');
});

it('rejects traversal and malformed selections without reading outside the skill directory', async () => {
  const result = await loadSelectedSkills(['../outside', '..', '/tmp/x', 'foo\\bar', 'bad\0id', '__proto__'], root);
  expect(Object.keys(result.errors)).toHaveLength(6);
  expect(result.prompt).toBe('');
  expect((await loadSelectedSkills('review', root)).errors.selection).toBeTruthy();
  expect((await loadSelectedSkills([4], root)).errors.selection).toBeTruthy();
});

it('reads fresh contents and never carries selection into the next request', async () => {
  skill('review', 'First version');
  expect((await loadSelectedSkills(['review'], root)).prompt).toContain('First version');
  skill('review', 'Second version');
  expect((await loadSelectedSkills(['review'], root)).prompt).toContain('Second version');
  expect(await loadSelectedSkills(undefined, root)).toEqual({ ids: [], errors: {}, prompt: '' });
  fs.rmSync(path.join(root, 'review'), { recursive: true });
  expect((await loadSelectedSkills(['review'], root)).errors.review).toContain('文件已不存在');
});

it('uses Pi validation and the explicit allowlist for the model catalog', async () => {
  const sdk = await import('@earendil-works/pi-coding-agent');
  skill('visible', '---\nname: visible\ndescription: >-\n  Read &\n  review\n---\nInstructions');
  skill('disabled', '---\nname: disabled\ndescription: Hidden from this agent\n---\nInstructions');
  skill('manual', '---\nname: manual\ndescription: User invocation only\ndisable-model-invocation: true\n---\nManual instructions');
  skill('body-only', 'Explicit instructions');
  const { skills } = loadPiSkills(sdk, ['visible', 'manual', 'body-only', '../outside'], root);
  expect(skills.map(({ name }) => name)).toEqual(['visible', 'manual']);
  const prompt = sdk.formatSkillsForPrompt(skills);
  expect(prompt).toContain('Read &amp; review');
  expect(prompt).not.toMatch(/disabled|manual|body-only/);
  expect((await loadSelectedSkills(['manual', 'body-only'], root)).prompt).toContain('Manual instructions');
  expect(await scanSkills(root)).toContainEqual(expect.objectContaining({ id: 'visible', description: 'Read & review' }));
});

it('loads enabled skills installed as directory symlinks', async () => {
  const sdk = await import('@earendil-works/pi-coding-agent');
  const packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-package-'));
  try {
    fs.writeFileSync(path.join(packageDir, 'SKILL.md'), '---\nname: linked\ndescription: Linked skill fixture\n---\nLinked instructions');
    fs.symlinkSync(packageDir, path.join(root, 'linked'), 'dir');
    expect(loadPiSkills(sdk, ['linked'], root).skills.map(({ name }) => name)).toEqual(['linked']);
    expect((await loadSelectedSkills(['linked'], root)).prompt).toContain('Linked instructions');
    expect(await scanSkills(root)).toContainEqual(expect.objectContaining({ id: 'linked' }));
  } finally {
    fs.rmSync(packageDir, { recursive: true, force: true });
  }
});

it('loads enabled skills by their Pi catalog location and protects manual-only skills', async () => {
  const originalHome = os.homedir;
  const temporaryProfile = root;
  os.homedir = () => temporaryProfile;
  try {
    root = path.join(root, '.agents', 'skills');
    skill('listed', '---\nname: Listed\ndescription: Enabled skill\n---\nVisible instructions');
    skill('manual', '---\nname: Manual\ndescription: Selected only\ndisable-model-invocation: true\n---\nManual instructions');
    const deps = { enabledSkillIds: ['listed', 'manual'] };
    const load = async (skill, extra) => JSON.parse(await executeSkillsTool({ action: 'load', skill }, { ...deps, ...extra }));
    const location = path.join(root, 'listed', 'SKILL.md');
    expect(await load(location)).toMatchObject({ ok: true, path: location, content: 'Visible instructions' });
    expect(await load('manual')).toMatchObject({ ok: false });
    expect(await load('manual', { selectedSkillIds: ['manual'] })).toMatchObject({ ok: true, content: 'Manual instructions' });
  } finally {
    os.homedir = originalHome;
    root = temporaryProfile;
  }
});

it('rejects install selectors outside a single marketplace skill', async () => {
  for (const identifier of ['../../skill', 'owner/repo@*', 'owner/..@skill', 'https://example.org/repo@skill', 'owner/repo@--all', '/tmp/skill']) {
    await expect(executeSkillsTool({ action: 'install', identifier }))
      .rejects.toThrow('identifier must be owner/repo@skill');
  }
});
