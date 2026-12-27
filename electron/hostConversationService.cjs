const { writeSettings } = require('./settingsStorage.cjs');
const path = require('path');
const crypto = require('crypto');
const { hostFingerprint } = require('./chatSessionService.cjs');
const operationFingerprintKey = crypto.randomBytes(32);


/** Tools whose cross-host invocation requires a user grant. */
const CROSS_HOST_TOOL_NAMES = new Set([
  'ssh_exec',
  'ssh_read',
  'ssh_glob',
  'ssh_grep',
  'ssh_write',
  'ssh_edit',
  'ssh_cwd',
]);

function findHostForMutation(hosts, { host, hostId }) {
  const hostName = String(host || '').trim();
  const matches = hosts.filter((entry) => entry && (hostId ? entry.id === hostId : entry.name === hostName));
  if (matches.length === 0) return { error: `未找到已保存主机 "${hostId || hostName}"` };
  if (matches.length > 1) return { error: `主机 "${hostId || hostName}" 不唯一，请核对主机列表` };
  const [target] = matches;
  if (hostId && hostName && target.name !== hostName) return { error: 'hostId 与主机名称不一致' };
  return { target };
}

/**
 * Host-conversation runtime: per-topic host binding, cross-host grants,
 * per-host cwd, and host settings mutations (add/update/delete) with
 * grant/cwd invalidation + topic cascade.
 */
