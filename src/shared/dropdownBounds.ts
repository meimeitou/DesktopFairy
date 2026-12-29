type Anchor = Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width">;

export interface DropdownOptions {
  width?: number;
  minWidth?: number;
  maxWidth?: number;
  maxHeight?: number;
  align?: "start" | "end";
  prefer?: "above" | "below";
  gap?: number;
}

// Top-layer panels use viewport coordinates, even inside a scrolling dialog.
export function dropdownBounds(anchor: Anchor, viewport: { width: number; height: number }, options: DropdownOptions = {}) {
  const margin = 8;
  const { gap = 4, maxHeight = Infinity } = options;
  const width = Math.min(
    Math.max(options.minWidth ?? 0, options.width ?? anchor.width),
    options.maxWidth ?? Infinity,
    Math.max(0, viewport.width - 2 * margin),
  );
  const x = options.align === "end" ? anchor.right - width : anchor.left;
  const left = Math.max(margin, Math.min(x, viewport.width - width - margin));
  const above = anchor.top - gap - margin;
  const below = viewport.height - anchor.bottom - gap - margin;
  const up = (options.prefer === "above" && above >= maxHeight)
    || (above > below && (options.prefer !== "below" || below < maxHeight));
  return {
    left, width,
    top: up ? undefined : Math.max(margin, anchor.bottom + gap),
    bottom: up ? Math.max(margin, viewport.height - anchor.top + gap) : undefined,
    maxHeight: Math.max(0, Math.min(maxHeight, up ? above : below, viewport.height - 2 * margin)),
  };
}
