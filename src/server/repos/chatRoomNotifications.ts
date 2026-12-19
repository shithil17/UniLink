import { and, eq, inArray, lt } from "drizzle-orm";
import type { Db } from "../db/client";
import { chatRoomNotificationsOff as t } from "../db/schema";

/**
 * A person's "Notifications off" switch for a course room. Only off rows exist, so no row means on.
 * The switch stops mention and reply notifications; the unread dot stays.
 */
export function chatRoomNotificationsRepo(db: Db) {
  return {
    async isOff(userId: number, roomKey: string): Promise<boolean> {
      const row = await db
        .select({ userId: t.userId })
        .from(t)
        .where(and(eq(t.userId, userId), eq(t.roomKey, roomKey)))
        .get();
      return row !== undefined;
    },

    /** Idempotent: turning off twice keeps the first row, turning on with no row does nothing. */
    async setOff(userId: number, roomKey: string, off: boolean, now: number): Promise<void> {
      if (off) {
        await db.insert(t).values({ userId, roomKey, createdAt: now }).onConflictDoNothing();
      } else {
        await db.delete(t).where(and(eq(t.userId, userId), eq(t.roomKey, roomKey)));
      }
    },

    /** Which of these users have this room switched off. One read on the primary key. Callers keep the list short. */
    async offAmong(userIds: number[], roomKey: string): Promise<Set<number>> {
      if (userIds.length === 0) return new Set();
      const rows = await db
        .select({ userId: t.userId })
        .from(t)
        .where(and(eq(t.roomKey, roomKey), inArray(t.userId, userIds)))
        .all();
      return new Set(rows.map((r) => r.userId));
    },

    /** Deletes switches made before `cutoff` (their term is long over) and returns how many went. */
    async purgeBefore(cutoff: number): Promise<number> {
      const rows = await db
        .delete(t)
        .where(lt(t.createdAt, cutoff))
        .returning({ userId: t.userId });
      return rows.length;
    },
  };
}
