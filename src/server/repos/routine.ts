import { and, asc, count, eq, inArray } from "drizzle-orm";
import { courseRoomCode } from "../../shared/chatRooms";
import type { Term } from "../../shared/terms";
import type { Db } from "../db/client";
import { routineEntries } from "../db/schema";

export type RoutineRow = typeof routineEntries.$inferSelect;
export type NewRoutineRow = Omit<typeof routineEntries.$inferInsert, "id" | "userId">;
export type RoutinePatch = Partial<
  Pick<
    NewRoutineRow,
    "courseCode" | "section" | "days" | "startMinutes" | "endMinutes" | "room" | "facultyInitials"
  >
>;

/**
 * Routine entries of one user. Every function is bound to `ownerId`, and there is deliberately no
 * function that reads another user's entries: the routine is private, mods and admins included.
 * Another user's entry id finds nothing.
 */
export function routineRepo(db: Db, ownerId: number) {
  const mine = (id: number) => and(eq(routineEntries.id, id), eq(routineEntries.userId, ownerId));
  const inTerm = (term: Term) =>
    and(
      eq(routineEntries.userId, ownerId),
      eq(routineEntries.termYear, term.year),
      eq(routineEntries.termSeason, term.season),
    );
  return {
    async create(row: NewRoutineRow): Promise<RoutineRow> {
      return db
        .insert(routineEntries)
        .values({ ...row, userId: ownerId })
        .returning()
        .get();
    },
    /** One term, in the order they were added. */
    async listTerm(term: Term): Promise<RoutineRow[]> {
      return db
        .select()
        .from(routineEntries)
        .where(inTerm(term))
        .orderBy(asc(routineEntries.id))
        .all();
    },
    /**
     * The distinct chat room codes this owner has in a term: the one place membership of a course
     * room is decided. CSE225 and CSE225L give one code; a placeholder elective gives none. Reads
     * only the owner's rows through the user and term index.
     */
    async roomCodes(term: Term): Promise<Set<string>> {
      const rows = await db
        .selectDistinct({ courseCode: routineEntries.courseCode })
        .from(routineEntries)
        .where(inTerm(term))
        .all();
      const codes = new Set<string>();
      for (const r of rows) {
        const code = courseRoomCode(r.courseCode);
        if (code !== null) codes.add(code);
      }
      return codes;
    },
    async countTerm(term: Term): Promise<number> {
      const row = await db.select({ n: count() }).from(routineEntries).where(inTerm(term)).get();
      return row?.n ?? 0;
    },
    async findOwn(id: number): Promise<RoutineRow | null> {
      return (await db.select().from(routineEntries).where(mine(id)).get()) ?? null;
    },
    async update(id: number, patch: RoutinePatch): Promise<RoutineRow | null> {
      return (await db.update(routineEntries).set(patch).where(mine(id)).returning().get()) ?? null;
    },
    /** False when the entry does not exist or is not the owner's. */
    async deleteOwn(id: number): Promise<boolean> {
      const row = await db
        .delete(routineEntries)
        .where(mine(id))
        .returning({ id: routineEntries.id })
        .get();
      return row !== undefined;
    },
    /** Deletes every entry of the term and returns how many there were. */
    async clearTerm(term: Term): Promise<number> {
      const rows = await db
        .delete(routineEntries)
        .where(inTerm(term))
        .returning({ id: routineEntries.id })
        .all();
      return rows.length;
    },
  };
}

/**
 * Which of these users have this course room in their routine for the term: the answer to "may a
 * mention or reply notification reach them", from the same entries that decide who is in the room
 * (CSE225 and CSE225L are one room). It names only the users it is given and returns nothing about
 * a section, faculty or time. Callers keep the list short (`limits.chat.mentions`). One read on the
 * user and term index.
 */
export async function routineMembersAmong(
  db: Db,
  term: Term,
  roomCode: string,
  userIds: number[],
): Promise<Set<number>> {
  if (userIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ userId: routineEntries.userId, courseCode: routineEntries.courseCode })
    .from(routineEntries)
    .where(
      and(
        inArray(routineEntries.userId, userIds),
        eq(routineEntries.termYear, term.year),
        eq(routineEntries.termSeason, term.season),
        // The theory code or its lab, which is what `courseRoomCode` folds into one room.
        inArray(routineEntries.courseCode, [roomCode, `${roomCode}L`]),
      ),
    )
    .all();
  return new Set(
    rows.filter((r) => courseRoomCode(r.courseCode) === roomCode).map((r) => r.userId),
  );
}
