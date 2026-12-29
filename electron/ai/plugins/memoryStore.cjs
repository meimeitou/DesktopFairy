const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { piChatPath } = require('../piChatPaths.cjs');
const { hostFingerprint } = require('../../chatSessionService.cjs');
const settings = require('../../settingsSnapshot.cjs');

const MEMORY_PATH = 'bundled:pi-memory';
const LEGACY_PATH = 'bundled:pi-preferences';
const LOCAL_HOST = { id: 'local', name: '本机' };
const DEFAULTS = { confirm: true, allowGlobal: true, localDefault: 'global', hostDefault: 'host' };

function isMemory(entry) {
  return entry?.path === MEMORY_PATH || entry?.path === LEGACY_PATH || /^npm:pi-memory(?:@|$)/.test(entry?.source);
}
function enabled(snapshot) {
  const entries = snapshot?.piExtensions ?? [];
  return (entries.find(e => e.path === MEMORY_PATH) ?? entries.find(isMemory))?.enabled !== false;
}
function hostTarget(id, fingerprint, name) {
  const key = createHash('sha256').update(fingerprint).digest('hex');
  return { id: 'host:' + id + ':' + key, name };
}
function memoryContext(environment, topicId, agent, topic) {
  const { context, hostRuntime: runtime, memoryHost } = environment;
  let host = null;
  if (context !== 'local') {
    if (runtime?.selectedHosts?.length > 1) {
      // No single host owns a multi-host task. Share only non-host context.
      return { topicId, agentId: agent.id, host: { id: '', name: '多台主机' }, readOnly: true };
    }
    if (memoryHost) host = memoryHost;
    else if (runtime?.hostId) {
      const fingerprint = runtime.fingerprintOf?.(runtime.hostId);
      if (!fingerprint) return null;
      host = hostTarget(runtime.hostId, fingerprint, runtime.hostName || '主机');
    } else if (context === 'terminal-local') host = LOCAL_HOST;
    else return null;
  }
  return { topicId, agentId: agent.id, agentName: agent.name, host, from: [agent.name, topic?.name || host?.name].filter(Boolean).join(' · ') || '对话' };
}

function inScope(item, context, policy) {
  if (item.removed) return false;
  switch (item.scope) {
    case 'global': return !context.host || policy.allowGlobal;
    case 'agent': return !!item.target && item.target === context.agentId;
    case 'host': return !!item.target && item.target === context.host?.id;
    case 'project': return !!item.target && item.target === context.projectId;
    default: return false;
  }
}

function validText(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 800) throw new Error('记忆内容需要 1 到 800 个字符');
  return value.trim();
}

// A single atomic Markdown library. Scope metadata belongs to the host adapter.
// The upstream extension gets only the current conversation's projection.
function encode(data) {
  const { items, ...meta } = data;
  const comment = value => '<!-- ' + JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e') + ' -->';
  return ['# DesktopFairy · pi-memory', comment(meta), ...items.map(({ text, ...item }) =>
    comment(item) + '\n' + text.split('\n').map(line => '> ' + line).join('\n'))].join('\n\n') + '\n';
}
function decode(raw) {
  const [heading, header, ...blocks] = raw.trimEnd().split('\n\n');
  function parse(line) {
    if (!line?.startsWith('<!-- ') || !line.endsWith(' -->')) throw new Error('记忆库格式错误');
    return JSON.parse(line.slice(5, -4));
  }
  if (heading !== '# DesktopFairy · pi-memory') throw new Error('无法识别记忆库');
  const meta = parse(header);
  const items = blocks.map(block => {
    const [line, ...body] = block.split('\n');
    if (!body.length || body.some(s => !s.startsWith('> '))) throw new Error('记忆内容格式错误');
    return { ...parse(line), text: body.map(s => s.slice(2)).join('\n') };
  });
  return { ...meta, items };
}

