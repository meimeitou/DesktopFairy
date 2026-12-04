/**
 * Broadcast IPC events to all webContents attached to a topic stream.
 */

const { pushLegacyEvent, markLegacyCursor } = require('./streamManager/legacyReplay.cjs');

function sendToWebContents(webContents, channel, data) {
  try {
    if (webContents && !webContents.isDestroyed()) {
      // WebContents can outlive its renderer frame during reload/teardown.
      // Electron's frame.send logs internally instead of throwing, so checking
      // only WebContents (or wrapping send in try/catch) cannot prevent noise
      // or correctly track delivery for legacy replay.
      const frame = webContents.mainFrame;
      if (!frame || frame.isDestroyed()) return false;
      frame.send(channel, data);
      return true;
    }
  } catch {
    /* gone */
  }
  return false;
}

/**
 * @param {import('./streamManager/AiStreamManager.cjs').AiStreamManager} manager
 * @param {string} topicId
 * @param {import('electron').WebContents | null | undefined} fallbackSender
 */
function broadcastToTopic(manager, topicId, fallbackSender, channel, data) {
  const entry = manager.activeStreams.get(topicId);
  let delivered = false;
  const recipients = [];

  if (entry?.listeners?.size) {
    for (const listener of entry.listeners) {
      if (sendToWebContents(listener, channel, data)) {
        delivered = true;
        recipients.push(listener);
      }
    }
  }

  if (!delivered && fallbackSender) {
    if (sendToWebContents(fallbackSender, channel, data)) {
      recipients.push(fallbackSender);
    }
  }

  if (entry) {
    pushLegacyEvent(entry, { channel, data });
    for (const wc of recipients) markLegacyCursor(entry, wc);
  }
}

module.exports = {
  broadcastToTopic,
  sendToWebContents,
};
