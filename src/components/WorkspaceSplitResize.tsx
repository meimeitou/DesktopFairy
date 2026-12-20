import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import "./WorkspaceSplitResize.css";

export default function WorkspaceSplitResize({
  containerRef,
  leftFraction,
  onResizeStart,
  onReset,
}: {
  containerRef: RefObject<HTMLElement | null>;
  leftFraction: number;
  onResizeStart: (
    event: ReactPointerEvent<HTMLElement>,
    containerRef: RefObject<HTMLElement | null>,
  ) => void;
  onReset: () => void;
}) {
  return (
    <div
      className="workspace-split-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整左右宽度"
      aria-valuemin={15}
      aria-valuemax={85}
      aria-valuenow={Math.round(leftFraction * 100)}
      onPointerDown={(event) => onResizeStart(event, containerRef)}
      onDoubleClick={onReset}
    />
  );
}
