const fs = require('fs');
const os = require('os');
const path = require('path');
const { shell, dialog, BrowserWindow } = require('electron');

const VERSION_FILE = '.version';
const PROTECTED_BUILTIN_SKILLS = new Set(['find-skills', 'skill-creator']);

function getSkillsDir() {
  const dir = path.join(os.homedir(), '.agents', 'skills');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function isSkillId(id) {
  return typeof id === 'string' && !!id && id !== '.' && id !== '..' && !/[/\\\0]/.test(id);
}

function resolveSkillFile(root, id) {
  if (!isSkillId(id)) throw new Error('技能 id 无效');
  const skillFile = path.join(root, id, 'SKILL.md');
  if (!fs.statSync(skillFile).isFile()) throw new Error('SKILL.md 不是普通文件');
  return skillFile;
}

function readSkill(sdk, skillFile, id) {
  const { frontmatter, body } = sdk.parseFrontmatter(fs.readFileSync(skillFile, 'utf8'));
  return {
    id,
    folderName: id,
    name: typeof frontmatter.name === 'string' && frontmatter.name.trim() ? frontmatter.name : id,
    description: typeof frontmatter.description === 'string' ? frontmatter.description.replace(/\s+/g, ' ').trim() : '',
    disableModelInvocation: frontmatter['disable-model-invocation'] === true,
    body: body.trim(),
  };
}

async function scanSkills(root = getSkillsDir()) {
  const sdk = await import('@earendil-works/pi-coding-agent');
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const id = entry.name;
    try {
      const file = resolveSkillFile(root, id);
      const { name, description } = readSkill(sdk, file, id);
      skills.push({
        id, folderName: id, name, description,
        isBuiltin: PROTECTED_BUILTIN_SKILLS.has(id) || fs.existsSync(path.join(root, id, VERSION_FILE)),
      });
    } catch { /* Missing or invalid SKILL.md. */ }
  }
  return skills;
}

function loadPiSkills(sdk, enabledIds, root) {
  const ids = new Set(enabledIds);
  if (!ids.size) return { skills: [], diagnostics: [] };
  const directory = root || getSkillsDir();
  const skillPaths = [];
  for (const id of ids) {
    try {
      skillPaths.push(resolveSkillFile(directory, id));
    } catch { /* An enabled skill can be removed or no longer readable. */ }
  }
  return sdk.loadSkills({ cwd: directory, agentDir: path.dirname(directory), includeDefaults: false, skillPaths });
}

/** Read explicitly selected skills for this request, before starting any model/tool work. */
async function loadSelectedSkills(rawIds, root) {
  if (rawIds !== undefined && (!Array.isArray(rawIds) || rawIds.some((id) => typeof id !== 'string'))) {
    return { errors: { selection: '技能选择格式无效，请重新选择。' }, ids: [], prompt: '' };
  }
  const ids = [...new Set(rawIds || [])];
  if (!ids.length) return { ids, errors: {}, prompt: '' };
  const directory = root || getSkillsDir();
  const sdk = await import('@earendil-works/pi-coding-agent');
  const errors = Object.create(null);
  const blocks = [];
  for (const id of ids) {
    if (!isSkillId(id)) {
      errors[id || 'selection'] = '技能 id 无效，请移除后重新选择。';
      continue;
    }
    try {
      const skillFile = resolveSkillFile(directory, id);
      const { name, body } = readSkill(sdk, skillFile, id);
      if (!body) throw new Error('技能正文为空');
      blocks.push(`### ${name} (${id})\n文件：${skillFile}\n相对资源路径以此文件所在目录为准。\n\n${body}`);
    } catch (e) {
      errors[id] = `无法加载技能「${id}」：${e.code === 'ENOENT' ? '文件已不存在' : e.message}。请修复或移除后重试。`;
    }
  }
  return {
    ids,
    errors,
    prompt: Object.keys(errors).length || !ids.length ? '' :
      `## 用户本轮明确选择的技能\n以下技能正文已由程序加载，无需再次调用 Skills 加载。请结合本轮任务遵循全部所选技能，合理安排执行顺序。此选择仅适用于本轮，不代表后续请求持续启用。\n\n${blocks.join('\n\n')}`,
  };
}

