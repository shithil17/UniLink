import { courseRoomCode } from "../../shared/chatRooms";

/** A room the chat screen can open: a program room (a mod or admin may name one) or a course room. */
export type ChatRoomSel = { kind: "program"; program?: string } | { kind: "course"; code: string };

/** Where the person is inside chat: on the list, in a room, or not in chat at all. */
export type ChatLocation = { kind: "list" } | { kind: "room"; room: ChatRoomSel } | null;

/** Reads the address. `search` is the router's search object; only `program` matters here. */
export function parseChatLocation(
  pathname: string,
  search: { program?: unknown } | undefined,
): ChatLocation {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "chat") return null;
  if (parts.length === 1) return { kind: "list" };
  if (parts.length === 2 && parts[1] === "program") {
    const program = search?.program;
    const named = typeof program === "string" || typeof program === "number";
    return {
      kind: "room",
      room: { kind: "program", program: named ? String(program) : undefined },
    };
  }
  if (parts.length === 3 && parts[1] === "course") {
    let code = parts[2];
    try {
      code = decodeURIComponent(code);
    } catch {
      // Left as typed; the server answers that it is not a room.
    }
    return { kind: "room", room: { kind: "course", code } };
  }
  return null;
}

/** A stable id for a room: React keys, and finding its row in the list again. */
export function roomId(room: ChatRoomSel): string {
  return room.kind === "course" ? `course:${room.code}` : `program:${room.program ?? "own"}`;
}

/** The address of a room. A program room keeps a mod's `?program=`. */
export function roomTarget(room: ChatRoomSel) {
  return room.kind === "course"
    ? ({ to: "/chat/course/$code", params: { code: room.code } } as const)
    : ({ to: "/chat/program", search: room.program ? { program: room.program } : {} } as const);
}

/** The code a course address should carry, or null when it names no room. `/chat/course/cse225L` becomes `CSE225`. */
export function canonicalCourseCode(code: string): string | null {
  return courseRoomCode(code);
}

/*
 * The list opens a room by pushing it on phones (so Back returns to the list) and by replacing the
 * room already open from `lg` (so switching rooms does not pile up history). These marks tell the
 * room whether the list is the history entry just below it, so its Back button goes there and not out
 * of the app, and tell the list which row to give focus back to.
 */
let cameFromList = false;
let lastRoom: string | null = null;

/** Called by the list when it opens a room (and by a staff room switch that stays above the list). */
export function markOpenedFromList(room: ChatRoomSel) {
  cameFromList = true;
  lastRoom = roomId(room);
}

/** Whether the list is the entry just below the open room in history. */
export const openedFromList = () => cameFromList;

/** The list is on screen again, or chat was left: the mark no longer holds. */
export function clearOpenedFromList() {
  cameFromList = false;
}

/** The room whose row should get focus when the list comes back; read once. */
export function takeLastRoom(): string | null {
  const room = lastRoom;
  lastRoom = null;
  return room;
}
