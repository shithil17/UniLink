import { COURSE_CODE_PATTERN } from "./schemas/courses.ts";
import type { Term, TermSeason } from "./terms.ts";

/*
 * Chat room keys. A program room is `program:<code>`; a course room is one per course per term,
 * `course:<year>-<season>:<code>`. One place decides which course code gets a room, so the server, the
 * Durable Object names and the client can never disagree.
 */

/** A lab's trailing L, directly after the three digits (CSE225L). Other trailing letters (CSE498R) stay. */
const LAB_SUFFIX = /^([A-Z]{2,4}\d{3})L$/;

/**
 * The room a course code belongs to, or null when it has none. Uppercase, spaces removed, a lab's
 * trailing `L` dropped, so CSE225 and CSE225L share one room. Anything that is not a fixed course
 * code (the elective placeholders ELECT1 and OPEN-ELECT) gets no room.
 *
 * ceiling: cross-listed codes with different names get separate rooms. Revisit if students of one
 * class end up split.
 */
export function courseRoomCode(code: string): string | null {
  const clean = code.replace(/\s+/g, "").toUpperCase();
  const lab = LAB_SUFFIX.exec(clean);
  const room = lab ? lab[1] : clean;
  return COURSE_CODE_PATTERN.test(room) ? room : null;
}

export const programRoomKey = (programCode: string) => `program:${programCode}`;

export const courseRoomKey = (term: Term, code: string) =>
  `course:${term.year}-${term.season}:${code}`;

export type ParsedRoomKey =
  | { kind: "program"; code: string }
  | { kind: "course"; code: string; term: Term };

const COURSE_KEY = /^course:(\d{4})-(spring|summer|fall):([A-Z0-9]+)$/;

/** Reads a room key back, or null when it is not one this module made. */
export function parseRoomKey(key: string): ParsedRoomKey | null {
  if (key.startsWith("program:")) {
    const code = key.slice("program:".length);
    return code === "" ? null : { kind: "program", code };
  }
  const m = COURSE_KEY.exec(key);
  if (!m) return null;
  return { kind: "course", code: m[3], term: { year: Number(m[1]), season: m[2] as TermSeason } };
}

/** Whether a course room belongs to this term. */
export const isTermRoom = (room: Extract<ParsedRoomKey, { kind: "course" }>, term: Term) =>
  room.term.year === term.year && room.term.season === term.season;
