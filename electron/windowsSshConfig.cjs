// Import data only. Never invoke ssh.exe, follow Include or run config commands.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const { homedir } = require('node:os');
const { win32 } = require('node:path');
const { windowsResourcePath } = require('./windowsPaths.cjs');

const supported = new Set(['hostname', 'user', 'port', 'identityfile', 'identitiesonly', 'proxyjump', 'proxycommand']);
const withoutNone = value => /^none$/i.test(value) ? undefined : value;

function readValue(raw) {
  // Preserve native backslashes, including the leading pair in UNC paths.
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '"') quoted = !quoted;
    if (!quoted && raw[i] === '#' && (!i || /\s/.test(raw[i - 1]))) {
      raw = raw.slice(0, i).trimEnd();
      break;
    }
  }
  if (quoted) throw Error('引号未闭合');
  return raw.replace(/^"([^"]*)"$/, '$1');
}

function readBlocks(text) {
  const aliases = new Map();
  let block = { patterns: ['*'], options: {}, order: 0 };
  const defaults = [block];
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-z]+)(?:\s*=\s*|\s+|$)(.*)$/i.exec(line.trim());
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (key === 'include' || key === 'match') throw Error('请单独选择不含 Include 或 Match 的配置文件');
    if (key !== 'host' && !supported.has(key)) continue;
    const value = readValue(match[2]);
    if (!value) throw Error(match[1] + ' 缺少值');
    if (key === 'host') {
      const patterns = value.split(/\s+/);
      block = { patterns, options: {}, order: block.order + 1 };
      if (patterns.some(p => !p.startsWith('!') && /[*?]/.test(p))) defaults.push(block);
      for (const name of patterns) {
        if (!/^!?[\p{L}\p{N}._:*?-]+$/u.test(name)) throw Error('不支持的 Host 格式');
        if (/^!|[*?]/.test(name)) continue;
        const key = name.toLowerCase();
        if (!aliases.has(key)) aliases.set(key, { name, blocks: [] });
        aliases.get(key).blocks.push(block);
      }
    } else {
      // First value wins. Multiple independent keys cannot be represented by one host.
      if (key === 'identityfile' && block.options[key] && block.options[key] !== value) {
        block.options.multipleKeys = true;
      }
      block.options[key] ??= value;
    }
  }
  return { aliases, defaults };
}

function matches(patterns, name) {
  let accepted = false;
  for (const pattern of patterns) {
    const excluded = pattern.startsWith('!');
    const glob = (excluded ? pattern.slice(1) : pattern).toLowerCase();
    if (glob !== name && glob !== '*' && !(/[*?]/.test(glob) && win32.matchesGlob(name, glob))) continue;
    if (excluded) return false;
    accepted = true;
  }
  return accepted;
}

function portNumber(value) {
  if (value === undefined) return 22;
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) throw Error('端口无效');
  return Number(value);
}

function parseWindowsSshConfig(text, group, home) {
  const { aliases, defaults } = readBlocks(text);
  function resolve(name, user, port, fallbackUser) {
    const options = {};
    const key = name.toLowerCase();
    // Merge only relevant blocks, preserving file order even for Host * defaults.
    const blocks = new Set([...defaults, ...(aliases.get(key)?.blocks || [])]);
    for (const block of [...blocks].sort((a, b) => a.order - b.order)) {
      if (!matches(block.patterns, key)) continue;
      for (const [field, value] of Object.entries(block.options)) options[field] ??= value;
    }
    if (withoutNone(options.proxycommand)) throw Error('不支持 ProxyCommand');
    if (options.multipleKeys) throw Error('同一主机配置了多把私钥');
    const host = options.hostname || name;
    const login = user || options.user || fallbackUser;
    if (!login || /[\s@"\x00-\x1f]/.test(login)) throw Error('缺少有效用户名');
    if (!/^[\p{L}\p{N}._:-]+$/u.test(host)) throw Error('主机地址无效');
    if (/^none$/i.test(options.identityfile)) throw Error('不支持 IdentityFile none');
    const identity = options.identityfile;
    if (!identity && /^yes$/i.test(options.identitiesonly)) throw Error('需要指定 IdentityFile');
    const privateKeyPath = identity ? win32.normalize(windowsResourcePath(identity, home)) : undefined;
    return {
      host, user: login, port: portNumber(port ?? options.port),
      authMethod: privateKeyPath ? 'privateKey' : 'auto', privateKeyPath,
      proxyJump: withoutNone(options.proxyjump),
    };
  }

  const hosts = [], warnings = [];
  for (const { name } of aliases.values()) {
    try {
      const target = resolve(name);
      if (target.proxyJump) {
        const jump = /^(?:([^@\s,]+)@)?([^@:\s,]+)(?::(\d+))?$/.exec(target.proxyJump);
        if (!jump) throw Error('仅支持单个跳板机');
        const via = resolve(jump[2], jump[1], jump[3], target.user);
        if (via.proxyJump) throw Error('不支持多级跳板');
        target.proxyJump = via.user + '@' + via.host + ':' + via.port;
        target.proxyJumpAuthMethod = via.authMethod;
        target.proxyJumpPrivateKeyPath = via.privateKeyPath;
      }
      hosts.push({ id: 'cfg_' + randomUUID(), name, group, ...target });
    } catch (error) {
      warnings.push(name + '：' + error.message);
    }
  }
  return { hosts, warnings };
}

async function pickWindowsSshConfigs(dialog, home = homedir()) {
  const result = await dialog.showOpenDialog({
    title: '导入 SSH 配置',
    defaultPath: win32.join(home, '.ssh', 'config'),
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '所有文件', extensions: ['*'] }],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const hosts = [], warnings = [];
  for (const file of result.filePaths) {
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size > 512 * 1024) throw Error('请选择不超过 512 KB 的配置文件');
      const bytes = await fs.readFile(file);
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8';
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
      if (text.includes('\0')) throw Error('请使用 UTF-8 或带 BOM 的 UTF-16LE');
      const parsed = parseWindowsSshConfig(text, file, home);
      hosts.push(...parsed.hosts);
      warnings.push(...parsed.warnings);
    } catch (error) {
      warnings.push(win32.basename(file) + '：' + error.message);
    }
  }
  return { hosts, warnings };
}

module.exports = { parseWindowsSshConfig, pickWindowsSshConfigs };
