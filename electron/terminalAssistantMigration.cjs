const fs = require('fs');
const path = require('path');

const PERSONAL_ASSISTANT_ID = 'personal-assistant';
const LEGACY_ASSISTANT_IDS = new Set(['terminal-assistant', 'host-assistant']);

function isLegacyAssistant(agent) {
  return Boolean(
    agent &&
    (LEGACY_ASSISTANT_IDS.has(agent.id) ||
      agent.builtinRole === 'terminal-assistant' ||
      agent.builtinRole === 'host-assistant'),
  );
}

function stripSceneGatedTools(agent) {
  const disabledToolIds = Array.isArray(agent.disabledToolIds)
    ? agent.disabledToolIds.filter((id) => id !== 'Terminal')
    : agent.disabledToolIds;
  const toolOverrides = agent.toolOverrides && typeof agent.toolOverrides === 'object'
    ? Object.fromEntries(Object.entries(agent.toolOverrides).filter(([id]) => id !== 'Terminal'))
    : agent.toolOverrides;
  const next = { ...agent, disabledToolIds };
  delete next.user;
  if (toolOverrides) next.toolOverrides = toolOverrides;
  if (agent.id === PERSONAL_ASSISTANT_ID && !next.toolOverrides) next.toolOverrides = {};
  return next;
}

function migrateTerminalSettings(settings) {
  const next = { ...settings };
  const agents = Array.isArray(settings.agents) ? settings.agents : [];
  next.agents = agents.filter((agent) => agent && !isLegacyAssistant(agent)).map(stripSceneGatedTools);
  if (LEGACY_ASSISTANT_IDS.has(next.activeChatAgentId)) {
    next.activeChatAgentId = PERSONAL_ASSISTANT_ID;
  }
  if (next.agent && typeof next.agent === 'object') {
    next.agent = { ...next.agent };
    delete next.agent.user;
  }
  delete next.terminalAgentId;
  delete next.terminalAssistantMigrationSource;
  next.terminalAssistantVersion = 2;
  return next;
}

function migrateTerminalTopics(store) {
  let changed = false;
  const topics = (store.topics || []).map((topic) => {
    if (topic && LEGACY_ASSISTANT_IDS.has(topic.agentId)) {
      changed = true;
      return { ...topic, agentId: PERSONAL_ASSISTANT_ID };
    }
    return topic;
  });
  return changed ? { ...store, topics } : store;
}

function backupFile(file) {
  if (!fs.existsSync(file)) return;
  const dir = path.join(path.dirname(file), 'terminal-assistant-migration-v1');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, path.basename(file));
  if (!fs.existsSync(target)) {
    // 原子备份：先写临时名再 rename。copyFileSync 中途崩溃留下的部分文件
    // 不会占用最终名，重试仍能重备。
    const tmp = `${target}.tmp`;
    fs.copyFileSync(file, tmp);
    fs.renameSync(tmp, target);
  }
  fs.chmodSync(target, 0o600);
}

function backupRendererSettings(settingsFile, original) {
  const dir = path.join(path.dirname(settingsFile), 'terminal-assistant-migration-v1');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, 'renderer-settings.json');
  if (!fs.existsSync(target)) fs.writeFileSync(target, JSON.stringify(original, null, 2), { flag: 'wx', mode: 0o600 });
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.terminal-migration.tmp`;
  const fd = fs.openSync(temp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(value, null, 2));
    fs.fsyncSync(fd); // rename 前落盘，断电不留下空/半写的目标文件
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, file);
}

/** Backup both originals before either write. Safe to retry after interruption. */
function migrateTerminalFiles(settingsFile, topicsFile, redactSettings) {
  const settings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : null;
  const store = fs.existsSync(topicsFile) ? JSON.parse(fs.readFileSync(topicsFile, 'utf8')) : null;
  const nextSettings = settings && migrateTerminalSettings(settings);
  const nextStore = store && migrateTerminalTopics(store);
  const settingsChanged = settings && JSON.stringify(settings) !== JSON.stringify(nextSettings);
  if (!settingsChanged && store === nextStore) return;
  if (settings && redactSettings) {
    const backup = path.join(path.dirname(settingsFile), 'terminal-assistant-migration-v1', path.basename(settingsFile));
    if (!fs.existsSync(backup)) atomicWrite(backup, redactSettings(settings));
  } else {
    backupFile(settingsFile);
  }
  backupFile(topicsFile);
  if (store !== nextStore) atomicWrite(topicsFile, nextStore);
  if (settingsChanged) atomicWrite(settingsFile, nextSettings);
}

module.exports = { migrateTerminalSettings, migrateTerminalTopics, migrateTerminalFiles, backupFile, backupRendererSettings, atomicWrite };
