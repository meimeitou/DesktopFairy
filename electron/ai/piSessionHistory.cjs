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
  return manager;
}

module.exports = { openPiHistory, retainPiSession, deletePiSession };
