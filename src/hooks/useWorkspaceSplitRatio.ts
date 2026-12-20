import { useCallback, useEffect, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import {
  clampSplitLeftFraction,
  clearSplitLeftFraction,
  readSplitLeftFraction,
  writeSplitLeftFraction,
} from "../shared/workspaceSplitRatio";

export function useWorkspaceSplitRatio(
  enabled: boolean,
  layoutKey: string,
  defaultLeftFraction: number,
) {
  const [ratio, setRatio] = useState(() => ({
    key: layoutKey,
    fraction: readSplitLeftFraction(layoutKey, defaultLeftFraction),
  }));
  const leftFraction = ratio.key === layoutKey
    ? ratio.fraction
    : readSplitLeftFraction(layoutKey, defaultLeftFraction);

  const resetRatio = useCallback(() => {
    clearSplitLeftFraction(layoutKey);
    setRatio({ key: layoutKey, fraction: defaultLeftFraction });
  }, [defaultLeftFraction, layoutKey]);

  const onResizeStart = useCallback((
    event: ReactPointerEvent<HTMLElement>,
    containerRef: RefObject<HTMLElement | null>,
  ) => {
    if (!enabled || event.button !== 0) return;
    const container = containerRef.current;
    if (!container) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add("workspace-split-resizing");

    const apply = (clientX: number) => {
      const rect = container.getBoundingClientRect();
      const next = clampSplitLeftFraction((clientX - rect.left) / rect.width, rect.width);
      setRatio({ key: layoutKey, fraction: next });
      return next;
    };

    const onMove = (moveEvent: PointerEvent) => {
      apply(moveEvent.clientX);
    };
    const onUp = (upEvent: PointerEvent) => {
      const next = apply(upEvent.clientX);
      writeSplitLeftFraction(layoutKey, next);
      handle.releasePointerCapture(upEvent.pointerId);
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("workspace-split-resizing");
    };

    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  }, [enabled, layoutKey]);

  useEffect(() => () => {
    document.body.classList.remove("workspace-split-resizing");
  }, []);

  return { leftFraction, onResizeStart, resetRatio };
}
