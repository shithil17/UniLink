import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ChatLocation, ChatRoomSel } from "./chatRoute";

// ceiling: the last message a person has seen is kept per username and per room in this browser, so
// reading on a phone does not clear the dot on a laptop. The program room keeps its original key;
// a course room adds `:course:<CODE>`. The term is not in the key because message ids only rise, so
// a new term's room (new messages, higher ids) lights its dot correctly; old keys are a few bytes.
// Revisit if students notice, or if keys pile up.
const KEY_PREFIX = "unilink-chat-read:";

/** A room whose reading is tracked: the person's own program room, or one of their course rooms. */
export type ReadRoom = { kind: "program" } | { kind: "course"; code: string };

const key = (username: string, room: ReadRoom) =>
  room.kind === "program"
    ? `${KEY_PREFIX}${username.toLowerCase()}`
    : `${KEY_PREFIX}${username.toLowerCase()}:course:${room.code.toUpperCase()}`;
// Used when storage is unavailable (private mode, blocked), so the dot still clears for the session.
const memory = new Map<string, number>();
const listeners = new Set<() => void>();
// Bumped on every change, here or in another tab, so a reader can tell "something moved".
let version = 0;
const notify = () => {
  version += 1;
  listeners.forEach((fn) => fn());
};

const sameRoom = (a: ReadRoom, b: ReadRoom) =>
  a.kind === b.kind && (a.kind === "program" || a.code === (b as { code: string }).code);

/** The newest message id this person has seen in a room (their own program room by default); 0 when none or unreadable. */
export function readLastRead(username: string, room: ReadRoom = { kind: "program" }): number {
  const k = key(username, room);
  let stored = 0;
  try {
    const parsed = Number(localStorage.getItem(k));
    if (Number.isSafeInteger(parsed) && parsed > 0) stored = parsed;
  } catch {
    // Storage is unavailable: the in-memory value below is all there is.
  }
  return Math.max(stored, memory.get(k) ?? 0);
}

/** Records that messages up to `id` were seen in a room. It only ever moves forward. */
export function markChatRead(
  username: string,
  id: number,
  room: ReadRoom = { kind: "program" },
): void {
  if (id <= readLastRead(username, room)) return;
  const k = key(username, room);
  memory.set(k, id);
  try {
    localStorage.setItem(k, String(id));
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

/**
 * The room on screen, as far as reading goes: only a room that is the person's own counts. A named
 * program is theirs only when it is their program (a student's room never follows the URL); a
 * course room counts by its code, and one a mod opened but is not in simply never has a dot.
 */
export function ownRoomOnScreen(
  me: { role: string; programCode: string | null } | null | undefined,
  location: ChatLocation,
): ReadRoom | null {
  if (location?.kind !== "room") return null;
  return roomToRead(me, location.room);
}

/** The tracked room for a room selection, or null when it is not one of the person's own (a mod's picked program). */
export function roomToRead(
  me: { role: string; programCode: string | null } | null | undefined,
  room: ChatRoomSel,
): ReadRoom | null {
  if (room.kind === "course") return { kind: "course", code: room.code.toUpperCase() };
  return readsOwnRoom(me, room.program) ? { kind: "program" } : null;
}

export type ChatUnreadData = {
  chatLatestId: number | null;
  courseChats: { code: string; latestId: number }[];
};

/** The newest message from someone else in one of the person's rooms, or null when it has none. */
export function latestIdOf(data: ChatUnreadData | undefined, room: ReadRoom): number | null {
  if (!data) return null;
  if (room.kind === "program") return data.chatLatestId;
  return data.courseChats.find((c) => c.code === room.code.toUpperCase())?.latestId ?? null;
}

/**
 * The nav dot: any of the person's rooms, except the one on screen, has a message past the last one
 * seen. Reading a room a mod opened from the picker is not "the one on screen" for their own room, so
 * it never clears their own room's dot.
 */
export function hasAnyUnreadChat(
  data: ChatUnreadData | undefined,
  lastRead: (room: ReadRoom) => number,
  onScreen: ReadRoom | null,
): boolean {
  if (!data) return false;
  const rooms: ReadRoom[] = [
    { kind: "program" },
    ...data.courseChats.map((c): ReadRoom => ({ kind: "course", code: c.code })),
  ];
  return rooms.some(
    (room) =>
      !(onScreen && sameRoom(room, onScreen)) &&
      hasUnreadChat(latestIdOf(data, room), lastRead(room)),
  );
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  // Another tab of the same browser moved it forward.
  const onStorage = () => {
    version += 1;
    fn();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

/** A reader for the last seen id of any room; it changes identity whenever any room's mark moves. */
export function useLastRead(username: string | undefined): (room: ReadRoom) => number {
  const seen = useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );
  // `seen` is the dependency on purpose: a new reader makes the dots recompute.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (room) => (username ? readLastRead(username, room) : 0), [username, seen]);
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
