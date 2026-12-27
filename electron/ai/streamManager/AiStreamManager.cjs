const { pipeStreamLoop } = require('./pipeStreamLoop.cjs');
const { unseenLegacyEvents, markLegacyCursor } = require('./legacyReplay.cjs');
const { sendToWebContents } = require('../topicBroadcast.cjs');

const GRACE_MS = 30_000;
const DEFAULT_IDLE_MS = 30 * 60 * 1000;
const APPROVAL_IDLE_MS = 2 * 60 * 60 * 1000;

class IdleTimeoutController {
  constructor(timeoutMs) {
    this.timeoutMs = timeoutMs;
    this.controller = new AbortController();
    this.timer = null;
    this.reset();
  }

  get signal() {
    return this.controller.signal;
  }

  reset(durationMs) {
    if (this.timer) clearTimeout(this.timer);
    const ms = durationMs ?? this.timeoutMs;
    this.timer = setTimeout(() => {
      if (!this.controller.signal.aborted) {
        this.controller.abort(new DOMException('Stream idle timeout exceeded', 'TimeoutError'));
      }
    }, ms);
  }

  cleanup() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

function withIdleTimeout(source, controller, timeoutMs) {
  // Do not start a long-lived timer if the source is already locked.
  const reader = source.getReader();
  const idle = new IdleTimeoutController(timeoutMs);
  let finished = false;
  const onIdleAbort = () => {
    if (!controller.signal.aborted) {
      controller.abort(new DOMException('Stream idle timeout exceeded', 'TimeoutError'));
    }
  };
  idle.signal.addEventListener('abort', onIdleAbort, { once: true });

  const cleanup = () => {
    if (finished) return;
    finished = true;
    idle.cleanup();
    idle.signal.removeEventListener('abort', onIdleAbort);
    reader.releaseLock();
  };

  const stream = new ReadableStream({
    async pull(dest) {
      try {
        const { done, value } = await reader.read();
        if (finished) return;
        if (done) {
          cleanup();
          dest.close();
          return;
        }
        idle.reset();
        dest.enqueue(value);
      } catch (err) {
        cleanup();
        dest.error(err);
      }
    },
    cancel(reason) {
      const cancelled = reader.cancel(reason);
      cleanup();
      return cancelled;
    },
  });

  return { stream, idle };
}

/**
 * Simplified AiStreamManager — Cherry Studio pattern for DesktopFairy.
 */
class AiStreamManager {
  constructor() {
    /** @type {Map<string, object>} */
    this.activeStreams = new Map();
    /** @type {Map<string, Set<import('electron').WebContents>>} */
    this.pendingListeners = new Map();
  }

  _adoptPendingListeners(topicId, entry) {
    const pending = this.pendingListeners.get(topicId);
    if (!pending) return;
    for (const listener of pending) entry.listeners.add(listener);
    this.pendingListeners.delete(topicId);
  }

  /**
   * @param {object} input
   * @param {string} input.topicId
   * @param {() => Promise<ReadableStream>} input.createStream
   * @param {(chunk: object) => void} input.onChunk
   * @param {(result: object) => void} input.onDone
   * @param {(err: Error) => void} input.onError
   */
  startStream({
    topicId,
    requestId,
    createStream,
    chatMode = "normal",
    terminalSessionId,
    onChunk,
    onDone,
    onError,
    idleTimeoutMs = DEFAULT_IDLE_MS,
  }) {
    const existing = this.activeStreams.get(topicId);
    if (existing?.status === 'streaming') {
      return { mode: 'blocked', requestId: existing.requestId };
    }

    if (existing?.graceTimer) {
      clearTimeout(existing.graceTimer);
      existing.graceTimer = null;
    }

    const controller = new AbortController();
    const entry = {
      topicId,
      requestId,
      controller,
      status: 'streaming',
      chatMode,
      terminalSessionId,
      taskAuto: false,
      buffer: [],
      legacyBuffer: [],
      legacyBase: 0,
      legacyCursors: new WeakMap(),
      listeners: existing?.listeners ?? new Set(),
      graceTimer: null,
      startedAt: Date.now(),
      idle: null,
    };
    this._adoptPendingListeners(topicId, entry);
    this.activeStreams.set(topicId, entry);

    void this._executeStream(entry, {
      createStream,
      onChunk,
      onDone,
      onError,
      idleTimeoutMs,
    });

    return { mode: 'started', requestId };
  }

