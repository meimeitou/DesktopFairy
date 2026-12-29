import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";

interface DragHandlers {
  move: (event: PointerEvent) => void;
  end?: () => void;
  cancel?: () => void;
}

// Electron can release capture before the mouse button is released.
// Track the original pointer at window level until an explicit end or cancel.
type DragStart = Pick<PointerEvent, "pointerId" | "screenX" | "screenY"> & {
  currentTarget: Pick<HTMLElement, "setPointerCapture" | "hasPointerCapture" | "releasePointerCapture">;
};

export function trackPointerDrag(event: DragStart, handlers: DragHandlers) {
  const { pointerId, currentTarget: target } = event;
  const controller = new AbortController();
  const options = { signal: controller.signal, capture: true };
  let lastX = event.screenX;
  let lastY = event.screenY;

  const stop = () => {
    controller.abort();
    if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
  };
  const cancel = () => {
    if (controller.signal.aborted) return;
    stop();
    handlers.cancel?.();
  };
  const move = (next: PointerEvent) => {
    if (next.pointerId !== pointerId) return;
    lastX = next.screenX;
    lastY = next.screenY;
    handlers.move(next);
  };
  target.setPointerCapture(pointerId);
  window.addEventListener("pointermove", move, options);
  window.addEventListener("pointerup", (next) => {
    if (next.pointerId !== pointerId) return;
    // A quick release can carry the final position without an intervening move.
    if (next.screenX !== lastX || next.screenY !== lastY) move(next);
    stop();
    handlers.end?.();
  }, options);
  const interrupt = (next: PointerEvent) => {
    if (next.pointerId === pointerId) cancel();
  };
  window.addEventListener("pointercancel", interrupt, options);
  window.addEventListener("pointerdown", interrupt, options);
  window.addEventListener("blur", cancel, { signal: controller.signal });
  window.addEventListener("keydown", (next) => {
    if (next.key === "Escape") cancel();
  }, options);
  return cancel;
}

export function usePointerDrag() {
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRef.current?.(), []);

  return (event: ReactPointerEvent<HTMLElement>, handlers: DragHandlers) => {
    cancelRef.current?.();
    cancelRef.current = trackPointerDrag(event, {
      move: handlers.move,
      end: () => {
        cancelRef.current = null;
        handlers.end?.();
      },
      cancel: () => {
        cancelRef.current = null;
        handlers.cancel?.();
      },
    });
  };
}
