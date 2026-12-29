import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { dropdownBounds, type DropdownOptions } from "../shared/dropdownBounds";

// The browser top layer escapes clipping without moving focusable descendants
// outside their dialog, label or existing click-away handlers.
export function useAnchoredPanel<T extends HTMLElement = HTMLDivElement>(
  open: boolean | string | null,
  { anchor, align, prefer, width, minWidth, maxWidth, maxHeight, gap, onDismiss }:
    DropdownOptions & { anchor?: string; onDismiss?: () => void } = {},
) {
  const ref = useRef<T>(null);
  const dismissible = !!onDismiss;
  const dismiss = useEffectEvent(() => onDismiss?.());
  useLayoutEffect(() => {
    const panel = ref.current;
    const trigger = anchor ? panel?.closest<HTMLElement>(anchor) : panel?.parentElement;
    const owner = panel?.parentElement;
    if (!open || !panel || !trigger || !owner) return;
    panel.popover = "manual";
    panel.showPopover?.();
    const place = () => {
      const bounds = dropdownBounds(trigger.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        { align, prefer, width, minWidth, maxWidth, maxHeight, gap });
      Object.assign(panel.style, {
        position: "fixed", margin: "0", right: "auto",
        top: bounds.top == null ? "auto" : bounds.top + "px",
        bottom: bounds.bottom == null ? "auto" : bounds.bottom + "px",
        left: bounds.left + "px", width: bounds.width + "px", maxHeight: bounds.maxHeight + "px",
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(trigger);
    const visibility = new IntersectionObserver(([entry]) => {
      panel.style.visibility = entry.isIntersecting ? "" : "hidden";
    });
    visibility.observe(trigger);
    const scroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(trigger)) place();
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !owner.contains(event.target)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      owner.querySelector("button")?.focus({ preventScroll: true });
    };
    if (dismissible) {
      document.addEventListener("mousedown", outside);
      document.addEventListener("focusin", outside);
      window.addEventListener("keydown", escape, true);
    }
    window.addEventListener("resize", place);
    document.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("keydown", escape, true);
      observer.disconnect();
      visibility.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", scroll, true);
      if (panel.hidePopover && panel.matches(":popover-open")) panel.hidePopover();
    };
  }, [open, dismissible, anchor, align, prefer, width, minWidth, maxWidth, maxHeight, gap]);
  return ref;
}
