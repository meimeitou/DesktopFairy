import { afterEach, describe, expect, it, vi } from "vitest";
import { trackPointerDrag } from "./usePointerDrag";

function start() {
  const events = new EventTarget();
  vi.stubGlobal("window", events);
  const target = {
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
    hasPointerCapture: vi.fn(() => true),
  };
  const handlers = { move: vi.fn(), end: vi.fn(), cancel: vi.fn() };
  const cancel = trackPointerDrag({ currentTarget: target, pointerId: 1, screenX: 40, screenY: -800 }, handlers);
  const send = (type: string, screenX = 40, pointerId = 1) => {
    events.dispatchEvent(Object.assign(new Event(type), {
      pointerId, buttons: 0, screenX, screenY: -800, key: "Escape",
    }));
  };
  return { send, target, ...handlers, dispose: cancel };
}

afterEach(() => vi.unstubAllGlobals());

describe("title bar pointer tracking", () => {
  it("treats a stationary click as a release without dragging", () => {
    const { send, target, move, end } = start();
    send("pointerup");
    expect(move).not.toHaveBeenCalled();
    expect(end).toHaveBeenCalledOnce();
    expect(target.releasePointerCapture).toHaveBeenCalledWith(1);
  });

  it("keeps tracking after capture loss and uses the final drop position exactly once", () => {
    const { send, target, move, end, cancel } = start();
    target.hasPointerCapture.mockReturnValue(false);
    send("lostpointercapture");
    send("pointermove", 70, 2);
    send("pointerup", 70, 2);
    send("pointermove", 100);
    send("pointerup", 140);
    send("pointermove", 200);
    expect(move.mock.calls.map(([event]) => event.screenX)).toEqual([100, 140]);
    expect(end).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
    expect(target.releasePointerCapture).not.toHaveBeenCalled();
  });

  it("accepts a fast drag with no intermediate move", () => {
    const { send, move, end } = start();
    send("pointerup", 180);
    expect(move).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ screenX: 180 }));
    expect(end).toHaveBeenCalledOnce();
  });

  it.each(["pointercancel", "blur", "keydown", "pointerdown"])("cancels on %s without committing a drop", (type) => {
    const { send, move, end, cancel, dispose } = start();
    send("pointermove", 100);
    send(type);
    send("pointerup", 200);
    dispose();
    expect(cancel).toHaveBeenCalledOnce();
    expect(move).toHaveBeenCalledOnce();
    expect(end).not.toHaveBeenCalled();
  });
});