function getEnabledSkillSet(enabledSkillIds, sessionEnabledSkillIds) {
  const ids = sessionEnabledSkillIds || enabledSkillIds;
  if (ids instanceof Set) return ids;
  return new Set(Array.isArray(ids) ? ids : []);
}

async function resolveSkill(skillRef, deps = {}) {
  const enabled = getEnabledSkillSet(deps.enabledSkillIds, deps.sessionEnabledSkillIds);
  const needle = String(skillRef || '').trim().toLowerCase();
  if (!needle || !enabled.size) return null;
  const sdk = await import('@earendil-works/pi-coding-agent');
  const directory = getSkillsDir();
  for (const id of enabled) {
    try {
      const skillFile = resolveSkillFile(directory, id);
      const skill = readSkill(sdk, skillFile, id);
      if (skill.disableModelInvocation && !deps.selectedSkillIds?.includes(id)) continue;
      if (id.toLowerCase() === needle || skill.name.toLowerCase() === needle || skillFile === skillRef) {
        return { ...skill, skillFile };
      }
    } catch { /* The enabled skill is no longer available. */ }
  }
  return null;
}

function ok(data) {
  return JSON.stringify({ ok: true, ...data });
}

function fail(message) {
  return JSON.stringify({ ok: false, error: message });
}

async function executeSkillTool(args, deps = {}) {
  const skill = await resolveSkill(args?.skill, deps);
  if (!skill) {
    const id = String(args?.skill || '').trim();
    return fail(
      id
        ? `Skill not found or not enabled: ${id}. Enable it in Settings, or ask the user to invoke /${id}.`
        : 'Skill not found or not enabled.'
    );
  }

  let content = skill.body || '';
  if (args?.args) {
    content += `\n\n## Invocation context\n${String(args.args)}`;
  }

  return ok({
    skill: skill.id,
    name: skill.name,
    description: skill.description,
    path: skill.skillFile,
    content,
  });
}

