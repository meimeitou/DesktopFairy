import { useEffectEvent, useLayoutEffect, useRef } from "react";

// Terminal, command and SFTP menus share viewport coordinates, including portals.
export function useTerminalMenu(
  position: { x: number; y: number } | undefined,
  dismiss: () => void,
  restoreFocus?: () => void,
  review = false,
) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useEffectEvent((escape = false) => {
    dismiss();
    if (escape) restoreFocus?.();
  });
  const x = position?.x;
  const y = position?.y;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || x == null || y == null) return;
    const margin = 6;
    const left = Math.max(margin, Math.min(x, innerWidth - el.offsetWidth - margin));
    const top = Math.max(margin, Math.min(y, innerHeight - el.offsetHeight - margin));
    el.style.left = left + "px";
    el.style.top = top + "px";
    if (el.querySelector(".terminal-context-submenu")) {
      el.classList.toggle("opens-left", left + el.offsetWidth + 240 > innerWidth - margin);
      el.classList.toggle("opens-up", top + el.offsetHeight > innerHeight / 2);
    }
    el.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (!(event.target instanceof Node) || !el.contains(event.target)) close();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>("button:enabled")).filter(
          (button) => button.getClientRects().length,
        );
        const next =
          buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : -1);
        buttons[(next + buttons.length) % buttons.length]?.focus();
      }
    };
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    window.addEventListener("pointerdown", outside, options);
    window.addEventListener("scroll", outside, options);
    window.addEventListener("resize", outside, options);
    window.addEventListener("blur", outside, { signal: controller.signal });
    el.addEventListener("keydown", keydown, options);
    el.addEventListener(
      "focusout",
      (event) => {
        if (event.relatedTarget instanceof Node && !el.contains(event.relatedTarget)) close();
      },
      options,
    );
    return () => controller.abort();
  }, [x, y, review]);
  return ref;
}
