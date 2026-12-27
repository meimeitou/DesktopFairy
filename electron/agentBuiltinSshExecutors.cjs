const { readSettings, writeSettings } = require('./settingsStorage.cjs');
const fs = require('fs');
const path = require('path');
const { tmpdir } = require('node:os');
const picomatch = require('picomatch');
const { createHash, randomUUID } = require('node:crypto');
const {
  MAX_READ_BYTES,
  GREP_CONTEXT_LINES,
  GREP_FILE_PAGE,
  GREP_TOTAL_CAP,
  GLOB_DEFAULT_LIMIT,
  GLOB_MAX_LIMIT,
  parseFindPattern,
  classifyBufferAsBinary,
} = require('./agentBuiltinFsUtils.cjs');


// electron is main-process-only; require lazily so node/vitest can load this module.
let _app = null;
function getApp() {
  if (_app === null) _app = require('electron').app;
  return _app;
}

function broadcastSettingsUpdated(settings, getWindows) {
  let revision;
  try {
    const { setSnapshot } = require('./settingsSnapshot.cjs');
    revision = setSnapshot(settings);
  } catch {
    /* optional */
  }
  const payload =
    typeof revision === 'number' ? { settings, revision } : settings;
  for (const win of getWindows?.() || []) {
    try {
      if (win && !win.isDestroyed()) {
        win.webContents.send('settings:updated', payload);
      }
    } catch {
      /* window gone */
    }
  }
}

function ok(data) {
  return JSON.stringify({ ok: true, ...data });
}

function fail(message) {
  return JSON.stringify({ ok: false, error: message });
}

// ssh_exec：在已保存的 SSH 主机上一次性执行命令（连接 → exec → 断开，非交互）。
// ---------------------------------------------------------------------------
// ssh_hosts: 管理已保存 SSH 主机（add/update/delete/list）。
// 凭据严格只读：仅可引用已有凭据 ID 或唯一名称，禁止任何内联密码/私钥字段，
// 返回值只含凭据 ID 和名称，绝不含 password/privateKeyPath。
// ---------------------------------------------------------------------------

const SSH_HOST_ALLOWED_FIELDS = [
  'name',
  'host',
  'port',
  'user',
  'authMethod',
  'credentialId',
  'group',
  'proxyJump',
  'proxyJumpAuthMethod',
  'proxyJumpCredentialId',
];
const SSH_HOST_FORBIDDEN_FIELDS = [
  'password',
  'privateKeyPath',
  'proxyJumpPassword',
  'proxyJumpPrivateKeyPath',
];

function sshHostProjection(h, credentialNameById) {
  return {
    id: h.id,
    name: h.name,
    host: h.host,
    port: h.port,
    user: h.user,
    authMethod: h.authMethod,
    credentialId: h.credentialId ?? null,
    credential: credentialNameById(h.credentialId),
    group: h.group ?? null,
    proxyJump: h.proxyJump ?? null,
    proxyJumpAuthMethod: h.proxyJumpAuthMethod ?? null,
    proxyJumpCredentialId: h.proxyJumpCredentialId ?? null,
    proxyJumpCredential: credentialNameById(h.proxyJumpCredentialId),
  };
}

/** Shared field validation for ssh_hosts add/update (both contexts). */
function validateSshHostFields(fields, creds) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return { error: 'fields 必须是对象' };
  }
  const keys = Object.keys(fields);
  const forbidden = keys.filter((k) => SSH_HOST_FORBIDDEN_FIELDS.includes(k));
  if (forbidden.length > 0) {
    return {
      error: `不允许通过 agent 设置内联凭据（${forbidden.join(', ')}），请引用已存在凭据的 credentialId`,
    };
  }
  const unknown = keys.filter((k) => !SSH_HOST_ALLOWED_FIELDS.includes(k));
  if (unknown.length > 0) {
    return {
      error: `未知字段：${unknown.join(', ')}。可用字段：${SSH_HOST_ALLOWED_FIELDS.join(', ')}`,
    };
  }
  if ('name' in fields) {
    const name = String(fields.name || '').trim();
    if (!name) return { error: 'name 不能为空' };
    fields.name = name;
  }
  if ('host' in fields && !String(fields.host || '').trim()) {
    return { error: 'host 不能为空' };
  } else if ('host' in fields) {
    fields.host = String(fields.host).trim();
  }
  if ('user' in fields && !String(fields.user || '').trim()) {
    return { error: 'user 不能为空' };
  } else if ('user' in fields) {
    fields.user = String(fields.user).trim();
  }
  if ('port' in fields) {
    const port = Number(fields.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { error: 'port 必须是 1–65535 的整数' };
    }
    fields.port = port;
  }
  for (const field of ['authMethod', 'proxyJumpAuthMethod']) {
    if (!(field in fields) || (field === 'proxyJumpAuthMethod' && fields[field] === null)) continue;
    if (!['auto', 'password', 'privateKey', 'agent'].includes(fields[field])) {
      return { error: `${field} 必须是 auto / password / privateKey / agent 之一` };
    }
  }
  for (const idField of ['credentialId', 'proxyJumpCredentialId']) {
    if (!(idField in fields) || fields[idField] === null) continue;
    const reference = typeof fields[idField] === 'string' ? fields[idField].trim() : '';
    if (!reference) return { error: `${idField} 必须是已有凭据的 ID、完整名称或 null` };
    const byId = creds.find((credential) => credential?.id === reference);
    if (byId) {
      fields[idField] = byId.id;
      continue;
    }
    const byName = creds.filter((credential) => credential?.id && credential.name === reference);
    if (byName.length !== 1) {
      const details = byName.length ? '名称不唯一，请使用 ID' : '不存在';
      return { error: `${idField} "${reference}" ${details}。请用 ssh_hosts(action="list") 查询凭据 ID 和名称` };
    }
    fields[idField] = byName[0].id;
  }
  if ('proxyJump' in fields && fields.proxyJump != null && typeof fields.proxyJump !== 'string') {
    return { error: 'proxyJump 必须是字符串（user@host 形式）' };
  }
  return { fields };
}