  async _executeStream(entry, { createStream, onChunk, onDone, onError, idleTimeoutMs }) {
    const { topicId, requestId, controller } = entry;

    const broadcast = (channel, payload) => {
      for (const listener of entry.listeners) {
        sendToWebContents(listener, channel, payload);
      }
    };

    const safeOnChunk = (chunk) => {
      entry.buffer.push(chunk);
      if (entry.buffer.length > 10_000) entry.buffer.shift();
      onChunk?.(chunk);
      broadcast('ai:stream:chunk', { topicId, requestId, chunk });
    };

    try {
      const streamResult = await createStream();
      const rawStream = streamResult?.stream ?? streamResult;
      const usagePromise = streamResult?.usagePromise;
      const { stream: idleStream, idle } = withIdleTimeout(rawStream, controller, idleTimeoutMs);
      entry.idle = idle;

      const { streamErrorText, threw, lastFinishReason } = await pipeStreamLoop(idleStream, controller.signal, {
        onChunk: safeOnChunk,
      });

      if (threw && threw.name !== 'AbortError') throw threw;
      if (streamErrorText) throw new Error(streamErrorText);

      let usage = null;
      if (usagePromise) {
        try {
          usage = await usagePromise;
        } catch {
          usage = null;
        }
      }

      entry.status = controller.signal.aborted ? 'aborted' : 'done';
      const donePayload = {
        topicId,
        requestId,
        status: entry.status === 'aborted' ? 'aborted' : 'success',
        isTopicDone: true,
        // agent stopped mid-loop because stopWhen fired while the LLM still wanted to call tools
        maxTurnsReached: !controller.signal.aborted && lastFinishReason === 'tool-calls',
        usage: usage || undefined,
      };
      onDone?.(donePayload);
      broadcast('ai:stream:done', donePayload);
    } catch (err) {
      entry.status = controller.signal.aborted ? 'aborted' : 'error';
      const errorPayload = {
        topicId,
        requestId,
        isTopicDone: true,
        message: String(err?.message || err),
        aborted: controller.signal.aborted,
      };
      onError?.(errorPayload);
      broadcast('ai:stream:error', errorPayload);
      if (!controller.signal.aborted) {
        broadcast('ai:stream:done', {
          topicId,
          requestId,
          status: 'error',
          isTopicDone: true,
        });
      }
    } finally {
      require('../../browserService.cjs').browser.release(topicId, requestId);
      if (this.activeStreams.get(topicId) === entry) {
        this.scheduleGrace(topicId);
      }
    }
  }

  scheduleGrace(topicId) {
    const entry = this.activeStreams.get(topicId);
    if (!entry || entry.status === 'streaming') return;
    // The replay lifetime starts at completion. Reopening a tab must not
    // cancel or indefinitely extend it. Queue subscriptions survive expiry.
    if (entry.graceTimer) return;
    entry.graceTimer = setTimeout(() => {
      const cur = this.activeStreams.get(topicId);
      if (cur !== entry || cur.status === 'streaming') return;
      // Queue subscriptions outlive the completed stream's replay buffer.
      for (const listener of cur.listeners) {
        if (listener.isDestroyed()) continue;
        if (!this.pendingListeners.has(topicId)) this.pendingListeners.set(topicId, new Set());
        this.pendingListeners.get(topicId).add(listener);
      }
      this.activeStreams.delete(topicId);
    }, GRACE_MS);
  }

  attach(topicId, webContents) {
    const entry = this.activeStreams.get(topicId);
    if (!entry) {
      if (!this.pendingListeners.has(topicId)) {
        this.pendingListeners.set(topicId, new Set());
      }
      this.pendingListeners.get(topicId).add(webContents);
      return { attached: false, chunks: [], legacyEvents: [] };
    }

    const legacyEvents = unseenLegacyEvents(entry, webContents);
    entry.listeners.add(webContents);
    markLegacyCursor(entry, webContents);
    return {
      attached: true,
      chunks: [...entry.buffer],
      legacyEvents,
      status: entry.status,
      ...(entry.status === 'streaming' && entry.taskAuto ? { taskAuto: true } : {}),
      requestId: entry.requestId,
    };
  }

  detach(topicId, webContents) {
    const entry = this.activeStreams.get(topicId);
    if (entry) {
      entry.listeners.delete(webContents);
      if (entry.listeners.size === 0 && entry.status !== 'streaming') {
        this.scheduleGrace(topicId);
      }
      return;
    }

    const pending = this.pendingListeners.get(topicId);
    if (pending?.delete(webContents) && !pending.size) this.pendingListeners.delete(topicId);
  }

  detachWindow(webContents) {
    for (const entry of this.activeStreams.values()) {
      entry.listeners.delete(webContents);
    }
    for (const [topicId, pending] of this.pendingListeners) {
      pending.delete(webContents);
      if (!pending.size) this.pendingListeners.delete(topicId);
    }
  }

  abortTerminal(sessionId) {
    if (!sessionId) return;
    for (const [topicId, entry] of this.activeStreams) {
      if (entry.terminalSessionId !== sessionId || entry.status !== 'streaming' ||
          this.activeStreams.get(topicId) !== entry || entry.controller.signal.aborted) continue;
      entry.acceptingInput = false;
      this.abort(topicId);
    }
  }

  abort(topicId) {
    const entry = this.activeStreams.get(topicId);
    if (!entry) return false;
    entry.controller.abort();
    return true;
  }



  extendIdleForApproval(topicId, idle) {
    if (idle?.reset) idle.reset(APPROVAL_IDLE_MS);
  }

  isTopicStreaming(topicId) {
    return this.activeStreams.get(topicId)?.status === 'streaming';
  }
}

const manager = new AiStreamManager();

module.exports = {
  AiStreamManager,
  manager,
  withIdleTimeout,
  IdleTimeoutController,
  DEFAULT_IDLE_MS,
  APPROVAL_IDLE_MS,
};
