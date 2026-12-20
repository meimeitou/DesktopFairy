'use strict';

const DEFAULT_CHAT_BOUNDS = { width: 1180, height: 760 };
const MIN_CHAT_WIDTH = 640;
const MIN_CHAT_HEIGHT = 520;

function clampChatBounds(raw, workArea) {
  const width = Math.max(
    MIN_CHAT_WIDTH,
    Math.round(Number(raw?.width) || DEFAULT_CHAT_BOUNDS.width),
  );
  const height = Math.max(
    MIN_CHAT_HEIGHT,
    Math.round(Number(raw?.height) || DEFAULT_CHAT_BOUNDS.height),
  );
  const maxWidth = workArea?.width ? Math.max(MIN_CHAT_WIDTH, workArea.width) : width;
  const maxHeight = workArea?.height ? Math.max(MIN_CHAT_HEIGHT, workArea.height) : height;
  const next = {
    width: Math.min(width, maxWidth),
    height: Math.min(height, maxHeight),
  };
  if (Number.isFinite(raw?.x) && Number.isFinite(raw?.y) && workArea) {
    next.x = Math.round(Math.max(workArea.x, Math.min(raw.x, workArea.x + workArea.width - next.width)));
    next.y = Math.round(Math.max(workArea.y, Math.min(raw.y, workArea.y + workArea.height - next.height)));
  } else if (Number.isFinite(raw?.x) && Number.isFinite(raw?.y)) {
    next.x = Math.round(raw.x);
    next.y = Math.round(raw.y);
  }
  return next;
}

function readChatBounds(fs, filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return clampChatBounds(parsed);
  } catch {
    return null;
  }
}

function writeChatBounds(fs, filePath, bounds) {
  const next = clampChatBounds(bounds);
  fs.writeFileSync(filePath, JSON.stringify(next));
  return next;
}

module.exports = {
  DEFAULT_CHAT_BOUNDS,
  MIN_CHAT_WIDTH,
  MIN_CHAT_HEIGHT,
  clampChatBounds,
  readChatBounds,
  writeChatBounds,
};
