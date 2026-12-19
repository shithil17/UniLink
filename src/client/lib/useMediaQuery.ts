import { useSyncExternalStore } from "react";

/** Tailwind's `lg` breakpoint (64rem), where the chat list sits beside the open room. */
const LG_QUERY = "(min-width: 1024px)";

function subscribe(fn: () => void) {
  const list = window.matchMedia(LG_QUERY);
  list.addEventListener("change", fn);
  return () => list.removeEventListener("change", fn);
}

/** Whether the window is at least as wide as Tailwind's `lg`. */
export function useIsLg(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(LG_QUERY).matches,
    () => false,
  );
}
