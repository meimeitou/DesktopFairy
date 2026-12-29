import { useEffectEvent, useLayoutEffect } from "react";
import { useViewportMenu } from "../../hooks/useViewportMenu";

// Terminal, command and SFTP menus share viewport coordinates, including portals.
export function useTerminalMenu(
  position: { x: number; y: number } | undefined,
  dismiss: () => void,
  restoreFocus?: () => void,
  review = false,
) {
  const ref = useViewportMenu(position, 240);
  const close = useEffectEvent((escape = false) => {
    dismiss();
    if (escape) restoreFocus?.();
  });
  const x = position?.x;
  const y = position?.y;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || x == null || y == null) return;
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
  }, [x, y, review, ref]);
  return ref;
}
