import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { attempts, users } from "../db/schema";

/**
 * সব ডেটা `ownerId` (`user.id`) দিয়ে ফিল্টার করা হয়েছে, যাতে এক ইউজারের ডেটা অন্য ইউজার না পায়।
 * আপনার `schema.ts`-এ আলাদা `retakeComparisons` বা `cgpaLab` টেবিল থাকলে সেটি এখানে বসিয়ে নেবেন।
 */
export function cgpaRepo(db: Db, ownerId: number) {
  return {
    async getUserPriorCgpa(): Promise<number | null> {
      const row = await db
        .select({ targetCgpa: users.targetCgpa })
        .from(users)
        .where(eq(users.id, ownerId))
        .get();
      return row?.targetCgpa === null || row?.targetCgpa === undefined
        ? null
        : row.targetCgpa / 100;
    },

    async updateUserPriorCgpa(priorCgpa: number): Promise<number> {
      const hundredths = Math.round(priorCgpa * 100);
      await db.update(users).set({ targetCgpa: hundredths }).where(eq(users.id, ownerId)).run();
      return hundredths / 100;
    },

    async listOwnAttempts(courseCode?: string) {
      return db
        .select()
        .from(attempts)
        .where(
          courseCode === undefined
            ? eq(attempts.userId, ownerId)
            : and(eq(attempts.userId, ownerId), eq(attempts.courseCode, courseCode)),
        )
        .orderBy(desc(attempts.id))
        .all();
    },

    async findOwnAttempt(attemptId: number) {
      return (
        (await db
          .select()
          .from(attempts)
          .where(and(eq(attempts.id, attemptId), eq(attempts.userId, ownerId)))
          .get()) ?? null
      );
    },
  };
}
