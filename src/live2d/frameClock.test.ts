import { createLive2DFrameClock } from './frameClock';

it.each([60, 120, 144])('renders about 30 frames per second on a %d Hz display', (hz) => {
  const clock = createLive2DFrameClock();
  const deltas = Array.from({ length: hz + 1 }, (_, frame) => clock.advance(frame * 1000 / hz))
    .filter((dt): dt is number => dt !== null);

  expect(deltas).toHaveLength(31);
  expect(deltas.reduce((sum, dt) => sum + dt, 0)).toBeCloseTo(1);
});

it('bounds elapsed time after a stall and starts from zero on resume', () => {
  const clock = createLive2DFrameClock();
  expect(clock.advance(0)).toBe(0);
  expect(clock.delayUntilDrawRequest(0)).toBeGreaterThan(25);
  expect(clock.advance(1000)).toBe(0.1);
  expect(clock.advance(1008)).toBeNull();
  expect(createLive2DFrameClock().advance(4000)).toBe(0);
});
