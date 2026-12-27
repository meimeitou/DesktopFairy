'use strict';

// Reload the existing chat surface so it can hydrate and attach to live
// streams. Never submit a request here or recreate the BrowserWindow.
function installChatRendererRecovery(contents, isQuitting, releaseDocument) {
  // WebContents survives a reload or a renderer crash. Its old document
  // cannot unmount React or disconnect its PTYs, SSH sessions and listeners.
  // Same-document navigation and hiding the window keep the sessions alive.
  contents.on('did-navigate', releaseDocument);
  contents.once('destroyed', releaseDocument);
  let retryAfter = 0;
  contents.on('render-process-gone', (_event, { reason }) => {
    releaseDocument();
    if (reason !== 'crashed' && reason !== 'oom') return;
    const now = Date.now();
    if (isQuitting() || contents.isDestroyed() || now < retryAfter) return;
    retryAfter = now + 60_000;
    console.warn('[chat] renderer exited, reloading', reason);
    contents.reload();
  });
}

module.exports = { installChatRendererRecovery };