function parseMarketplaceIdentifier(identifier) {
  if (typeof identifier !== 'string') return null;
  const match = /^([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+)[/@]([a-z0-9][a-z0-9._-]*)$/i.exec(identifier.trim());
  if (!match || /\/\.{1,2}$/.test(match[1])) return null;
  return { repo: match[1], skill: match[2] };
}

async function searchMarketplace(query, signal) {
  const { searchSkills } = await import('skills');
  const { skills } = await searchSkills(query, { limit: 20, signal });
  const results = [];
  for (const hit of skills) {
    const source = parseMarketplaceIdentifier(hit.source);
    if (source) results.push({
      name: hit.name,
      identifier: hit.source,
      source: source.repo,
      installs: hit.installs ?? 0,
    });
  }
  return ok({
    query,
    results,
    message: results.length
      ? `Found ${results.length} skill(s). Use Skills install with identifier.`
      : `No skills found for "${query}".`,
  });
}

async function installSkillFromIdentifier(identifier, signal) {
  const source = parseMarketplaceIdentifier(identifier);
  if (!source) throw new Error('identifier must be owner/repo@skill or owner/repo/skill');
  const skillsDir = getSkillsDir();
  const { installSkills } = await import('skills');
  const deadline = AbortSignal.timeout(120_000);
  const result = await installSkills(source.repo, {
    scope: 'global',
    agents: ['pi'],
    skills: [source.skill],
    mode: 'copy',
    // The app manages removals for both marketplace and manually imported skills.
    lockfile: false,
    telemetry: false,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (result.failed.length || result.installed.length !== 1) {
    throw new Error(result.failed.map(({ message }) => message).join('\n') || 'Skills SDK did not install the requested skill');
  }

  const [target] = result.installed;
  const installedPath = path.resolve(target.path);
  const folderName = path.basename(installedPath);
  if (path.dirname(installedPath) !== path.resolve(skillsDir)) {
    throw new Error('Skills SDK returned a path outside the Pi skills directory');
  }
  return { ...(await skillDescriptorFromDir(installedPath, folderName)), path: installedPath };
}

async function initSkillFolder(name) {
  const folderName = String(name || '').trim();
  if (!folderName) throw new Error("'name' is required for init");
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(folderName)) {
    throw new Error('Skill folder name must be alphanumeric with hyphens/underscores');
  }

  const skillDir = path.join(getSkillsDir(), folderName);
  if (fs.existsSync(skillDir)) {
    const entries = fs.readdirSync(skillDir);
    if (entries.length > 0) {
      throw new Error(
        `Directory "${skillDir}" already exists and is non-empty. Choose a different name or remove it first.`
      );
    }
  } else {
    fs.mkdirSync(skillDir, { recursive: true });
  }

  return {
    folderName,
    path: skillDir,
    message: [
      `Skill directory ready at: ${skillDir}`,
      'Write SKILL.md and supporting files (scripts/, references/, assets/) into this directory.',
      `When ready, call Skills with action "register" and name "${folderName}".`,
    ].join('\n'),
  };
}

async function skillDescriptorFromDir(skillDir, folderName) {
  const sdk = await import('@earendil-works/pi-coding-agent');
  const { name, description } = readSkill(sdk, path.join(skillDir, 'SKILL.md'), folderName);
  return { id: folderName, folderName, name, description };
}

async function importSkillFromDirectory(sourcePath) {
  const source = path.resolve(String(sourcePath || '').trim());
  if (!source) throw new Error('未选择目录');

  let stat;
  try {
    stat = fs.statSync(source);
  } catch {
    throw new Error('无法读取所选路径');
  }
  if (!stat.isDirectory()) {
    throw new Error('请选择技能文件夹（目录）');
  }

  const skillMd = path.join(source, 'SKILL.md');
  if (!fs.existsSync(skillMd)) {
    throw new Error('所选目录不是技能目录（缺少 SKILL.md）');
  }

  const folderName = path.basename(source);
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(folderName)) {
    throw new Error('技能文件夹名须为字母数字，可含连字符或下划线');
  }

  const skillsRoot = path.resolve(getSkillsDir());
  const dest = path.join(skillsRoot, folderName);

  const descriptor = await skillDescriptorFromDir(source, folderName);
  if (source === dest) return descriptor;

  if (fs.existsSync(dest)) {
    fs.rmSync(dest, { recursive: true, force: true });
  }
  fs.cpSync(source, dest, { recursive: true });

  return descriptor;
}

async function registerSkillFolder(name, deps = {}) {
  const folderName = String(name || '').trim();
  if (!isSkillId(folderName)) throw new Error('Invalid skill id for register');

  const skillDir = path.join(getSkillsDir(), folderName);
  const skillMd = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(skillMd)) {
    throw new Error(`No SKILL.md found in "${skillDir}". Call init first and write SKILL.md.`);
  }

  resolveSkillFile(getSkillsDir(), folderName);
  const descriptor = await skillDescriptorFromDir(skillDir, folderName);
  if (deps.sessionEnabledSkillIds instanceof Set) {
    deps.sessionEnabledSkillIds.add(folderName);
  }

  return {
    ...descriptor,
    path: skillDir,
    enabled: false,
    message: `Skill "${descriptor.name}" registered. Not added to context; you may load it this turn. Afterwards enable it in Settings or invoke /${folderName}.`,
  };
}

/** Remove a skill folder by id. Throws on protected builtins / invalid ids / missing folders. */
function removeSkillFolder(id) {
  const name = String(id || '').trim();
  if (PROTECTED_BUILTIN_SKILLS.has(name)) {
    throw new Error('内置技能不可删除');
  }
  // Folder id must be a plain directory name: no traversal, no absolute paths, no separators.
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || /(^|\/)\.\.?(\/|$)/.test(name)) {
    throw new Error('非法技能目录名');
  }
  const skillsDir = getSkillsDir();
  const target = path.resolve(skillsDir, name);
  if (target !== path.join(skillsDir, name) || !target.startsWith(skillsDir + path.sep)) {
    throw new Error('非法技能目录名');
  }
  if (!fs.existsSync(target)) {
    throw new Error('技能目录不存在: ' + name);
  }
  fs.rmSync(target, { recursive: true, force: true });
  return name;
}

