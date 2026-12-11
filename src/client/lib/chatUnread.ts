import { useEffect, useState, useSyncExternalStore } from "react";

// ceiling: the last message a person has seen is kept per username in this browser, so reading on a
// phone does not clear the dot on a laptop. Revisit if students notice.
const KEY_PREFIX = "unilink-chat-read:";

const key = (username: string) => `${KEY_PREFIX}${username.toLowerCase()}`;
// Used when storage is unavailable (private mode, blocked), so the dot still clears for the session.
const memory = new Map<string, number>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

/** The newest message id this person has seen in their own room; 0 when none or unreadable. */
export function readLastRead(username: string): number {
  let stored = 0;
  try {
    const parsed = Number(localStorage.getItem(key(username)));
    if (Number.isSafeInteger(parsed) && parsed > 0) stored = parsed;
  } catch {
    // Storage is unavailable: the in-memory value below is all there is.
  }
  return Math.max(stored, memory.get(key(username)) ?? 0);
}

/** Records that messages up to `id` were seen. It only ever moves forward. */
export function markChatRead(username: string, id: number): void {
  if (id <= readLastRead(username)) return;
  memory.set(key(username), id);
  try {
    localStorage.setItem(key(username), String(id));
  } catch {
    // Kept in memory only.
  }
  notify();
}

/** The dot: the room's newest message from someone else is past the last one seen. */
export function hasUnreadChat(latestId: number | null | undefined, lastRead: number): boolean {
  return latestId != null && latestId > lastRead;
}

/**
 * Whether the room on screen is the person's own: no `program` in the URL, or the server gives them
 * their own room anyway (a student's room never follows the URL), or they named their own program.
 * Only then does reading it clear the unread dot.
 */
export function readsOwnRoom(
  me: { role: string; programCode: string | null } | null | undefined,
  program: string | undefined,
): boolean {
  return !program || me?.role === "student" || (me != null && program === me.programCode);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  // Another tab of the same browser moved it forward.
  window.addEventListener("storage", fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", fn);
  };
}

export function useLastRead(username: string | undefined): number {
  return useSyncExternalStore(
    subscribe,
    () => (username ? readLastRead(username) : 0),
    () => 0,
  );
}

/** Whether the page is in front of the person (tab shown and window focused is not required: shown is enough). */
export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}
