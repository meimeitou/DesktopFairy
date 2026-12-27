const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');

/** Main-owned durable input ledger. Synchronous mutations are the topic's linearization point. */
class AgentInputQueue {
  constructor(directory = null) {
    this.directory = directory;
    this.topics = new Map();
  }
  file(topicId) {
    return this.directory && path.join(this.directory, createHash('sha256').update(topicId).digest('hex') + '.json');
  }
  remember(topicId, ledger) {
    this.topics.delete(topicId);
    if (!ledger.rows.length && !ledger.acknowledgedIds.size) return;
    this.topics.set(topicId, ledger);
    // Only durable entries can be evicted. Prepared inputs can include images.
    if (this.directory && this.topics.size > 16) this.topics.delete(this.topics.keys().next().value);
  }
  ledger(topicId) {
    const cached = this.topics.get(topicId);
    if (cached) {
      this.remember(topicId, cached);
      return cached;
    }

    let rows = [];
    const acknowledgedIds = new Set();
    const file = this.file(topicId);
    if (file && fs.existsSync(file)) {
      const raw = fs.readFileSync(file, 'utf8');
      try {
        const data = JSON.parse(raw);
        if (data.topicId !== topicId || !Array.isArray(data.rows)) throw new Error('invalid');
        for (const id of data.acknowledgedIds || []) acknowledgedIds.add(id);
        rows = data.rows;
      } catch {
        // Corrupted or mismatched file — delete it so the topic starts clean.
        fs.rmSync(file, { force: true });
      }
    }

    // Older ledgers stored the entire message after acknowledging it.
    const pendingRows = rows.filter((row) => {
      if (row.status !== 'injected' || row.saved !== true) return true;
      acknowledgedIds.add(row.message.id);
      return false;
    });
    const ledger = { rows: pendingRows, acknowledgedIds };
    this.remember(topicId, ledger);
    if (pendingRows.length !== rows.length) {
      try {
        this.commit(topicId, pendingRows, acknowledgedIds);
      } catch (error) {
        // The legacy file is still usable; the next queue write will compact it.
        console.warn('Failed to compact the saved input queue:', error.message);
      }
    }
    return ledger;
  }
  rows(topicId) {
    return this.ledger(topicId).rows;
  }
  commit(topicId, rows, acknowledgedIds = this.ledger(topicId).acknowledgedIds) {
    const file = this.file(topicId);
    if (file) {
      fs.mkdirSync(this.directory, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify({ topicId, rows, acknowledgedIds: [...acknowledgedIds] }));
      fs.renameSync(file + '.tmp', file);
    }
    this.remember(topicId, { rows, acknowledgedIds });
  }
  enqueue(topicId, input, terminalSessionId) {
    const { rows, acknowledgedIds } = this.ledger(topicId);
    if (!input?.message || typeof input.message.id !== 'string' || !input.message.id ||
        typeof input.message.content !== 'string' || input.apiMessage?.role !== 'user' ||
        !(typeof input.apiMessage.content === 'string' || Array.isArray(input.apiMessage.content))) {
      throw new Error('补充消息格式无效');
    }
    if (acknowledgedIds.has(input.message.id) || rows.some((row) => row.message.id === input.message.id)) return;
    const message = {
      id: input.message.id, role: 'user', content: input.message.content,
      attachments: input.message.attachments, agentInputContent: input.apiMessage.content, timestamp: Date.now(),
    };
    this.commit(topicId, [...rows, {
      message, apiMessage: { role: 'user', content: input.apiMessage.content },
      ...(terminalSessionId?.startsWith('ssh_') && { terminalSessionId }),
      terminalContext: input.terminalContext, status: 'pending',
    }]);
  }
  pending(topicId, sessionId) {
    const ssh = sessionId?.startsWith('ssh_') ? sessionId : undefined;
    return this.rows(topicId).filter(row => row.status === 'pending' && row.terminalSessionId === ssh);
  }
  consume(topicId, requestId, metadata = {}, sessionId) {
    const pending = this.pending(topicId, sessionId);
    if (!pending.length) return [];
    const eligible = new Set(pending);
    const next = this.rows(topicId).map(row => eligible.has(row) ? { ...row, message: { ...row.message, ...metadata }, status: 'injected', requestId } : row);
    this.commit(topicId, next);
    const ids = new Set(pending.map((r) => r.message.id));
    return next.filter((r) => ids.has(r.message.id));
  }
  withdraw(topicId, id) {
    const rows = this.rows(topicId);
    const row = rows.find((r) => r.message.id === id && r.status === 'pending');
    if (!row) return null;
    this.commit(topicId, rows.filter((r) => r !== row));
    return row.message;
  }
  acknowledge(topicId, messageIds) {
    const { rows, acknowledgedIds } = this.ledger(topicId);
    if (!rows.length) return;
    const ids = new Set(messageIds);
    const next = rows.filter((row) => row.status !== 'injected' || !ids.has(row.message.id));
    if (next.length === rows.length) return;
    const retained = new Set(acknowledgedIds);
    for (const row of rows) {
      if (row.status === 'injected' && ids.has(row.message.id)) retained.add(row.message.id);
    }
    this.commit(topicId, next, retained);
  }
  snapshot(topicId) {
    return this.rows(topicId).map(({ message, status, requestId, terminalSessionId }) => ({ message, status, requestId, ...(terminalSessionId && {terminalSessionId}) }));
  }
  clear(topicId) {
    const file = this.file(topicId);
    if (file) fs.rmSync(file, { force: true });
    this.topics.delete(topicId);
  }
}
module.exports = { AgentInputQueue };
