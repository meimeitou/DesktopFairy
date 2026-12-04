/**
 * Per-webContents cursor over the topic legacy event buffer.
 * Live delivery (listeners or fallback) advances the cursor so attach
 * replay does not re-apply chunks the window already consumed.
 */

const MAX_LEGACY_EVENTS = 10_000;
const ACTIVE_TOOL_STATUSES = new Set(['streaming', 'awaiting_approval', 'awaiting_input', 'running']);

function textPartId(event) {
  return event.channel === 'chat:stream:chunk' && typeof event.data?.delta === 'string' ? event.data.partId : undefined;
}

function ensureLegacyReplay(entry) {
  if (!entry.legacyBuffer) entry.legacyBuffer = [];
  if (entry.legacyBase == null) entry.legacyBase = 0;
  if (!entry.legacyCursors) entry.legacyCursors = new WeakMap();
}

function pushLegacyEvent(entry, event) {
  if (!entry) return;
  ensureLegacyReplay(entry);
  if (event.channel === 'agent:stream:tool' && event.data?.toolCallId) {
    entry.activeLegacyTools ??= new Map();
    const { toolCallId, status } = event.data;
    if (ACTIVE_TOOL_STATUSES.has(status)) entry.activeLegacyTools.set(toolCallId, event);
    else entry.activeLegacyTools.delete(toolCallId);
  }
  const partId = textPartId(event);
  if (partId) {
    entry.legacyTextParts ??= new Map();
    const delta = (entry.legacyTextParts.get(partId)?.data.delta || '') + event.data.delta;
    entry.legacyTextParts.set(partId, { ...event, data: { ...event.data, delta, snapshot: true } });
  }
  entry.legacyBuffer.push(event);
  if (entry.legacyBuffer.length > MAX_LEGACY_EVENTS) {
    entry.legacyBuffer.shift();
    entry.legacyBase += 1;
  }
}

function markLegacyCursor(entry, webContents) {
  if (!entry || !webContents) return;
  ensureLegacyReplay(entry);
  entry.legacyCursors.set(
    webContents,
    entry.legacyBase + entry.legacyBuffer.length,
  );
}

function unseenLegacyEvents(entry, webContents) {
  if (!entry) return [];
  ensureLegacyReplay(entry);
  const cursor = entry.legacyCursors.get(webContents);
  const fromAbs = cursor == null ? entry.legacyBase : cursor;
  const start = Math.max(0, fromAbs - entry.legacyBase);
  const replay = entry.legacyBuffer.slice(start);
  const restored = (event) => ({ ...event, data: { ...event.data, restoredActive: true } });
  const buffered = new Set(replay);
  const active = entry.status === 'streaming' ? [...(entry.activeLegacyTools?.values() ?? [])] : [];
  const activeEvents = new Set(active);
  const lastDelta = new Map();
  for (const event of replay) {
    const partId = textPartId(event);
    if (partId) lastDelta.set(partId, event);
  }
  const textParts = entry.legacyTextParts ?? new Map();
  return [
    ...Array.from(textParts.entries()).filter(([id]) => !lastDelta.has(id)).map(([, event]) => event),
    ...active.filter((event) => !buffered.has(event)).map(restored),
    ...replay.flatMap((event) => {
      const partId = textPartId(event);
      if (partId) return lastDelta.get(partId) === event ? [textParts.get(partId)] : [];
      return [activeEvents.has(event) ? restored(event) : event];
    }),
  ];
}

module.exports = {
  MAX_LEGACY_EVENTS,
  pushLegacyEvent,
  markLegacyCursor,
  unseenLegacyEvents,
};
