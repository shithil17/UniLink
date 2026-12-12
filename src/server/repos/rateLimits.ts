import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { rateLimits } from "../db/schema";

export function rateLimitsRepo(db: Db) {
  return {
    // A single upsert performs both the first hit and every later increment. This matters for file
    // budgets: concurrent uploads cannot each read an old balance and all sneak past the cap.
    /**
     * Adds `amount` hits (one by default; a byte count for an upload cap) to the key's window and returns
     * the new count. One atomic upsert, never read-then-write.
     */
    async hit(key: string, windowStart: number, amount = 1): Promise<number> {
      const row = await db
        .insert(rateLimits)
        .values({ key, windowStart, count: amount })
        .onConflictDoUpdate({
          target: [rateLimits.key, rateLimits.windowStart],
          set: { count: sql`${rateLimits.count} + ${amount}` },
        })
        .returning({ count: rateLimits.count })
        .get();
      return row.count;
    },
    /** Forgets every window of a key, so its count starts from zero. */
    async reset(key: string): Promise<void> {
      await db.delete(rateLimits).where(eq(rateLimits.key, key));
    },
  };
}
