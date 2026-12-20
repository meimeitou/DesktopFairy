const {
  DEFAULT_CHAT_BOUNDS,
  clampChatBounds,
} = require('./chatWindowBounds.cjs');

it('defaults to a working chat size', () => {
  expect(clampChatBounds({})).toEqual(DEFAULT_CHAT_BOUNDS);
});

it('keeps a remembered size inside the work area', () => {
  const next = clampChatBounds(
    { width: 1400, height: 900, x: 40, y: 30 },
    { x: 0, y: 0, width: 1280, height: 800 },
  );
  expect(next.width).toBe(1280);
  expect(next.height).toBe(800);
  expect(next.x).toBe(0);
  expect(next.y).toBe(0);
});

it('does not shrink below the chat minimum', () => {
  const next = clampChatBounds({ width: 200, height: 100 });
  expect(next.width).toBe(640);
  expect(next.height).toBe(520);
});
