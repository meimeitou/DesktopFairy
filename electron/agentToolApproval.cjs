const pending = new Map();
const pendingAnswers = new Map();

function makeApprovalId(requestId, toolCallId) {
  return `${requestId}::${toolCallId}`;
}

const makeAnswerId = makeApprovalId;

function registerToolApprovalHandlers(ipcMain) {
  ipcMain.handle('agent:tool:approve', async (_event, payload) => {
    const { approvalId, approved } = payload || {};
    if (!approvalId) throw new Error('approvalId required');
    return dispatchToolApproval(String(approvalId), approved !== false);
  });

  ipcMain.handle('agent:tool:answer', async (_event, payload) => {
    const { answerId, answers } = payload || {};
    if (!answerId) throw new Error('answerId required');
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
      throw new Error('answers object required');
    }
    return dispatchUserAnswer(String(answerId), answers);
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

function isPendingRequestApproval(requestId, approvalId) {
  return typeof approvalId === 'string' && approvalId.startsWith(`${requestId}::`) &&
    pending.get(approvalId)?.force === false;
}

/**
 * Approve every tool still waiting on this request.
 * Used by task-scoped approval so parallel tools that already entered
 * waitForToolApproval (UI may still show 准备中) are not left hanging.
 * Force entries (cross-host grants, ssh_hosts writes) are skipped — only an
 * explicit per-card decision (or abort) can resolve them.
 * Does not touch AskUserQuestion answer waits.
 */
function approveRequestApprovals(requestId) {
  if (!requestId) return 0;
  const prefix = `${requestId}::`;
  let count = 0;
  for (const [id, entry] of [...pending.entries()]) {
    if (!id.startsWith(prefix)) continue;
    if (entry.force) continue; // force items need an explicit per-card decision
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
    close: (message, ok = true) => emit({ status: 'done', resultPreview: JSON.stringify({ ok, message }) }),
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
  isPendingRequestApproval,
  abortRequestApprovals,
  clearAllToolApprovals,
};
