import { useEffect, type RefObject } from "react";

/** Keep message-list padding in sync with the floating composer height. */
export function useComposerOverlay(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const host = el.closest(
      ".chat-main-area, .host-chat-main",
    ) as HTMLElement | null;
    if (!host) return;
    const apply = () => {
      const bottom = Number.parseFloat(getComputedStyle(el).bottom) || 0;
      host.style.setProperty(
        "--chat-composer-height",
        `${el.offsetHeight + bottom + (el.querySelector<HTMLElement>(".resource-context")?.offsetHeight ?? 0)}px`,
      );
    };
    apply();
    // The diagnosis row sits above the dock. Resizing its siblings inside the
    // observer callback would deliver another resize in the same frame.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(apply);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      host.style.removeProperty("--chat-composer-height");
    };
  }, [ref]);
}