function createMemoryStore({ directory, getSettings = settings.getSnapshot, notify = () => {} }) {
  const file = path.join(directory, 'pi-memory', 'library.md');
  function write(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(tmp, encode(data), { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
    notify();
  }
  function read() {
    if (fs.existsSync(file)) return decode(fs.readFileSync(file, 'utf8'));
    const data = { policy: { ...DEFAULTS }, projects: [], bindings: [], items: [] };
    const legacy = path.join(directory, 'preferences.json');
    if (fs.existsSync(legacy)) {
      const prev = JSON.parse(fs.readFileSync(legacy, 'utf8'));
      data.policy.confirm = prev.confirm !== false;
      data.items = prev.items.map(({ id, text }) => ({
        id, text: validText(text), scope: 'global', target: '', label: '全局共享',
        from: '原偏好记忆', updated: Date.now(), removed: false,
      }));
      // Do not make historical local-only preferences available to remote chats silently.
      if (data.items.length) data.policy.allowGlobal = false;
      write(data);
    }
    return data;
  }
  function snapshot(data = read()) {
    const config = getSettings() ?? {};
    const agents = (config.agents ?? []).map(({ id, name }) => ({ id, name }));
    const hosts = [LOCAL_HOST, ...(config.sshHosts ?? []).map(h => hostTarget(h.id, hostFingerprint(h), h.name || h.host))];
    // Quick connections are not in settings. Only offer previously recorded identities.
    const known = new Set(hosts.map(h => h.id));
    for (const item of data.items) {
      if (item.scope === 'host' && item.target.startsWith('host:quick:') && !known.has(item.target)) {
        hosts.push({ id: item.target, name: item.label });
        known.add(item.target);
      }
    }
    const labels = new Map([...agents, ...hosts, ...data.projects].map(t => [t.id, t.name]));
    const items = data.items.map(i => labels.has(i.target) ? { ...i, label: labels.get(i.target) } : i);
    return { ...data, enabled: enabled(config), items, agents, hosts };
  }
  function scopeFor(data, value, context) {
    const { scope, target } = value;
    if (scope === 'global') return { scope, target: '', label: '全局共享' };
    const list = { agent: data.agents, host: data.hosts, project: data.projects }[scope];
    const match = (Array.isArray(list) && list.find(t => t.id === target)) ||
      (scope === 'host' && context?.host?.id === target && context?.host);
    if (!match) throw new Error('所选范围已不存在，请重新选择');
    return { scope, target, label: match.name };
  }
  function change(action, value = {}, context) {
    const data = read();
    const found = data.items.find(i => i.id === value.id);
    if (action === 'save') {
      if (value.id && (!found || found.removed)) throw new Error('这条记忆已被删除');
      const text = validText(value.text);
      const catalog = snapshot(data);
      const unchanged = found && value.scope === found.scope && value.target === found.target;
      const range = unchanged
        ? { scope: found.scope, target: found.target, label: catalog.items.find(i => i.id === found.id).label }
        : scopeFor(catalog, value, context);
      const duplicate = data.items.find(i => !i.removed && i.scope === range.scope && i.target === range.target && i.text === text && i.id !== found?.id);
      if (duplicate) {
        if (context) return duplicate;
        throw new Error('该范围内已有相同记忆');
      }
      const item = {
        author: found?.author || (context?.agentId ? { id: context.agentId, name: context.agentName } : undefined),
        id: found?.id || randomUUID(), text, ...range, from: found?.from || context?.from || '手动添加',
        updated: Date.now(), removed: false,
      };
      data.items = [item, ...data.items.filter(i => i !== found)];
      write(data);
      return item;
    } else if (action === 'delete' || action === 'restore') {
      if (!found) throw new Error('记忆不存在');
      if (action === 'restore' && data.items.some(i => !i.removed && i !== found && i.scope === found.scope &&
        i.target === found.target && i.text === found.text)) throw new Error('该范围内已有相同记忆');
      found.removed = action === 'delete';
      found.updated = Date.now();
      data.items = [found, ...data.items.filter(i => i !== found)];
    } else if (action === 'policy') {
      const { key, setting } = value;
      const choices = { confirm: [true, false], allowGlobal: [true, false], localDefault: ['global', 'agent'], hostDefault: ['host', 'global', 'agent'] };
      if (!Object.hasOwn(choices, key) || !choices[key].includes(setting)) throw new Error('记忆设置无效');
      data.policy[key] = setting;
    } else if (action === 'project') {
      const name = validText(value.name);
      if (name.length > 80 || /[\r\n]/.test(name)) throw new Error('项目名称需要 1 到 80 个字符');
      if (data.projects.some(p => p.name === name)) throw new Error('项目名称已存在');
      data.projects.push({ id: randomUUID(), name });
    } else if (action === 'bind') {
      const { topicId, projectId } = value;
      if (typeof topicId !== 'string' || !topicId || (projectId && !data.projects.some(p => p.id === projectId))) throw new Error('对话或项目无效');
      data.bindings = data.bindings.filter(b => b.topicId !== topicId);
      if (projectId) data.bindings.push({ topicId, projectId });
    } else throw new Error('不支持的记忆操作');
    write(data);
  }
  function view(context) {
    const data = read();
    const projectId = data.bindings.find(b => b.topicId === context.topicId)?.projectId;
    const current = { ...context, projectId };
    return { policy: data.policy, items: data.items.filter(i => inScope(i, current, data.policy)), projectId };
  }
  return { snapshot, change, view, enabled: () => enabled(getSettings()) };
}

let shared;
function memoryStore() {
  return shared ??= createMemoryStore({
    directory: piChatPath('plugins'),
    notify: () => {
      for (const win of require('electron').BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && win.webContents.getURL().includes('window=chat')) win.webContents.send('pi:memory:updated');
      }
    },
  });
}
module.exports = { memoryStore, createMemoryStore, memoryContext, isMemory, enabled, hostTarget, LOCAL_HOST, inScope };
