const pending = new Map();
const pendingAnswers = new Map();

function makeApprovalId(requestId, toolCallId) {
  return `${requestId}::${toolCallId}`;
}

const makeAnswerId = makeApprovalId;

// Only a window attached to the live request may answer one of its cards.
function liveInteraction(manager, sender, { topicId, requestId }, id) {
  if (typeof topicId !== 'string' || typeof requestId !== 'string' || !requestId ||
      typeof id !== 'string' || !id.startsWith(`${requestId}::`)) return null;
  const entry = manager.activeStreams.get(topicId);
  if (entry?.requestId !== requestId || entry.status !== 'streaming' ||
      entry.controller.signal.aborted || !entry.listeners.has(sender)) return null;
  return entry;
}

function registerToolApprovalHandlers(ipcMain, manager) {
  ipcMain.handle('agent:tool:approve', async ({ sender }, payload) => {
    const { approvalId, approved } = payload || {};
    if (typeof approved !== 'boolean' || !liveInteraction(manager, sender, payload, approvalId)) return false;
    return dispatchToolApproval(approvalId, approved);
  });

  ipcMain.handle('agent:tool:answer', async ({ sender }, payload) => {
    const { answerId, answers } = payload || {};
    if (!answers || typeof answers !== 'object' || Array.isArray(answers) ||
        !liveInteraction(manager, sender, payload, answerId)) return false;
    return dispatchUserAnswer(answerId, answers);
  });
}

/** @returns {'approved' | 'denied' | 'aborted'} */
function waitForToolApproval({ approvalId, signal, force = false }) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve('aborted');
      return;
    }

    const onAbort = () => entry.resolve('aborted');
    const entry = {
      force: force === true,
      resolve: (result) => {
        pending.delete(approvalId);
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      },
    };

    pending.set(approvalId, entry);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * @returns {Promise<{ kind: 'answered', answers: Record<string, string> } | { kind: 'aborted' }>}
 */
function waitForUserAnswer({ answerId, signal }) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ kind: 'aborted' });
      return;
    }

    const onAbort = () => entry.resolve({ kind: 'aborted' });
    const entry = {
      resolve: (result) => {
        pendingAnswers.delete(answerId);
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      },
    };

    pendingAnswers.set(answerId, entry);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function dispatchToolApproval(approvalId, approved) {
  const entry = pending.get(approvalId);
  if (!entry) return false;
  entry.resolve(approved ? 'approved' : 'denied');
  return true;
}

function dispatchUserAnswer(answerId, answers) {
  const entry = pendingAnswers.get(answerId);
  if (!entry) return false;
  const normalized = Object.fromEntries(Object.entries(answers).map(([key, value]) => [key, String(value ?? '')]));
  entry.resolve({ kind: 'answered', answers: normalized });
  return true;
}

function pendingTaskApproval(manager, sender, payload) {
  if (!pending.has(payload?.approvalId)) return null;
  return liveInteraction(manager, sender, payload, payload.approvalId);
}

/**
 * Approve every tool still waiting on this request.
 * Used by task-scoped approval so parallel tools that already entered
 * waitForToolApproval (UI may still show 准备中) are not left hanging.
 * Only switching the entire task to auto includes forced approvals.
 * Does not touch AskUserQuestion answer waits.
 */
function approveRequestApprovals(requestId, { includeForced = false } = {}) {
  if (!requestId) return 0;
  const prefix = `${requestId}::`;
  let count = 0;
  for (const [id, entry] of [...pending.entries()]) {
    if (!id.startsWith(prefix)) continue;
    if (entry.force && !includeForced) continue;
    entry.resolve('approved');
    count += 1;
  }
  return count;
}

function abortRequestApprovals(requestId) {
  const prefix = `${requestId}::`;
  let count = 0;
  for (const [id, entry] of pending.entries()) {
    if (!id.startsWith(prefix)) continue;
    pending.delete(id);
    entry.resolve('aborted');
    count += 1;
  }
  for (const [id, entry] of pendingAnswers.entries()) {
    if (!id.startsWith(prefix)) continue;
    pendingAnswers.delete(id);
    entry.resolve({ kind: 'aborted' });
    count += 1;
  }
  return count;
}

function clearAllToolApprovals() {
  for (const [, entry] of pending.entries()) {
    entry.resolve('aborted');
  }
  pending.clear();
  for (const [, entry] of pendingAnswers.entries()) {
    entry.resolve({ kind: 'aborted' });
  }
  pendingAnswers.clear();
}

/**
 * One in-stream user-interaction lifecycle: register → show card → wait →
 * terminal state. Callers keep only the business meaning of the question and
 * the answer; event/close choreography lives here.
 * @returns {Promise<{ kind: 'aborted' } | { kind: 'answered', answers: Record<string, string>, close: (message: string, ok?: boolean) => void }>}
 */
async function askUserInStream({ requestId, safeSend, onApprovalWaitStart, signal, toolCallId, questions }) {
  const answerId = makeAnswerId(requestId, toolCallId);
  const toolArgs = JSON.stringify({ questions });
  const emit = (patch) => safeSend?.('agent:stream:tool', {
    requestId,
    toolCallId,
    toolName: 'AskUserQuestion',
    toolArgs,
    approvalId: answerId,
    ...patch,
  });
  emit({ status: 'awaiting_input' });
  onApprovalWaitStart?.();
  const result = await waitForUserAnswer({ answerId, signal });
  if (result.kind === 'aborted') {
    emit({ status: 'error', message: '已取消' });
    return { kind: 'aborted' };
  }
  return {
    kind: 'answered',
    answers: result.answers,
    close: (message, ok = true, details) => emit({ status: 'done', resultPreview: JSON.stringify({ ok, message, details }) }),
  };
}

module.exports = {
  makeApprovalId,
  makeAnswerId,
  askUserInStream,
  registerToolApprovalHandlers,
  waitForToolApproval,
  waitForUserAnswer,
  dispatchToolApproval,
  dispatchUserAnswer,
  approveRequestApprovals,
  pendingTaskApproval,
  abortRequestApprovals,
  clearAllToolApprovals,
};
