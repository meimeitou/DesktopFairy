const { resolveStartupModelPosition, resolveChatWindowPosition } = require('./chatWindowPosition.cjs');

it('opens the workspace next to the model on the active display', () => {
  const workArea = { x: -1512, y: 32, width: 1512, height: 920 };
  const model = { width: 80, height: 160 };
  const { x, y } = resolveStartupModelPosition(workArea, model, 1180);
  const chat = resolveChatWindowPosition(
    { getDisplayNearestPoint: () => ({ workArea }) },
    { isDestroyed: () => false, getSize: () => [80, 160], getPosition: () => [x, y] },
    { isDestroyed: () => false, getSize: () => [1180, 760] },
    { x: -600, y: 200 },
  );
  expect(chat.x + 1180).toBeLessThan(x);
  expect(chat.x - workArea.x).toBe(workArea.x + workArea.width - x - model.width);
  expect(chat.y + 760 / 2).toBe(y + model.height / 2);
});

it('keeps the model at the screen edge when both windows cannot fit side by side', () => {
  const workArea = { x: 0, y: 0, width: 1200, height: 800 };
  expect(resolveStartupModelPosition(workArea, { width: 160, height: 320 }, 1180))
    .toEqual({ x: 1040, y: 240 });
});
