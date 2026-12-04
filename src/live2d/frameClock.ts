const FRAME_INTERVAL_MS = 1000 / 30;
const FRAME_TOLERANCE_MS = 0.5;
const DRAW_REQUEST_LEAD_MS = 6;
const MAX_DELTA_MS = 100;

/** Advance animation only on frames submitted to the compositor. */
export function createLive2DFrameClock() {
  let previousFrame: number | undefined;
  let nextFrame: number | undefined;
  const advance = (timestamp: number): number | null => {
    if (nextFrame !== undefined && timestamp + FRAME_TOLERANCE_MS < nextFrame) return null;
    const dt = previousFrame === undefined ? 0 : Math.min(timestamp - previousFrame, MAX_DELTA_MS) / 1000;
    const deadline = nextFrame ?? timestamp;
    // Keep cadence across display refresh rounding, but rebase after a missed frame.
    nextFrame = (timestamp - deadline < FRAME_INTERVAL_MS / 2 ? deadline : timestamp) + FRAME_INTERVAL_MS;
    previousFrame = timestamp;
    return dt;
  };
  return {
    advance,
    delayUntilDrawRequest(now: number) {
      return Math.max(0, (nextFrame ?? now) - now - DRAW_REQUEST_LEAD_MS);
    },
  };
}
