const path = require('node:path');
const { createHash } = require('node:crypto');

function piChatPath(...segments) {
  return path.join(require('electron').app.getPath('userData'), 'pi-chat', ...segments);
}

function piSessionPath(topicId) {
  const key = createHash('sha256').update(topicId).digest('hex');
  return piChatPath('agent-sessions', `${key}.jsonl`);
}

module.exports = { piChatPath, piSessionPath };