function createHostConversationService({
  topicStore,
  settingsSnapshot,
  manager,
  abortRequestApprovals,
  getWindows,
  settingsPath,
  saveSettings = writeSettings,
}) {
  const getSettings = () => settingsSnapshot.getSnapshot() || {};
  const getHosts = () => {
    const s = getSettings();
    return Array.isArray(s.sshHosts) ? s.sshHosts : [];
  };
  const findHost = (hostId) => getHosts().find((h) => h && h.id === hostId) || null;

  function fingerprintOf(hostId) {
    const host = findHost(hostId);
    return host ? hostFingerprint(host) : null;
  }

  // Operation snapshots include authentication references and resolved secret
  // values without retaining or exposing them. This prevents an approval or
  // password wait from silently switching credentials underneath an action.
  function operationFingerprintOf(hostId) {
    const settings = getSettings();
    const host = findHost(hostId);
    if (!host) return null;
    const credentials = Array.isArray(settings.sshCredentials) ? settings.sshCredentials : [];
    const findCredential = (id) => credentials.find((credential) => credential?.id === id) || null;
    const secretFingerprint = (value) => crypto.createHmac('sha256', operationFingerprintKey)
      .update(String(value || ''))
      .digest('hex');
    const credentialValue = (id) => {
      const credential = findCredential(id);
      return credential ? {
        id: credential.id,
        passwordFingerprint: secretFingerprint(credential.password),
        privateKeyPath: credential.privateKeyPath || '',
      } : null;
    };
    const payload = {
      endpoint: hostFingerprint(host),
      name: host.name || '',
      authMethod: host.authMethod || 'auto',
      credentialId: host.credentialId || '',
      credential: credentialValue(host.credentialId),
      passwordFingerprint: secretFingerprint(host.password),
      privateKeyPath: host.privateKeyPath || '',
      proxyJumpAuthMethod: host.proxyJumpAuthMethod || 'auto',
      proxyJumpCredentialId: host.proxyJumpCredentialId || '',
      proxyJumpCredential: credentialValue(host.proxyJumpCredentialId),
      proxyJumpPasswordFingerprint: secretFingerprint(host.proxyJumpPassword),
      proxyJumpPrivateKeyPath: host.proxyJumpPrivateKeyPath || '',
    };
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  function captureOperation(hostId, options = {}, readCwd) {
    const endpointFingerprint = fingerprintOf(hostId);
    const operationFingerprint = operationFingerprintOf(hostId);
    if (!endpointFingerprint || !operationFingerprint) throw new Error(`目标主机已不存在（id: ${hostId}）`);
    return Object.freeze({
      hostId,
      endpointFingerprint,
      operationFingerprint,
      cwd: Object.prototype.hasOwnProperty.call(options, 'cwd')
        ? options.cwd
        : typeof readCwd === 'function' ? readCwd() : null,
    });
  }

  function assertOperation(operation) {
    if (!operation || !operation.hostId) throw new Error('SSH 操作目标未绑定，请重新确认主机');
    if (fingerprintOf(operation.hostId) !== operation.endpointFingerprint ||
        operationFingerprintOf(operation.hostId) !== operation.operationFingerprint) {
      throw new Error('等待期间目标主机连接配置或凭据已变化，请重新确认');
    }
    return true;
  }

  function describeHost(hostId) {
    const host = findHost(hostId);
    return host ? `${host.name} (${host.user}@${host.host}:${host.port || 22})` : hostId;
  }

  /** connectParams for a hostId, or throw with a user-readable message. */
  function resolveConnectParams(hostId) {
    const host = findHost(hostId);
    if (!host) {
      const names = getHosts().map((h) => h?.name).filter(Boolean).join('; ');
      throw new Error(`主机已不存在（id: ${hostId}）。${names ? `当前可用主机：${names}` : '请先在终端设置中添加主机'}`);
    }
    const { resolveSshConnection } = require('./sshService.cjs');
    return resolveSshConnection(getSettings(), { hostId }).connectParams;
  }

  /**
   * Per-stream host runtime. Throws when the topic is not a valid host
   * conversation — the stream must end with an error, never degrade silently.
   */
  function resolveHostRuntime(topicId) {
    const topic = topicStore.getTopic(topicId);
    if (!topic) throw new Error('对话不存在或已被删除');
    if (!topic.host || typeof topic.host.hostId !== 'string' || !topic.host.hostId) {
      throw new Error('该对话未绑定主机运行环境');
    }
    const hostId = topic.host.hostId;
    const host = findHost(hostId);
    if (!host) {
      throw new Error(`对话所属主机「${host?.name || hostId}」已从设置中删除，无法继续操作`);
    }

    /**
     * Grant check reads the live topic store (not the stream-start snapshot),
     * so an approval granted mid-turn takes effect immediately.
     */
    const isGranted = (targetHostId) => {
      const fp = fingerprintOf(targetHostId);
      if (!fp) return false;
      const live = topicStore.getTopic(topicId);
      return live?.host?.grants?.[targetHostId] === fp;
    };

    const rt = {
      topicId,
      defaultHostId: hostId,
      hostId,
      hostName: host.name,
      hostUser: host.user,
      assertValid: () => {
        if (topicStore.getTopic(topicId)?.host?.hostId !== hostId || fingerprintOf(hostId) !== hostFingerprint(host)) {
          throw new Error('主机绑定已变化，请重新发送请求');
        }
      },
      fingerprint: hostFingerprint(host),
      grants: { ...(topic.host.grants || {}) },
      cwdByHost: { ...(topic.host.cwdByHost || {}) },
      forceApproval,
      ensureGrant,
      isGranted,
      getCwd,
      setCwd,
      describeHost,
      fingerprintOf,
      operationFingerprintOf,
      captureOperation: (targetHostId, options) => captureOperation(
        targetHostId,
        options,
        () => getCwd(topicId, targetHostId),
      ),
      assertOperation: (operation) => {
        rt.assertValid();
        return assertOperation(operation);
      },
      resolveConnectParams,
      resolveHostIdByName,
      searchSavedHosts,
      listSavedHosts,
      applyHostSettingsMutation,
    };
    return rt;
  }

  function resolveTerminalRuntime(session, sessionId, assertSession) {
    const hostId = session.savedHostId || null;
    const host = hostId ? findHost(hostId) : null;
    const validate = () => {
      assertSession();
      if (hostId && (!host || fingerprintOf(hostId) !== session.savedHostFingerprint)) {
        throw new Error('终端绑定主机已删除或身份变化，请重新连接');
      }
    };
    validate();
    const state = session.agentHostState ||= {
      grants: hostId ? { [hostId]: session.savedHostFingerprint } : {},
      cwdByHost: {},
    };
    // Unlike host grants, independent command targets are confirmed for this
    // request only. The runtime belongs to one stream, even across tool copies.
    const confirmed = new Map();
    let stopped = false;
    let recovery;
    function endpoint(h) {
      const address = String(h.host || '').trim().toLowerCase().replace(/\.$/, '').replace(/^\[(.*)\]$/, '$1');
      return JSON.stringify([address, Number(h.port || 22)]);
    }
    const bound = session.remoteHost ? {host: session.remoteHost, port: session.remotePort} : host;
    const commands = {
      stop() { stopped = true; },
      waitForPrompt(toolCallId) {
        recovery = { toolCallId, epoch: session.manualEpoch, inChild: commands.inChild };
      },
      // The timeout fact arrives before the same tool's promise rejects.
      isRecovering(toolCallId) {
        return !!toolCallId && recovery?.toolCallId === toolCallId;
      },
      get inChild() { return !!session.control?.inChild; },
      checkShell() {
        if (['running', 'nested', 'recognizing'].includes(session.control?.state?.())) session.control.assertReady();
      },
      pinInput() {
        const epoch = session.manualEpoch;
        const inChild = commands.inChild;
        return () => {
          commands.assertActive();
          if (session.manualEpoch !== epoch || inChild !== commands.inChild) {
            stopped = true;
            throw new Error('等待期间用户已操作终端，未发送命令。');
          }
        };
      },
      assertActive() {
        validate();
        if (recovery && (session.manualEpoch !== recovery.epoch || commands.inChild !== recovery.inChild)) {
          stopped = true;
        }
        if (stopped) throw new Error('本轮终端操作已停止，未执行命令。请等待用户重新发起请求。');
        if (recovery) {
          if (session.control?.state() !== 'ready') throw new Error('上一条命令超时，正在等待 Shell 返回，未执行命令。');
          recovery = undefined;
        }
      },
      checkTarget(targetId) {
        commands.assertActive();
        const target = targetId && findHost(targetId);
        if (!target || targetId === hostId || (bound && endpoint(target) === endpoint(bound))) {
          throw new Error('未执行。当前主机命令只能使用绑定的 Terminal，独立 SSH 仅用于明确指定的其他主机。');
        }
        return operationFingerprintOf(targetId);
      },
      confirm(targetId) { confirmed.set(targetId, commands.checkTarget(targetId)); },
      isConfirmed(targetId) { return commands.checkTarget(targetId) === confirmed.get(targetId); },
      assertConfirmed(targetId) {
        if (!commands.isConfirmed(targetId)) throw new Error('本轮尚未确认独立 SSH 目标或其配置已变化，未执行命令。');
      },
    };
    const id = `terminal-session:${sessionId}`;
    return {
      topicId: id, hostId, defaultHostId: hostId, commands,
      hostName: host?.name, hostUser: host?.user,
      assertValid: validate,
      describeHost, fingerprintOf, resolveConnectParams, resolveHostIdByName, searchSavedHosts, listSavedHosts, applyHostSettingsMutation, forceApproval,
      operationFingerprintOf,
      captureOperation: (targetHostId, options) => captureOperation(
        targetHostId,
        options,
        () => {
          const entry = state.cwdByHost[targetHostId];
          return entry?.identity === fingerprintOf(targetHostId) ? entry.path : null;
        },
      ),
      assertOperation: (operation) => {
        validate();
        return assertOperation(operation);
      },
      isGranted: (target) => {
        validate();
        const fp = fingerprintOf(target);
        return !!fp && state.grants[target] === fp;
      },
      ensureGrant: (_scope, target) => {
        validate();
        const fp = fingerprintOf(target);
        if (!fp) return false;
        state.grants[target] = fp;
        return true;
      },
      getCwd: (_scope, target) => {
        validate();
        const entry = state.cwdByHost[target];
        return entry?.identity === fingerprintOf(target) ? entry.path : null;
      },
      setCwd: (_scope, target, cwdPath) => {
        validate();
        const fp = fingerprintOf(target);
        if (!fp) return false;
        state.cwdByHost[target] = { identity: fp, path: cwdPath };
        return true;
      },
    };
  }

  /** Targets and grants belong to this stream, independently of any visible terminal. */
  function resolveSelectedHostsRuntime(topicId, selectedHosts) {
    const { validateSelectedHosts } = require('./hostSelection.cjs');
    const checked = validateSelectedHosts(selectedHosts, getHosts());
    if (!checked.hosts.length || Object.keys(checked.errors).length) {
      throw new Error(Object.values(checked.errors).join(' ') || '请先选择目标机器');
    }
    const terminalTopic = topicId?.startsWith('terminal:');
    const validate = () => {
      if (!terminalTopic && !topicStore.getTopic(topicId)) throw new Error('对话已被删除');
      const current = validateSelectedHosts(checked.hosts, getHosts());
      if (Object.keys(current.errors).length) throw new Error(Object.values(current.errors).join(' '));
    };
    validate();
    const grants = new Map(checked.hosts.map((h) => [h.id, fingerprintOf(h.id)]));
    const cwdByHost = new Map();
    const host = checked.hosts.length === 1 ? checked.hosts[0] : null;
    const rt = {
      topicId, hostId: host?.id || null, defaultHostId: host?.id || null,
      hostName: host?.name, hostUser: host?.user,
      selectedHosts: checked.hosts,
      requireExplicitHost: checked.hosts.length > 1,
      assertValid: validate,
      describeHost, fingerprintOf, operationFingerprintOf, resolveConnectParams,
      resolveHostIdByName, searchSavedHosts, listSavedHosts, applyHostSettingsMutation, forceApproval,
      isGranted: (target) => {
        validate();
        const fp = fingerprintOf(target);
        return !!fp && grants.get(target) === fp;
      },
      ensureGrant: (_scope, target) => {
        validate();
        const fp = fingerprintOf(target);
        if (!fp) return false;
        grants.set(target, fp);
        return true;
      },
      getCwd: (_scope, target) => {
        validate();
        const entry = cwdByHost.get(target);
        return entry?.identity === fingerprintOf(target) ? entry.path : null;
      },
      setCwd: (_scope, target, cwdPath) => {
        validate();
        const fp = fingerprintOf(target);
        if (!fp) return false;
        cwdByHost.set(target, { identity: fp, path: cwdPath });
        return true;
      },
      captureOperation: (target, options) => captureOperation(target, options, () => rt.getCwd(topicId, target)),
      assertOperation: (operation) => { validate(); return assertOperation(operation); },
    };
    return rt;
  }

  /** cwd for hostId, or null (= login home default, no cd prefix). */
  function getCwd(topicId, hostId) {
    const topic = topicStore.getTopic(topicId);
    const entry = topic?.host?.cwdByHost?.[hostId];
    if (!entry) return null;
    const fp = fingerprintOf(hostId);
    if (!fp || entry.identity !== fp) return null; // host identity changed → stale
    return entry.path;
  }
  function setCwd(topicId, hostId, cwdPath) {
    const fp = fingerprintOf(hostId);
    if (!fp) return false;
    return topicStore.updateHostState(topicId, (host) => ({
      ...host,
      cwdByHost: { ...host.cwdByHost, [hostId]: { identity: fp, path: cwdPath } },
    }));
  }

  /** Only called from the tool-execution path after an approval was accepted. */
  function ensureGrant(topicId, hostId) {
    const fp = fingerprintOf(hostId);
    if (!fp) return false;
    return topicStore.updateHostState(topicId, (host) => ({
      ...host,
      grants: { ...host.grants, [hostId]: fp },
    }));
  }

  /**
   * Sensitive operations for manual and smart approval modes:
   * - ssh_hosts write actions, always;
   * - cross-host ssh_* calls without a matching grant.
   */
  function forceApproval(name, args, rt) {
    if (name === 'ssh_hosts' && args?.action !== 'list') return true;
    if (
      CROSS_HOST_TOOL_NAMES.has(name) &&
      !rt.isGranted(args?.hostId || rt.defaultHostId)
    ) {
      return true;
    }
    return false;
  }

  function persistSettings(settings) {
    try {
      saveSettings(settingsPath(), settings);
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
    let revision;
    try {
      revision = settingsSnapshot.setSnapshot(settings);
    } catch { /* optional */ }
    const payload = typeof revision === 'number' ? { settings, revision } : settings;
    for (const win of getWindows?.() || []) {
      try {
        if (win && !win.isDestroyed()) win.webContents.send('settings:updated', payload);
      } catch { /* destroyed */ }
    }
    return { ok: true };
  }

  /**
   * Converged ssh_hosts add/update/delete for host conversations.
   * Validation is shared with the terminal/local path (field whitelist,
   * name uniqueness, credential existence) via the executors' validator.
   */
  async function applyHostSettingsMutation({ action, host, hostId, fields }) {
    // Work on a deep copy: the snapshot object is shared with main-process
    // readers, so a failed disk write must not leave memory mutated.
    const raw = settingsSnapshot.getSnapshot();
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: '设置尚未加载，请稍后重试' };
    }
    const settings = JSON.parse(JSON.stringify(raw));
    if (!Array.isArray(settings.sshHosts)) settings.sshHosts = [];
    const hosts = settings.sshHosts;

    if (action === 'add') {
      if (hosts.some((h) => h && h.name === fields.name)) {
        return { ok: false, error: `已存在名为 "${fields.name}" 的主机` };
      }
      const entry = {
        id: `ssh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        port: 22,
        authMethod: 'auto',
        ...fields,
      };
      hosts.push(entry);
      const persisted = persistSettings(settings);
      if (!persisted.ok) return { ok: false, error: 'Could not write settings' };
      return { ok: true, hostEntry: entry };
    }

    const { target, error } = findHostForMutation(hosts, { host, hostId });
    if (error) return { ok: false, error };

    if (action === 'delete') {
      settings.sshHosts = hosts.filter((h) => h !== target);
      const persisted = persistSettings(settings);
      if (!persisted.ok) return { ok: false, error: 'Could not write settings' };
      deleteTopicsByHost(target.id);
      return { ok: true, hostEntry: target };
    }

    // update
    if (!fields || Object.keys(fields).length === 0) {
      return { ok: false, error: 'update 需要至少一个字段' };
    }
    if (
      'name' in fields &&
      fields.name !== target.name &&
      hosts.some((h) => h && h !== target && h.name === fields.name)
    ) {
      return { ok: false, error: `已存在名为 "${fields.name}" 的主机` };
    }
    const before = hostFingerprint(target);
    for (const [key, value] of Object.entries(fields)) {
      if (value == null) delete target[key];
      else target[key] = value;
    }
    const after = hostFingerprint(target);
    const persisted = persistSettings(settings);
    if (!persisted.ok) return { ok: false, error: 'Could not write settings' };
    if (before !== after) {
      // Identity changed → grants and cwd for this host are void across all topics.
      const store = topicStore.readStore();
      let changed = false;
      for (const topic of store.topics || []) {
        if (!topic?.host || topic.host.hostId !== target.id) continue;
        if (topic.host.grants && target.id in topic.host.grants) {
          delete topic.host.grants[target.id];
          changed = true;
        }
        if (topic.host.cwdByHost && target.id in topic.host.cwdByHost) {
          delete topic.host.cwdByHost[target.id];
          changed = true;
        }
      }
      if (changed) topicStore.writeStore(store);
    }
    return { ok: true, hostEntry: target };
  }

  /** Delete every host conversation bound to hostId (abort streams first). */
  function deleteTopicsByHost(hostId) {
    return topicStore.deleteTopicsByHost(hostId);
  }

  /** Unique saved-host id for an exact name, or null (missing / ambiguous). */
  function resolveHostIdByName(hostName) {
    const matches = getHosts().filter((h) => h && h.name === hostName);
    return matches.length === 1 ? matches[0].id : null;
  }

  /** Live saved-host identities without authentication material. */
  function listSavedHosts() {
    return getHosts().filter((h) => h?.id && h?.name).map((h) => ({
      id: h.id, name: h.name, host: h.host, port: h.port || 22, user: h.user,
    }));
  }

  /** Saved hosts matching a user-supplied name, address, or id. Exact hits rank first. */
  function searchSavedHosts(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const ranked = [];
    for (const h of getHosts()) {
      if (!h?.id || !h?.name) continue;
      const name = String(h.name).toLowerCase();
      const addr = String(h.host || '').toLowerCase();
      const id = String(h.id).toLowerCase();
      const userHost = `${String(h.user || '').toLowerCase()}@${addr}`;
      let score = 0;
      if (id === q || name === q) score = 3;
      else if (name.startsWith(q) || addr === q || userHost === q) score = 2;
      else if (name.includes(q) || addr.includes(q) || userHost.includes(q)) score = 1;
      if (score) ranked.push({ h, score });
    }
    ranked.sort((a, b) => b.score - a.score || String(a.h.name).localeCompare(String(b.h.name)));
    return ranked.map((row) => row.h);
  }

  /**
   * Builds a hostRuntime for a topic that has no bound SSH host
   * (origin === 'terminal' local conversations in the terminal page).
   * Identical shape to resolveTerminalRuntime but backed by an in-memory
   * per-request grant map instead of a terminal session's agentHostState.
   */
  function resolveLocalConversationRuntime(topicId) {
    const topic = topicStore.getTopic(topicId);
    if (!topic) throw new Error('对话不存在或已被删除');
    const validate = () => {
      if (!topicStore.getTopic(topicId)) throw new Error('对话已被删除');
    };
    validate();
    // Per-request in-memory state; not persisted (same semantics as terminal drawer).
    const state = { grants: {}, cwdByHost: {} };
    return {
      topicId,
      hostId: null,
      defaultHostId: null,
      hostName: undefined,
      hostUser: undefined,
      assertValid: validate,
      describeHost, fingerprintOf, resolveConnectParams, resolveHostIdByName,
      searchSavedHosts, listSavedHosts, applyHostSettingsMutation, forceApproval,
      operationFingerprintOf,
      captureOperation: (targetHostId, options) => captureOperation(
        targetHostId,
        options,
        () => {
          const entry = state.cwdByHost[targetHostId];
          return entry?.identity === fingerprintOf(targetHostId) ? entry.path : null;
        },
      ),
      assertOperation: (operation) => {
        validate();
        return assertOperation(operation);
      },
      isGranted: (target) => {
        validate();
        const fp = fingerprintOf(target);
        return !!fp && state.grants[target] === fp;
      },
      ensureGrant: (_scope, target) => {
        validate();
        const fp = fingerprintOf(target);
        if (!fp) return false;
        state.grants[target] = fp;
        return true;
      },
      getCwd: (_scope, target) => {
        validate();
        const entry = state.cwdByHost[target];
        return entry?.identity === fingerprintOf(target) ? entry.path : null;
      },
      setCwd: (_scope, target, cwdPath) => {
        validate();
        const fp = fingerprintOf(target);
        if (!fp) return false;
        state.cwdByHost[target] = { identity: fp, path: cwdPath };
        return true;
      },
    };
  }

  return {
    resolveHostRuntime,
    resolveLocalConversationRuntime,
    resolveTerminalRuntime,
    resolveSelectedHostsRuntime,
    getTopic: (topicId) => topicStore.getTopic(topicId),
    fingerprintOf,
    resolveConnectParams,
    getCwd,
    setCwd,
    ensureGrant,
    forceApproval,
    resolveHostIdByName,
    searchSavedHosts,
    listSavedHosts,
    applyHostSettingsMutation,
    deleteTopicsByHost,
  };
}

module.exports = {
  createHostConversationService,
  hostFingerprint,
  CROSS_HOST_TOOL_NAMES,
  findHostForMutation,
};
