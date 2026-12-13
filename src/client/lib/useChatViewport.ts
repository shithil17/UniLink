import { useEffect, type RefObject } from "react";

/**
 * Sizes the chat to what the person can actually see. On iOS the layout viewport (`dvh`) does not
 * shrink for the on-screen keyboard, so the screen takes its height from `visualViewport` (with
 * `innerHeight` as the fallback; scaled back up under pinch zoom) in `--chat-h`, which `AppLayout` uses while the chat is open, and puts
 * back any scroll the browser applied to reveal the field. It also keeps `--toast-bottom` just above the
 * composer, so toasts and the update and install notes never cover it. Both are removed on leaving.
 */
export function useChatViewport(composer: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = document.documentElement;
    // The page never scrolls here, so the reserved scrollbar strip would only be an empty bar.
    root.style.scrollbarGutter = "auto";
    const vv = window.visualViewport;
    const update = () => {
      // Pinch zoom shrinks `visualViewport.height`; times its scale it is the layout height again.
      const zoomed = (vv?.scale ?? 1) > 1;
      const height = vv ? vv.height * vv.scale : window.innerHeight;
      root.style.setProperty("--chat-h", `${Math.round(height)}px`);
      if (!zoomed && (window.scrollY !== 0 || window.scrollX !== 0)) window.scrollTo(0, 0);
      const box = composer.current?.getBoundingClientRect();
      if (box) {
        root.style.setProperty(
          "--toast-bottom",
          `${Math.max(0, Math.round(window.innerHeight - box.top)) + 12}px`,
        );
      }
    };
    update();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    const observer = new ResizeObserver(update);
    if (composer.current) observer.observe(composer.current);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      observer.disconnect();
      root.style.removeProperty("--chat-h");
      root.style.removeProperty("--toast-bottom");
      root.style.removeProperty("scrollbar-gutter");
    };
  }, [composer]);
}
