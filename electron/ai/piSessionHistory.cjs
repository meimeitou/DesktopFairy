const { rmSync } = require('node:fs');
const { piSessionPath } = require('./piChatPaths.cjs');

const activeSessions = new Map();

function retainPiSession(topicId) {
  const state = { discard: false };
  activeSessions.set(topicId, state);
  return () => {
    if (activeSessions.get(topicId) === state) activeSessions.delete(topicId);
    if (state.discard) rmSync(piSessionPath(topicId), { force: true });
  };
}

function deletePiSession(topicId) {
  void require('./piMcp.cjs').closeTopicMcp(topicId)?.catch((error) => {
    console.warn('[MCP] Failed to close deleted topic:', error.message);
  });
  const active = activeSessions.get(topicId);
  if (active) active.discard = true;
  else rmSync(piSessionPath(topicId), { force: true });
}

// Apply branch-local edits before Pi projects the transcript for either a prompt
// or compaction. This also covers legacy sessions, rewinds and disabled plugins.
// Keep the call/result pairing and ordinary chat text intact.
function redactMemoryHistory(manager) {
  const hidden = '历史记忆工具结果已隐藏，请以当前对话的共享记忆为准。';
  const calls = new Set();
  for (const { sourceEntry, messages } of manager.buildSessionProjection().entries) {
    const [message] = messages;
    if (sourceEntry.type !== 'message' || !message) continue;
    if (message.role === 'assistant') {
      let changed = false;
      const content = message.content.map(part => {
        if (part.type !== 'toolCall' || !['memory_read', 'memory_write'].includes(part.name)) return part;
        calls.add(part.id);
        if (!Object.keys(part.arguments ?? {}).length) return part;
        changed = true;
        return { ...part, arguments: {} };
      });
      if (changed) manager.appendContextEdit(sourceEntry.id, { content });
    } else if (message.role === 'toolResult' &&
      (['memory_read', 'memory_write'].includes(message.toolName) || calls.has(message.toolCallId))) {
      if (message.content.length !== 1 || message.content[0].text !== hidden) {
        manager.appendContextEdit(sourceEntry.id, { content: hidden });
      }
    }
  }
}

function openPiHistory(sdk, { topicId, cwd, history, contextEpoch = '', rewindMessageId }) {
  const manager = sdk.SessionManager.open(piSessionPath(topicId), undefined, cwd);
  const entries = manager.getEntries();
  const branchPoint = rewindMessageId && entries.findLast((entry) =>
    entry.type === 'custom' && entry.customType === 'desktopfairy-user' && entry.data === rewindMessageId);
  if (branchPoint) manager.branch(branchPoint.id);

  const currentEpoch = manager.getBranch().findLast((entry) =>
    entry.type === 'custom' && entry.customType === 'desktopfairy-context')?.data;
  if (!entries.length || currentEpoch !== contextEpoch || (rewindMessageId && !branchPoint)) {
    manager.resetLeaf();
    manager.appendCustomEntry('desktopfairy-context', contextEpoch);
    for (const message of history) manager.appendMessage(message);
  }
  redactMemoryHistory(manager);
  return manager;
}

module.exports = { openPiHistory, redactMemoryHistory, retainPiSession, deletePiSession };
