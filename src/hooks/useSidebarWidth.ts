import { useCallback, useEffect, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  clampSidebarWidth,
  readSidebarWidth,
  writeSidebarWidth,
} from "../shared/sidebarWidth";

export function useSidebarWidth(
  storageKey: string,
  spec: { min: number; max: number; default: number },
) {
  const [width, setWidth] = useState(() => readSidebarWidth(storageKey, spec));

  const persist = useCallback((next: number) => {
    const clamped = clampSidebarWidth(next, spec.min, spec.max, spec.default);
    setWidth(clamped);
    writeSidebarWidth(storageKey, clamped);
    return clamped;
  }, [spec.default, spec.max, spec.min, storageKey]);

  const resetWidth = useCallback(() => {
    persist(spec.default);
  }, [persist, spec.default]);

  const onResizeStart = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = width;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add("sidebar-resizing");

    const onMove = (moveEvent: PointerEvent) => {
      const windowMax = Math.max(spec.min, window.innerWidth - 360);
      const next = clampSidebarWidth(
        startWidth + (moveEvent.clientX - startX),
        spec.min,
        Math.min(spec.max, windowMax),
        spec.default,
      );
      setWidth(next);
    };
    const onUp = (upEvent: PointerEvent) => {
      handle.releasePointerCapture(upEvent.pointerId);
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("sidebar-resizing");
      setWidth((current) => {
        writeSidebarWidth(storageKey, current);
        return current;
      });
    };

    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  }, [spec.default, spec.max, spec.min, storageKey, width]);

  useEffect(() => () => {
    document.body.classList.remove("sidebar-resizing");
  }, []);

  return { width, onResizeStart, resetWidth };
}