async function toolSshHosts(args, deps = {}) {
  const action = String(args?.action || '').trim();
  if (!['list', 'add', 'update', 'delete'].includes(action)) {
    return fail('action 必须是 list / add / update / delete 之一');
  }
  // 计划模式防御纵深：目录层不禁用本工具，由这里拦写操作。
  if (deps?.agentConfig?.chatMode === 'plan' && action !== 'list') {
    return fail('只读模式下仅支持 list 操作');
  }

  const { getSnapshot } = require('./settingsSnapshot.cjs');
  const live = getSnapshot();
  let settings = live;
  let settingsPath;
  if (!settings || (!deps.hostRuntime && action !== 'list')) {
    if (deps.hostRuntime && action !== 'list') return fail('设置尚未加载，请稍后重试');
    try {
      settingsPath = path.join(getApp().getPath('userData'), 'da_settings.json');
      settings = readSettings(settingsPath);
    } catch {
      return fail('Could not read settings');
    }
  }
  const hosts = Array.isArray(settings.sshHosts) ? settings.sshHosts : [];
  const creds = Array.isArray(settings.sshCredentials) ? settings.sshCredentials : [];
  const project = (host) => sshHostProjection(host, (id) => creds.find((c) => c?.id === id)?.name ?? null);
  if (action === 'list') {
    return ok({
      action,
      hosts: hosts.filter(Boolean).map(project),
      credentials: creds.filter((c) => c?.id && c?.name).map(({ id, name }) => ({ id, name })),
      message: hosts.length === 0 ? '暂无已保存主机' : `共 ${hosts.length} 台主机`,
    });
  }

  const host = typeof args.host === 'string' ? args.host.trim() : '';
  const hostId = typeof args.hostId === 'string' ? args.hostId.trim() : '';
  if (action !== 'add' && !host && !hostId) return fail('update/delete 需要目标主机的 hostId 或完整名称 host');
  let fields;
  if (action !== 'delete') {
    const input = args.fields;
    const v = validateSshHostFields(input && typeof input === 'object' && !Array.isArray(input) ? { ...input } : input, creds);
    if (v.error) return fail(v.error);
    fields = v.fields;
    if (action === 'add' && !['name', 'host', 'user'].every((key) => key in fields)) {
      return fail('add 需要在 fields 中提供 name、host 和 user');
    }
    if (action === 'update' && Object.keys(fields).length === 0) return fail('update 需要在 fields 中提供至少一个字段');
  }

  const success = (entry) => {
    const verb = { add: '新增', update: '更新', delete: '删除' }[action];
    return ok({ action, host: entry.name, hostEntry: project(entry), message: `已${verb}主机 ${entry.name}` });
  };

  if (deps.hostRuntime) {
    const result = await deps.hostRuntime.applyHostSettingsMutation?.({ action, host, hostId, fields });
    if (!result) return fail('主机设置变更服务不可用');
    return result.ok ? success(result.hostEntry) : fail(result.error);
  }

  const persist = () => {
    try {
      writeSettings(settingsPath, settings);
    } catch {
      return false;
    }
    broadcastSettingsUpdated(settings, deps.getWindows);
    return true;
  };

  if (action === 'add') {
    if (hosts.some((h) => h && h.name === fields.name)) {
      return fail(`已存在名为 "${fields.name}" 的主机`);
    }
    const entry = {
      id: `ssh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      port: 22,
      authMethod: 'auto',
      ...fields,
    };
    settings.sshHosts = [...hosts, entry];
    if (!persist()) return fail('Could not write settings');
    return success(entry);
  }

  const { findHostForMutation } = require('./hostConversationService.cjs');
  const { target, error } = findHostForMutation(hosts, { host, hostId });
  if (error) return fail(error);
  if (action === 'delete') {
    settings.sshHosts = hosts.filter((h) => h !== target);
    if (!persist()) return fail('Could not write settings');
    return success(target);
  }

  if ('name' in fields && fields.name !== target.name && hosts.some((h) => h && h !== target && h.name === fields.name)) {
    return fail(`已存在名为 "${fields.name}" 的主机`);
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value == null) delete target[key];
    else target[key] = value;
  }
  if (!persist()) return fail('Could not write settings');
  return success(target);
}

// ---------------------------------------------------------------------------
// ssh_* remote file tools (host conversations, SFTP-backed)
// ---------------------------------------------------------------------------

/** POSIX path join for remote paths (cwd may be null = login home default). */
function remoteJoin(cwd, p) {
  if (!p) return p;
  if (p.startsWith('/')) return p;
  // SFTP has no tilde expansion; relative paths already resolve against the
  // login home, so `~/x` is just `x`.
  if (p === '~') return '.';
  if (p.startsWith('~/')) return p.slice(2) || '.';
  if (!cwd) return p;
  return `${cwd.replace(/\/+$/, '')}/${p}`;
}

/** SFTP callback → Promise adapters. */
function sftpCall(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    sftp[method](...args, (err, result) => {
      if (err) {
        const e = new Error(String(err?.message || err));
        if (err.code) e.code = err.code;
        reject(e);
      } else {
        resolve(result);
      }
    });
  });
}

const sftpReadFile = (sftp, p) => sftpCall(sftp, 'readFile', p);
const sftpWriteFile = (sftp, p, data) => sftpCall(sftp, 'writeFile', p, data);
const sftpUnlink = (sftp, p) => sftpCall(sftp, 'unlink', p);
const sftpRename = (sftp, from, to) => sftpCall(sftp, 'rename', from, to);
const sftpMkdir = (sftp, p) => sftpCall(sftp, 'mkdir', p);
const sftpStat = (sftp, p) => sftpCall(sftp, 'stat', p);
const sftpReaddir = (sftp, p) => sftpCall(sftp, 'readdir', p);

/** Recursive remote mkdir (SFTP has no recursive mkdir). */
async function sftpMkdirp(sftp, dirPath) {
  if (!dirPath || dirPath === '/' || dirPath === '.') return;
  const segments = dirPath.split('/').filter(Boolean);
  let cur = dirPath.startsWith('/') ? '' : '.';
  for (const seg of segments) {
    cur = cur === '.' ? seg : `${cur}/${seg}`;
    try {
      await sftpMkdir(sftp, cur);
    } catch (e) {
      // SSH_FX_FAILURE (4) also covers permission denied — verify instead of
      // assuming it means "already exists".
      const st = await sftpStat(sftp, cur).catch(() => null);
      if (!st || !st.isDirectory()) throw e;
    }
  }
}

const SSH_EXCLUDE_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '__pycache__']);

async function sftpCollectFiles(sftp, root, { hidden = false, matcher, limit, signal }) {
  const results = [];
  const stack = [''];
  while (stack.length && results.length < limit) {
    signal?.throwIfAborted();
    const subdir = stack.pop();
    const entries = await sftpReaddir(sftp, path.posix.join(root, subdir)).catch((error) => {
      if (!subdir || signal?.aborted) throw error;
      return [];
    });
    entries.sort((a, b) => a.filename.localeCompare(b.filename));
    for (const entry of entries) {
      signal?.throwIfAborted();
      const name = entry.filename;
      if (!name || name === '.' || name === '..' || name.includes('/')) continue;
      if (!hidden && name.startsWith('.')) continue;
      const relative = path.posix.join(subdir, name);
      if (entry.attrs?.isDirectory?.() ?? entry.longname?.startsWith('d')) {
        if (!SSH_EXCLUDE_DIRS.has(name)) stack.push(relative);
      } else if (matcher(relative)) {
        results.push({ relative, mtime: entry.attrs?.mtime || 0 });
        if (results.length >= limit) break;
      }
    }
  }
  return results;
}

/** Resolve the target host for an ssh_* tool call; enforces grants. */
function resolveHostTarget(args, deps) {
  const rt = deps.hostRuntime;
  if (!rt) return { error: '主机上下文不可用（hostRuntime missing）' };
  try {
    rt.assertValid?.();
    if (deps.hostOperation) rt.assertOperation(deps.hostOperation);
  } catch (e) { return { error: e.message }; }
  const hostId = typeof args?.hostId === 'string' && args.hostId.trim()
    ? args.hostId.trim()
    : rt.hostId;
  if (hostId === rt.defaultHostId && !hostId) return { error: '请明确指定已保存主机' };
  if (hostId !== rt.defaultHostId) {
    if (deps.autoApprovedHostId !== hostId && !rt.isGranted(hostId)) {
      return { error: `尚未授权在主机 ${hostId} 上执行操作，请先征得用户确认` };
    }
  }
  let connectParams;
  try {
    connectParams = rt.resolveConnectParams(hostId);
  } catch (e) {
    return { error: String(e?.message || e) };
  }
  if (deps.hostOperation && deps.hostOperation.hostId !== hostId) {
    return { error: 'SSH 操作目标与已确认主机不一致，请重新确认' };
  }
  const cwd = deps.hostOperation ? deps.hostOperation.cwd : rt.getCwd(rt.topicId, hostId);
  return { hostId, connectParams, cwd };
}

/**
 * 缺凭据时的用户补全：弹 AskUserQuestion 卡（列出已存凭据 + 手输密码）。
 * - 选已有凭据 → 通过 applyHostSettingsMutation 持久绑定 credentialId，返回新 connectParams。
 * - 手输密码 → 仅本次注入（passwordOverride），不落盘。
 * 复用 confirmSavedSshHost 同款 askUserInStream 交互通道。
 */
async function askForMissingCredential({ settings, hostId, deps }) {
  if (deps.agentConfig?.chatMode === 'full-auto' || deps.getBypassApproval?.()) {
    return { error: '自动模式无法弹窗补全凭据，请先在终端设置中为主机配置凭据' };
  }
  const { askUserInStream } = require('./agentToolApproval.cjs');
  const rt = deps.hostRuntime;
  const hosts = Array.isArray(settings?.sshHosts) ? settings.sshHosts : [];
  const host = hosts.find((h) => h && h.id === hostId);
  if (!host) return { error: `未找到 id 为 "${hostId}" 的已保存主机` };
  const creds = Array.isArray(settings?.sshCredentials) ? settings.sshCredentials : [];
  const namedCreds = creds.filter((c) => c && (c.password || c.privateKeyPath));

  const question = `主机「${host.name}」缺少可用凭据。选择一个已保存的凭据，或手动输入密码（仅本次连接使用）：`;
  const questions = [{
    question,
    header: '凭据',
    // 选项 value 带 cred: 前缀：手输密码即使恰好等于凭据名也不会被误判为选择。
    options: namedCreds.map((c) => ({ label: `cred:${c.name || c.id}` })),
  }];
  const askToolCallId = `askcred_${hostId}_${Date.now()}`;
  const askResult = await askUserInStream({
    requestId: deps.requestId,
    safeSend: deps.safeSend,
    onApprovalWaitStart: deps.onApprovalWaitStart,
    signal: deps.signal,
    toolCallId: askToolCallId,
    questions,
  });
  // 终态事件：让卡片离开 awaiting_input，避免会话重载后残留可交互的失效卡。
  const closeAskCard = askResult.close;
  if (askResult.kind === 'aborted') {
    return { error: '已取消：用户未补全凭据' };
  }
  try { if (deps.hostOperation) rt?.assertOperation(deps.hostOperation); } catch (e) {
    closeAskCard('等待期间主机连接配置或凭据已变化');
    return { error: e.message };
  }
  const answer = String(askResult.answers?.[question] || Object.values(askResult.answers || {})[0] || '').trim();
  if (!answer) {
    closeAskCard('未选择凭据');
    return { error: '未选择凭据，已取消执行' };
  }

  const sshService = require('./sshService.cjs');
  if (answer.startsWith('cred:')) {
    const credName = answer.slice('cred:'.length);
    const pickedCred = namedCreds.find((c) => (c.name || c.id) === credName);
    if (!pickedCred) {
      closeAskCard('凭据不存在');
      return { error: `凭据「${credName}」已不存在，请重试` };
    }
    if (rt && typeof rt.applyHostSettingsMutation === 'function') {
      // host context：持久绑定 credentialId，绑定后重解析 —— 由绑定的凭据提供密码，
      // 不把凭据名当 passwordOverride。
      const mutation = await rt.applyHostSettingsMutation({
        action: 'update',
        host: host.name,
        fields: { credentialId: pickedCred.id },
      });
      if (!mutation.ok) {
        closeAskCard('绑定失败');
        return { error: `凭据绑定失败：${mutation.error}` };
      }
      closeAskCard(`已绑定凭据「${credName}」`);
      const refreshedSettings = require('./settingsSnapshot.cjs').getSnapshot() || settings;
      const resolved = sshService.resolveSshConnection(refreshedSettings, { hostId });
      return {
        ...resolved,
        ...(typeof rt.captureOperation === 'function'
          ? { hostOperation: rt.captureOperation(hostId, { cwd: deps.hostOperation?.cwd }) }
          : {}),
      };
    }
    // terminal context：无法持久化，注入该凭据内容（仅本次）。
    const refreshed = require('./settingsSnapshot.cjs').getSnapshot() || {};
    const freshCreds = Array.isArray(refreshed.sshCredentials) ? refreshed.sshCredentials : [];
    const fresh = freshCreds.find((c) => c && c.id === pickedCred.id) || pickedCred;
    closeAskCard(`本次连接使用凭据「${credName}」`);
    return sshService.resolveSshConnection({ ...settings, sshHosts: hosts.map((h) => (h.id === hostId ? { ...h, password: fresh.password, privateKeyPath: fresh.privateKeyPath } : h)) }, { hostId });
  }
  // 手输密码：passwordOverride 仅本次连接生效，不落盘。
  closeAskCard('已收到密码（仅本次连接使用）');
  const refreshedSettings = require('./settingsSnapshot.cjs').getSnapshot() || settings;
  return sshService.resolveSshConnection(refreshedSettings, { hostId, passwordOverride: answer });
}

/**
 * sudo 等提权密码询问：弹 secret 密文输入卡，返回用户输入的密码或 null（取消）。
 */
async function askSudoPassword({ deps, hostName, attempt, signal }) {
  const { askUserInStream } = require('./agentToolApproval.cjs');
  const question = `${attempt > 0 ? '上次 sudo 密码认证失败。' : ''}请输入主机「${hostName}」的 sudo 密码。验证成功后仅在当前会话内缓存 10 分钟。`;
  const questions = [{ question, header: '提权', secret: true, options: [] }];
  const uniqueId = require('crypto').randomBytes(12).toString('hex');
  const askToolCallId = `asksudo_${uniqueId}`;
  const askResult = await askUserInStream({
    requestId: deps.requestId,
    safeSend: deps.safeSend,
    onApprovalWaitStart: deps.onApprovalWaitStart,
    signal,
    toolCallId: askToolCallId,
    questions,
  });
  if (askResult.kind === 'aborted') return null;
  const password = askResult.answers?.[question];
  const received = typeof password === 'string' && password.length > 0;
  askResult.close(received ? '已收到密码' : '已取消', received);
  return received ? password : null;
}

// Pi resolves tool paths using local filesystem conventions. Each invocation
// binds its operations to one approved POSIX path on the remote server.
function assertReadableRemoteFile(stat) {
  if (!stat.isFile()) throw new Error('远程路径不是普通文件');
  if (stat.size > MAX_READ_BYTES) throw new Error(`远程文件超过 ${MAX_READ_BYTES} 字节`);
}

async function writeRemoteFile(sftp, remotePath, content, signal) {
  const current = await sftpStat(sftp, remotePath).catch((error) => {
    if (error.code !== 2 && error.code !== 'ENOENT') throw error;
    return null;
  });
  signal?.throwIfAborted();
  const data = Buffer.from(content, 'utf8');
  if (current) {
    if (!current.isFile()) throw new Error('远程路径不是普通文件');
    // Writing in place preserves the existing inode, permissions and symlinks.
    await sftpWriteFile(sftp, remotePath, data);
    return;
  }
  const temporary = `${remotePath}.df-tmp-${randomUUID()}`;
  try {
    await sftpWriteFile(sftp, temporary, data);
    signal?.throwIfAborted();
    await sftpRename(sftp, temporary, remotePath);
  } catch (error) {
    await sftpUnlink(sftp, temporary).catch(() => {});
    throw error;
  }
}

async function toolSshFile(name, args, deps) {
  const inputPath = typeof args?.path === 'string' ? args.path.trim() : '';
  if (!inputPath) return fail('path required');
  if (name === 'ssh_write' && typeof args.content !== 'string') return fail('content required');
  if (name === 'ssh_edit' && (!Array.isArray(args.edits) || !args.edits.length)) return fail('edits required');

  const target = resolveHostTarget(args, deps);
  if (target.error) return fail(target.error);
  const { hostId, connectParams, cwd } = target;
  const remotePath = remoteJoin(cwd, inputPath);
  const fileKey = createHash('sha256').update(JSON.stringify([hostId, path.posix.normalize(remotePath)])).digest('hex');
  const virtualPath = '/__desktopfairy_sftp__/' + fileKey;
  const { withSftp } = require('./sshService.cjs');

  try {
    const sdk = await import('@earendil-works/pi-coding-agent');
    return await withSftp(connectParams, async (sftp) => {
      const signal = deps.signal;
      const run = (tool, params) => tool.execute(deps.toolCallId, { path: virtualPath, ...params }, signal);
      const stat = () => sftpStat(sftp, remotePath);
      const access = async () => assertReadableRemoteFile(await stat());
      const readFile = async () => {
        const buffer = await sftpReadFile(sftp, remotePath);
        if (classifyBufferAsBinary(buffer.subarray(0, 4096))) throw new Error('远程文件是二进制文件');
        return buffer;
      };
      const text = (result) => result.content.filter((item) => item.type === 'text').map((item) => item.text).join('\n');

      if (name === 'ssh_read') {
        const metadata = await stat();
        if (metadata.isDirectory()) {
          const entries = new Map((await sftpReaddir(sftp, remotePath))
            .filter(({ filename }) => filename && filename !== '.' && filename !== '..' && !filename.includes('/'))
            .map((entry) => [entry.filename, {
              isDirectory: () => entry.attrs?.isDirectory() ?? entry.longname?.startsWith('d') ?? false,
            }]));
          const ls = sdk.createLsTool('/', { operations: {
            exists: () => true,
            stat: (file) => file === virtualPath ? metadata : entries.get(path.posix.basename(file)),
            readdir: () => [...entries.keys()],
          } });
          return ok({ file_path: remotePath, isDirectory: true, content: text(await run(ls, { limit: args.limit })) });
        }
        const read = sdk.createReadTool('/', { operations: { access, readFile } });
        const result = await run(read, { offset: args.offset, limit: args.limit });
        const content = result.details?.truncation?.firstLineExceedsLimit
          ? '该行超过 Pi 读取工具的大小限制，可通过 ssh_exec 分段读取。'
          : text(result);
        return ok({ file_path: remotePath, content });
      }

      const guardWrite = async () => {
        const editor = require('./sftpEditorService.cjs');
        if (!editor.hasOpenFiles()) return;
        const target = { ...connectParams, hostId };
        editor.assertWritable(target, remotePath);
        try {
          editor.assertWritable(target, await sftpCall(sftp, 'realpath', remotePath));
        } catch (error) {
          if (error.code !== 2) throw error;
        }
      };
      await guardWrite();
      if (name === 'ssh_write') {
        const write = sdk.createWriteTool('/', { operations: {
          mkdir: () => sftpMkdirp(sftp, path.posix.dirname(remotePath)),
          writeFile: async (_file, content) => { await guardWrite(); return writeRemoteFile(sftp, remotePath, content, signal); },
        } });
        const result = await run(write, { content: args.content });
        return ok({ file_path: remotePath, message: text(result).replaceAll(virtualPath, remotePath) });
      }

      const edit = sdk.createEditTool('/', { operations: {
        access, readFile,
        writeFile: async (_file, content) => { await guardWrite(); return sftpWriteFile(sftp, remotePath, Buffer.from(content, 'utf8')); },
      } });
      const result = await run(edit, { edits: args.edits });
      return ok({
        file_path: remotePath,
        message: text(result).replaceAll(virtualPath, remotePath),
        ...(result.details?.diff ? { diff: result.details.diff } : {}),
      });
    }, { signal: deps.signal, ...(name === 'ssh_edit' ? { timeoutMs: 60_000 } : {}) });
  } catch (error) {
    return fail(String(error?.message || error).replaceAll(virtualPath, remotePath));
  }
}

async function toolSshGlob(args, deps = {}) {
  const target = resolveHostTarget(args, deps);
  if (target.error) return fail(target.error);
  const { connectParams, cwd } = target;
  const rawPath = String(args?.path ?? '').trim() || '.';
  const hidden = args?.hidden === true;
  const limit = Math.max(1, Math.min(Math.floor(Number(args?.limit) || GLOB_DEFAULT_LIMIT), GLOB_MAX_LIMIT));
  const suppliedPattern = typeof args?.pattern === 'string' ? args.pattern.trim() : '';
  const { basePath, glob } = suppliedPattern ? { basePath: rawPath, glob: suppliedPattern } : parseFindPattern(rawPath);
  const root = remoteJoin(cwd, basePath || '.');
  const { withSftp } = require('./sshService.cjs');

  try {
    const sdk = await import('@earendil-works/pi-coding-agent');
    return await withSftp(connectParams, async (sftp) => {
      const st = await sftpStat(sftp, root);
      const base = st.isFile() ? path.posix.dirname(root) : root;
      let files = [];
      const find = sdk.createFindTool('/', { operations: {
        exists: () => true,
        glob: async (pattern, _directory, options) => {
          const matcher = picomatch(pattern, { dot: hidden, nonegate: true });
          files = st.isFile()
            ? [{ relative: path.posix.basename(root), mtime: st.mtime || 0 }].filter((file) => !glob || matcher(file.relative))
            : await sftpCollectFiles(sftp, root, { hidden, matcher, limit: options.limit, signal: deps.signal });
          files.sort((a, b) => b.mtime - a.mtime);
          return files.map((file) => file.relative);
        },
      } });
      const result = await find.execute(deps.toolCallId, { pattern: glob || '**/*', limit }, deps.signal);
      const matches = files.slice(0, limit).map(({ relative }) => path.posix.join(base, relative));
      return ok({
        basePath: base, output: result.content[0].text, matches, fileCount: matches.length,
        truncated: Boolean(result.details?.resultLimitReached || result.details?.truncation?.truncated),
      });
    }, { signal: deps.signal });
  } catch (error) {
    return fail(error.message);
  }
}

const SSH_GREP_MAX_FILE_BYTES = 4 * 1024 * 1024;
const SSH_GREP_MAX_CANDIDATES = 500;

async function cacheGrepFile(sftp, remotePath, file, signal) {
  const chunks = [];
  let size = 0;
  // Bound the stream itself in case the file grows between stat and open.
  for await (const chunk of sftp.createReadStream(remotePath, { end: SSH_GREP_MAX_FILE_BYTES })) {
    signal.throwIfAborted();
    size += chunk.length;
    if (size > SSH_GREP_MAX_FILE_BYTES) return false;
    chunks.push(chunk);
  }
  const content = Buffer.concat(chunks);
  if (classifyBufferAsBinary(content.subarray(0, 4096))) return false;
  signal.throwIfAborted();
  await fs.promises.writeFile(file, content, { mode: 0o600 });
  return true;
}

async function stageGrepPage(sftp, root, glob, skip, directory, signal) {
  const stat = await sftpStat(sftp, root);
  const singleFile = stat.isFile();
  const matcher = glob ? picomatch(glob, { nonegate: true }) : () => true;
  const files = singleFile ? [{ relative: path.posix.basename(root) }]
    : await sftpCollectFiles(sftp, root, { matcher, limit: SSH_GREP_MAX_CANDIDATES, signal });
  const start = singleFile ? 0 : skip * GREP_FILE_PAGE;
  const page = files.slice(start, start + GREP_FILE_PAGE);
  const names = new Map();

  for (const [index, file] of page.entries()) {
    signal.throwIfAborted();
    const remotePath = singleFile ? root : path.posix.join(root, file.relative);
    const slot = 'remote-' + index;
    try {
      const info = singleFile ? stat : await sftpStat(sftp, remotePath);
      if (!info.isFile() || info.size > SSH_GREP_MAX_FILE_BYTES) continue;
      if (await cacheGrepFile(sftp, remotePath, path.join(directory, slot), signal)) names.set(slot, remotePath);
    } catch (error) {
      signal.throwIfAborted();
      if (singleFile) throw error;
    }
  }

  return {
    names, fileCount: page.length,
    nextPageSkip: start + page.length < files.length && page.length > 0 ? skip + 1 : undefined,
    pastEnd: !singleFile && skip > 0 && page.length === 0 && files.length > 0,
  };
}

async function toolSshGrep(args, deps = {}) {
  const pattern = typeof args?.pattern === 'string' ? args.pattern : '';
  if (!pattern.trim()) return fail('Pattern must not be empty');
  const target = resolveHostTarget(args, deps);
  if (target.error) return fail(target.error);
  const { connectParams, cwd } = target;
  const skip = Math.max(0, Math.floor(Number(args?.skip) || 0));
  const limit = Math.max(1, Math.min(Math.floor(Number(args?.limit) || GREP_TOTAL_CAP), GREP_TOTAL_CAP));
  const { basePath, glob } = parseFindPattern(args?.path || '.');
  const root = remoteJoin(cwd, basePath || '.');
  const { withSftp } = require('./sshService.cjs');
  const timeout = AbortSignal.timeout(60_000);
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
  let directory;
  let staging;

  try {
    directory = await fs.promises.mkdtemp(path.join(tmpdir(), 'desktopfairy-ssh-grep-'));
    const page = await withSftp(connectParams, (sftp) => {
      staging = stageGrepPage(sftp, root, glob, skip, directory, signal);
      return staging;
    }, { signal, timeoutMs: 60_000 });
    signal.throwIfAborted();

    let output = 'No matches found';
    let matchCount = 0;
    if (page.names.size) {
      const sdk = await import('@earendil-works/pi-coding-agent');
      const grep = sdk.createGrepTool(directory);
      const result = await grep.execute(deps.toolCallId, {
        path: '.', pattern, ignoreCase: args.case === false, literal: args.literal === true, context: GREP_CONTEXT_LINES, limit,
      }, signal);
      output = result.content[0].text.replace(/^(remote-\d+)([:-])(\d+)\2/gm, (line, slot, marker, number) => {
        const remotePath = page.names.get(slot);
        if (!remotePath) return line;
        if (marker === ':') matchCount++;
        return remotePath + marker + number + marker;
      });
    }
    if (page.pastEnd) output = 'No more results (skip=' + skip + ' is past the last file page)';
    if (page.nextPageSkip !== undefined) output += '\n\nUse skip=' + page.nextPageSkip + ' for the next page';
    return ok({ output, matchCount, fileCount: page.fileCount });
  } catch (error) {
    return fail(timeout.aborted && !deps.signal?.aborted ? 'SSH 内容搜索超时' : error.message);
  } finally {
    await staging?.catch(() => {});
    if (directory) await fs.promises.rm(directory, { recursive: true, force: true });
  }
}

async function toolSshCwd(args, deps = {}) {
  const target = resolveHostTarget(args, deps);
  if (target.error) return fail(target.error);
  const { hostId, connectParams, cwd } = target;
  const rt = deps.hostRuntime;
  const sshService = require('./sshService.cjs');
  const rawPath = String(args?.path ?? '').trim();

  if (!rawPath) {
    return ok({
      cwd: cwd || null,
      message: cwd ? `当前工作目录：${cwd}` : '当前工作目录：默认（登录 home 目录）',
    });
  }

  const absPath = remoteJoin(cwd, rawPath);
  try {
    const { stdout, stderr, exitCode } = await sshService.execOnSavedHost(
      connectParams,
      `cd ${sshService.shellQuote(absPath)} && pwd`,
      30_000,
      deps.signal,
    );
    if (exitCode !== 0) {
      const errText = String(stderr || stdout || '').trim();
      return fail(`cannot cd to ${absPath}: ${errText || `exit code ${exitCode}`}`);
    }
    const canonical = String(stdout || '').trim().split('\n').pop() || absPath;
    const okSet = rt.setCwd(rt.topicId, hostId, canonical);
    if (!okSet) return fail('无法持久化工作目录（对话状态写入失败）');
    return ok({ cwd: canonical, message: `工作目录已切换：${canonical}` });
  } catch (e) {
    return fail(String(e?.message || e));
  }
}
// 主机按名称（terminal context）或 hostId/hostRuntime（host context）解析；凭据从 sshCredentials 解析。
async function toolSshExec(args, deps = {}) {
  const command = String(args?.command || '').trim();
  if (!command) return fail('command required');
  if (args?.sudo !== undefined && typeof args.sudo !== 'boolean') return fail('sudo must be a boolean');
  if (/(?:^|[;&|()\n])\s*sudo(?:\s|$)/.test(command)) return fail('请移除命令中的 sudo，使用 ssh_exec 的 sudo: true 参数');

  // 超时契约：默认 30s、5..600s；0（bash 语义"禁用"）对一次性远程执行无意义，按默认处理。
  const timeoutSec =
    args?.timeout === undefined
      ? 30
      : Math.min(Math.max(Math.round(Number(args.timeout) || 30), 5), 600);

  let settings = null;
  try {
    settings = require('./settingsSnapshot.cjs').getSnapshot() || {};
  } catch {
    settings = {};
  }

  const sshService = require('./sshService.cjs');
  let hostOperation = deps.hostOperation || null;
  let target;
  if (deps.terminalSessionId && !deps.hostRuntime?.commands) return fail('终端目标不可用，未执行命令');
  try {
    if (deps.hostRuntime) {
      deps.hostRuntime.assertValid?.();
      // host context：host/hostId 都缺省 → 所属主机。`host` 名称必须解析成
      // hostId 再校验授权，否则会被静默忽略、在所属主机上执行。
      const hostName = String(args?.host || '').trim() || null;
      let hostId = String(args?.hostId || '').trim() || null;
      if (hostName) {
        const resolvedId = deps.hostRuntime.commands
          ? deps.hostRuntime.resolveHostIdByName(hostName)
          : sshService.resolveSshConnection(settings, { hostName }).hostId;
        if (!resolvedId) return fail('主机名无法唯一确定，请重新选择');
        if (hostId && resolvedId !== hostId) {
          return fail(`host（${hostName}）与 hostId（${hostId}）指向不同主机，请只提供其一`);
        }
        hostId = resolvedId;
      }
      if (deps.hostRuntime.commands) deps.hostRuntime.commands.assertConfirmed(hostId);
      if (!hostId) hostId = deps.hostRuntime.hostId;
      if (!hostId) return fail('请明确指定已保存主机');
      if (hostOperation) {
        deps.hostRuntime.assertOperation(hostOperation);
        if (hostOperation.hostId !== hostId) return fail('SSH 操作目标与已确认主机不一致，请重新确认');
      }
      if (hostId !== deps.hostRuntime.defaultHostId && deps.autoApprovedHostId !== hostId && !deps.hostRuntime.isGranted(hostId)) {
        return fail(`尚未授权在主机 ${hostId} 上执行操作，请先征得用户确认`);
      }
      target = sshService.resolveSshConnection(settings, { hostId });
    } else {
      const hostName = String(args?.host || '').trim();
      if (!hostName) return fail('host required');
      target = sshService.resolveSshConnection(settings, { hostName });
    }
  } catch (e) {
    // 缺凭据：弹卡让用户选已有凭据或手输密码（仅本次），补全后重试解析。
    if (e?.code === 'SSH_MISSING_CREDENTIAL' && e.hostId) {
      const resolvedCred = await askForMissingCredential({ settings, hostId: e.hostId, deps });
      if (resolvedCred.error) return fail(resolvedCred.error);
      if (resolvedCred.hostOperation) {
        hostOperation = resolvedCred.hostOperation;
        delete resolvedCred.hostOperation;
      }
      target = resolvedCred;
    } else {
      return fail(String(e?.message || e));
    }
  }

  try { if (hostOperation) deps.hostRuntime?.assertOperation(hostOperation); } catch (e) {
    return fail(String(e?.message || e));
  }

  if (args?.sudo === true && deps.approvedSudoTarget) {
    const approved = deps.approvedSudoTarget;
    const actual = target.connectParams;
    if (target.hostId !== approved.id || target.hostName !== approved.name ||
        actual.user !== approved.user || actual.host !== approved.host ||
        (actual.port || 22) !== approved.port || (actual.proxyJump || '') !== approved.proxyJump) {
      return fail('审批期间目标主机身份已变化，请重新确认');
    }
  }

  // 当前操作使用主机确认时捕获的 cwd；之后更新的 cwd 只影响后续操作。
  let fullCommand = command;
  if (deps.hostRuntime) {
    const cwd = hostOperation
      ? hostOperation.cwd
      : deps.hostRuntime.getCwd(deps.hostRuntime.topicId, target.hostId);
    if (cwd) {
      fullCommand = `cd ${sshService.shellQuote(cwd)} && ${command}`;
    }
  }

  try {
    const sdk = await import('@earendil-works/pi-coding-agent');
    const remoteBash = sdk.createBashTool('/', { operations: {
      async exec(commandToRun, _cwd, { onData, signal, timeout }) {
        deps.hostRuntime?.commands?.assertConfirmed(target.hostId);
        if (hostOperation) deps.hostRuntime.assertOperation(hostOperation);
        const { stdout, stderr, exitCode, truncated } = await sshService.execOnSavedHost(
          target.connectParams,
          commandToRun,
          timeout * 1000,
          signal,
          {
            sudo: args.sudo === true,
            sudoCache: { topicId: deps.topicId, hostId: target.hostId },
            onPasswordPrompt: async (passwordSignal, attempt) => {
              // sshService 已先查过 sudo 缓存。连接密码只尝试一次，避免重复提交错误凭据。
              const login = target.connectParams.password;
              const password = attempt === 0 && typeof login === 'string' && login && !/[\r\n\0]/.test(login)
                ? login
                : await askSudoPassword({ deps, hostName: target.hostName, attempt, signal: passwordSignal });
              deps.hostRuntime?.commands?.assertConfirmed(target.hostId);
              if (hostOperation) deps.hostRuntime.assertOperation(hostOperation);
              return password;
            },
          },
        );
        const output = String(stdout || '') + (stderr ? '\n' + stderr : '') + (truncated ? '\n…[远程输出超限被截断]' : '');
        if (output) onData(Buffer.from(output));
        return { exitCode };
      },
    } });
    const result = await remoteBash.execute(deps.toolCallId, { command: fullCommand, timeout: timeoutSec }, deps.signal);
    return ok({
      host: target.hostName,
      command,
      output: result.structuredContent?.output || '',
      exitCode: result.structuredContent?.exit_code,
    });
  } catch (e) {
    return fail(String(e?.message || e));
  }
}

function executeSshBuiltinTool(toolName, args, deps) {
  switch (toolName) {
    case 'ssh_exec':
      return toolSshExec(args, deps);
    case 'ssh_hosts':
      return toolSshHosts(args, deps);
    case 'ssh_read':
    case 'ssh_write':
    case 'ssh_edit':
      return toolSshFile(toolName, args, deps);
    case 'ssh_glob':
      return toolSshGlob(args, deps);
    case 'ssh_grep':
      return toolSshGrep(args, deps);
    case 'ssh_cwd':
      return toolSshCwd(args, deps);
    default:
      return null;
  }
}

module.exports = { executeSshBuiltinTool };
