import { queryOptions, keepPreviousData } from "@tanstack/react-query";
import { dhakaToday } from "../../shared/calendar";
import { courseRoomCode } from "../../shared/chatRooms";
import type { z } from "zod";
import {
  chatRoomList,
  chatRoomListItem,
  messagePreview,
  type ChatMessage,
} from "../../shared/schemas/chat";
import { apiGet } from "./api";
import { clockTime, dayText } from "./chatView";
import { INBOX_POLL_MS } from "./inbox";

export type ListRoom = z.infer<typeof chatRoomListItem>;

/** The person's own rooms with a preview of each. Polled at the inbox pace and refetched on focus; there is no socket for the list. */
export const myChatRoomsQuery = queryOptions({
  queryKey: ["chat", "rooms", "mine"],
  queryFn: () => apiGet("/api/chat/rooms", chatRoomList),
  refetchInterval: INBOX_POLL_MS,
  refetchOnWindowFocus: true,
  placeholderData: keepPreviousData,
});

/** The program room first, then the rest in the order the server gave (latest message first). */
export function orderRooms(rooms: readonly ListRoom[]): ListRoom[] {
  return [
    ...rooms.filter((r) => r.kind === "program"),
    ...rooms.filter((r) => r.kind !== "program"),
  ];
}

/** "You: text" for the person's own last message, "name: text" for anyone else's; null when the preview has expired or there is none. */
export function previewLine(room: ListRoom, me: string | null, now: number): string | null {
  const latest = room.latest;
  if (!latest || latest.expiresAt <= now) return null;
  const mine = me !== null && latest.username.toLowerCase() === me.toLowerCase();
  return `${mine ? "You" : latest.username}: ${latest.preview}`;
}

/** Today's time, or the day-first date, in Asia/Dhaka. */
export function listTime(at: number, now: number): string {
  return dhakaToday(at) === dhakaToday(now) ? clockTime(at) : dayText(at);
}

/**
 * The list after a message arrived or was sent in an open room: that room's preview becomes the
 * message. Returns the same object when nothing changes (the room is not in the list, or the preview
 * is already as new), so the cache is not rewritten for nothing.
 */
export function patchLatest(
  data: { rooms: ListRoom[] } | undefined,
  room: { kind: ListRoom["kind"]; code: string },
  message: ChatMessage,
): { rooms: ListRoom[] } | undefined {
  if (!data) return data;
  const at = data.rooms.findIndex((r) => r.kind === room.kind && r.code === room.code);
  if (at < 0 || (data.rooms[at].latest?.id ?? 0) >= message.id) return data;
  const next = data.rooms.slice();
  next[at] = {
    ...data.rooms[at],
    latest: {
      id: message.id,
      username: message.username,
      preview: messagePreview(message.body, message.attachments),
      createdAt: message.createdAt,
      expiresAt: message.expiresAt,
    },
  };
  // Course rooms are ordered by latest message: the room that just spoke moves to the top of them.
  if (room.kind === "course") {
    const [moved] = next.splice(at, 1);
    const firstCourse = next.findIndex((r) => r.kind === "course");
    next.splice(firstCourse < 0 ? next.length : firstCourse, 0, moved);
  }
  return { ...data, rooms: next };
}

/** The rooms that match what was typed: by program name or code. Pure, so it is tested alone. */
export function filterRooms<T extends { programCode: string; programName: string }>(
  rooms: T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (q === "") return rooms;
  return rooms.filter(
    (r) => r.programName.toLowerCase().includes(q) || r.programCode.toLowerCase().includes(q),
  );
}

const squash = (text: string) => text.replace(/\s+/g, "").toUpperCase();

/** The course rooms that match what was typed ("cse 3" finds CSE327), spaces and case ignored. */
export function filterCourseRooms<T extends { code: string }>(rooms: T[], query: string): T[] {
  const q = squash(query);
  return q === "" ? rooms : rooms.filter((r) => r.code.includes(q));
}

/**
 * The room to offer when someone types a well-formed course code that no listed room has: "CSE327",
 * "cse 327" and "CSE327L" all give CSE327. Null when the text is not a code or the room is listed.
 */
export function offeredCourse(query: string, listed: readonly { code: string }[]): string | null {
  const code = courseRoomCode(query);
  return code !== null && !listed.some((r) => r.code === code) ? code : null;
}
