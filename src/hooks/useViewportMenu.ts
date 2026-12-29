import { useLayoutEffect, useRef } from "react";

// Context menus can change size after mounting (command previews, file names).
// Position the rendered box before paint, and keep child menus on the roomier side.
export function useViewportMenu(position?: { x: number; y: number } | null, submenuWidth = 0) {
  const ref = useRef<HTMLDivElement>(null);
  const x = position?.x;
  const y = position?.y;
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu || x == null || y == null) return;
    const place = () => {
      const margin = 8;
      const left = Math.max(margin, Math.min(x, window.innerWidth - menu.offsetWidth - margin));
      const top = Math.max(margin, Math.min(y, window.innerHeight - menu.offsetHeight - margin));
      menu.style.left = left + "px";
      menu.style.top = top + "px";
      if (!submenuWidth) return;
      const right = window.innerWidth - left - menu.offsetWidth;
      menu.classList.toggle("opens-left", right < submenuWidth + margin && left > right);
      for (const submenu of menu.querySelectorAll<HTMLElement>("[data-submenu]")) {
        const item = submenu.parentElement!.getBoundingClientRect();
        submenu.classList.toggle("opens-up", item.top > window.innerHeight - item.bottom);
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [x, y, submenuWidth]);
  return ref;
}