async function executeSkillsTool(args, deps = {}) {
  const action = args?.action;
  const enabled = getEnabledSkillSet(deps.enabledSkillIds, deps.sessionEnabledSkillIds);

  switch (action) {
    case 'load':
      return executeSkillTool(args, deps);
    case 'list': {
      const all = await scanSkills();
      const items = all.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        path: path.join(getSkillsDir(), s.folderName),
        enabled: enabled.has(s.id),
        isBuiltin: !!s.isBuiltin,
      }));
      return ok({ skills: items, skillsDir: getSkillsDir() });
    }
    case 'search':
      if (typeof args?.query !== 'string' || !args.query.trim()) return fail("'query' is required for search");
      return searchMarketplace(args.query.trim(), deps.signal);
    case 'install': {
      if (!args?.identifier) return fail("'identifier' is required for install");
      const installed = await installSkillFromIdentifier(args.identifier, deps.signal);
      if (deps.sessionEnabledSkillIds instanceof Set) {
        deps.sessionEnabledSkillIds.add(installed.id);
      }
      return ok({
        ...installed,
        enabled: false,
        message: `Skill installed to ${installed.path}. Not added to context; you may load it this turn. Afterwards enable it in Settings or invoke /${installed.id}.`,
      });
    }
    case 'remove': {
      const id = String(args?.name || args?.identifier || '').trim();
      if (!id) return fail("'name' (skill folder id) is required for remove");
      try {
        removeSkillFolder(id);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      if (deps.sessionEnabledSkillIds instanceof Set) {
        deps.sessionEnabledSkillIds.delete(id);
      }
      return ok({ removed: id, message: `Skill ${id} removed.` });
    }
    case 'init': {
      if (!args?.name) return fail("'name' is required for init");
      try {
        const result = await initSkillFolder(args.name);
        return ok(result);
      } catch (err) {
        return fail(String(err?.message || err));
      }
    }
    case 'register': {
      if (!args?.name) return fail("'name' is required for register");
      try {
        const result = await registerSkillFolder(args.name, deps);
        return ok(result);
      } catch (err) {
        return fail(String(err?.message || err));
      }
    }
    default:
      return fail('Unknown action; use load/list/search/install/remove/init/register');
  }
}

function registerAgentSkillHandlers(ipcMain) {
  ipcMain.handle('agent:skills:scan', async () => {
    return (await scanSkills()).map(({ id, name, description, folderName, isBuiltin }) => ({
      id,
      name,
      description,
      folderName,
      isBuiltin: !!isBuiltin,
    }));
  });
  ipcMain.handle('agent:skills:remove', async (_event, { id }) => {
    if (!id) throw new Error('id required');
    const removed = removeSkillFolder(String(id));
    return { ok: true, removed };
  });

  ipcMain.handle('agent:skills:open_dir', async () => {
    const dir = getSkillsDir();
    await shell.openPath(dir);
    return dir;
  });

  ipcMain.handle('agent:skills:import_directory', async (event) => {
    const win = event.sender
      ? BrowserWindow.fromWebContents(event.sender)
      : null;
    const result = await dialog.showOpenDialog(win || undefined, {
      title: '选择技能目录',
      properties: ['openDirectory'],
      defaultPath: getSkillsDir(),
    });
    if (result.canceled || !result.filePaths?.[0]) {
      return { canceled: true };
    }
    try {
      const skill = await importSkillFromDirectory(result.filePaths[0]);
      return { skill };
    } catch (err) {
      return { error: String(err?.message || err) };
    }
  });
}

module.exports = {
  registerAgentSkillHandlers,
  scanSkills,
  loadSelectedSkills,
  loadPiSkills,
  getSkillsDir,
  executeSkillsTool,
};
