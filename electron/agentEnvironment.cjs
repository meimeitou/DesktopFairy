/** Environment comes from persisted topic/session bindings, never an agent role. */
function resolveAgentEnvironment({
  topicId,
  terminalSessionId,
  selectedHosts,
  resourceTarget,
  sender,
  hostConversationService,
  getSessionService = (id) => id.startsWith('ssh_') ? require('./sshService.cjs') : require('./ptyService.cjs'),
}) {
  if (resourceTarget && resourceTarget.kind !== 'terminal') {
    const validate = () => {
      const current = hostConversationService.getTopic(topicId);
      if (!current || current.terminalTabId || current.host) throw new Error('对话或操作对象已变化');
      require('./resourceTarget.cjs').resolveResourceTarget(resourceTarget,require('./settingsSnapshot.cjs').getSnapshot(),terminalSessionId);
    };
    validate();
    const project = resourceTarget.kind === 'project';
    if (!resourceTarget.host) return { context:'local', localCwd:project ? resourceTarget.path : undefined,
      memoryHost:require('./ai/plugins/memoryStore.cjs').LOCAL_HOST, assertValid:validate };
    const hostRuntime = hostConversationService.resolveSelectedHostsRuntime(topicId,[resourceTarget.host]);
    if (project && !hostRuntime.setCwd(topicId,resourceTarget.hostId,resourceTarget.path)) throw new Error('无法设置项目目录');
    return { context:'host',hostRuntime,assertValid:() => { validate(); hostRuntime.assertValid(); } };
  }
  if (selectedHosts?.length) {
    if (terminalSessionId || hostConversationService.getTopic?.(topicId)?.terminalTabId)
      throw new Error('不能在已绑定终端的请求中切换为选机任务');
    const hostRuntime = hostConversationService.resolveSelectedHostsRuntime(topicId, selectedHosts);
    return { context: 'host', hostRuntime, assertValid: hostRuntime.assertValid };
  }
  const topic = topicId && typeof hostConversationService?.getTopic === 'function'
    ? hostConversationService.getTopic(topicId)
    : null;
  if (terminalSessionId) {
    const drawerTopic = topicId?.startsWith('terminal:') || topicId?.startsWith('legacy:');
    const temporary = resourceTarget?.kind === 'terminal' && topic && !topic.terminalTabId && resourceTarget.sessionId === terminalSessionId;
    if (!drawerTopic && !topic?.terminalTabId && !temporary) {
      throw new Error('终端请求缺少终端对话标识');
    }
    const service = getSessionService(terminalSessionId);
    const session = service.getOwnedSession(terminalSessionId, sender);
    const assertValid = () => {
      const current = service.getOwnedSession(terminalSessionId, sender);
      if (temporary) {
        const currentTopic = hostConversationService.getTopic(topicId);
        if (!currentTopic || currentTopic.terminalTabId) throw new Error('当前对话已变化');
        require('./terminalSessionState.cjs').assertTab(current,resourceTarget.id);
        if ((current.savedHostId || 'local') !== resourceTarget.hostId) throw new Error('终端所属主机已变化');
      } else if (current.tabId && !drawerTopic) {
        const bound = hostConversationService.getTopic(topicId);
        require('./terminalSessionState.cjs').assertTab(current, bound?.terminalTabId);
        const binding = bound?.terminalBinding;
        if (binding) {
          const remote = terminalSessionId.startsWith('ssh_');
          const matches = binding.kind === 'local' ? !remote :
            binding.kind === 'ssh' ? remote && current.savedHostId === binding.hostId &&
              current.savedHostFingerprint === binding.hostFingerprint :
            binding.kind === 'quick' && remote && !current.savedHostId &&
              current.remoteUser === binding.user && current.remoteHost === binding.host && current.remotePort === binding.port;
          if (!matches) throw new Error('终端连接与对话主机不匹配，请重新连接');
        }
      }
      return current;
    };
    assertValid();
    const hostRuntime = hostConversationService.resolveTerminalRuntime(session, terminalSessionId, assertValid);
    // Bound local and SSH terminals share one tool scene; prompts distinguish the host.
    const context = 'terminal';
    const { LOCAL_HOST, hostTarget } = require('./ai/plugins/memoryStore.cjs');
    const memoryHost = !terminalSessionId.startsWith('ssh_') ? LOCAL_HOST
      : !session.savedHostId && session.remoteHost ? hostTarget('quick',
        JSON.stringify([session.remoteUser, session.remoteHost, session.remotePort || 22]),
        [session.remoteUser, session.remoteHost].filter(Boolean).join('@')) : undefined;
    return {
      context, memoryHost,
      // The terminal picker grants access to this live shell only, including after reconnect.
      terminalTarget: topic?.terminalOnly && topic.terminalTabId ? {
        kind: 'terminal', id: topic.terminalTabId, name: topic.name, sessionId: terminalSessionId,
        hostId: session.savedHostId || (terminalSessionId.startsWith('ssh_') ? 'quick' : 'local'),
        ...(terminalSessionId.startsWith('ssh_') && { host: {
          user: session.remoteUser, host: session.remoteHost, port: session.remotePort || 22,
        } }),
      } : undefined,
      hostRuntime,
      getTerminalState: () => terminalSessionId.startsWith('ssh_')
        ? Promise.resolve({ kind: 'remote', reconnected: session.reconnected, remoteHost: `${session.remoteUser}@${session.remoteHost}` })
        : service.getTerminalForeground(terminalSessionId),
      assertValid: () => {
        assertValid();
        hostRuntime.assertValid();
      },
    };
  }
  if (topic?.terminalTabId) throw new Error('终端已断开，请重新连接后再发送');
  if (topicId?.startsWith('terminal:')) throw new Error('终端已断开，请重新连接后再发送');
  if (topicId && !topic && !topicId.startsWith('legacy:')) throw new Error('对话不存在或已被删除');
  if (topic?.host) {
    const hostRuntime = hostConversationService.resolveHostRuntime(topicId);
    return { context: 'host', hostRuntime, assertValid: hostRuntime.assertValid };
  }
  // Terminal-page local conversations (origin === 'terminal') share SSH tools
  // with the terminal drawer but run commands via bash (no terminal session).
  // Terminal tool is blocked.
  if (topic?.origin === 'terminal') {
    const hostRuntime = hostConversationService.resolveLocalConversationRuntime(topicId);
    return {
      context: 'terminal-local',
      hostRuntime,
      assertValid: hostRuntime.assertValid,
    };
  }
  // Local conversations expose ssh_* by default; hostRuntime lets them run.
  const localHostRuntime = topicId && topic && hostConversationService?.resolveLocalConversationRuntime
    ? (() => { try { return hostConversationService.resolveLocalConversationRuntime(topicId); } catch { return null; } })()
    : null;
  return {
    context: 'local',
    hostRuntime: localHostRuntime,
    assertValid: () => {
      if (topic && !hostConversationService.getTopic(topicId)) throw new Error('对话已被删除');
    },
  };
}

module.exports = { resolveAgentEnvironment };
