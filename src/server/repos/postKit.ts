import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { z } from "zod";
import type { contacts } from "../../shared/schemas/common";
import type { Db } from "../db/client";
import { reports } from "../db/schema";
import { visibleTo, type ModeratedTable, type Viewer } from "./visibility";

/*
 * SQL the shared post kit hands to every post type: the expiry filter feeds use, the purge rule the
 * cron jobs use, and the contact lookup behind the reveal endpoint. A post table has `id`, `author_id`,
 * `status`, `deleted_at`, `deleted_by` and, where it has them, `expires_at` and the three contact columns.
 */

type Contacts = z.infer<typeof contacts>;

/** Feeds and detail queries keep a post only while it has not expired. */
export function notExpired(expiresAt: SQLiteColumn, now: number): SQL {
  return gt(expiresAt, now);
}

/** True while the post has an open report. Uses `reports_target_idx`. */
export function hasOpenReport(targetType: string, id: SQLiteColumn): SQL {
  return sql`exists (select 1 from ${reports} where ${reports.targetType} = ${targetType} and ${reports.targetId} = cast(${id} as text) and ${reports.status} = 'open')`;
}

/** A post its author deleted before `cutoff`: a soft delete whose actor is the author. */
export function authorDeletedBefore(
  t: { authorId: SQLiteColumn; deletedAt: SQLiteColumn; deletedBy: SQLiteColumn },
  cutoff: number,
): SQL {
  return and(isNotNull(t.deletedAt), eq(t.deletedBy, t.authorId), lt(t.deletedAt, cutoff)) as SQL;
}

/**
 * The one purge rule: the type's own window has passed (`windowPassed`, e.g. expired and past the keep
 * period, resolved long enough ago, or `authorDeletedBefore()`) AND no report on the post is open.
 * A post with an open report stays until a mod closes it, so a reported scam cannot wipe its evidence.
 */
export function purgeRule(targetType: string, id: SQLiteColumn, windowPassed: SQL): SQL {
  return and(windowPassed, sql`not ${hasOpenReport(targetType, id)}`) as SQL;
}

/** The ids the purge rule picks, oldest first, at most `limit`. A cron job that owns photos purges these in two steps. */
export async function dueIds(
  db: Db,
  table: SQLiteTable & { id: SQLiteColumn },
  targetType: string,
  windowPassed: SQL,
  limit: number,
): Promise<number[]> {
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(purgeRule(targetType, table.id, windowPassed))
    .orderBy(asc(table.id))
    .limit(limit);
  return rows.map((r) => r.id as number);
}

/** Hard-deletes the rows of `table` with these ids. */
export async function deleteRowsById(
  db: Db,
  table: SQLiteTable & { id: SQLiteColumn },
  ids: number[],
): Promise<void> {
  if (ids.length > 0) await db.delete(table).where(inArray(table.id, ids));
}

/** Hard-deletes the rows of `table` the purge rule picks and returns how many went. */
export async function purgeDue(
  db: Db,
  table: SQLiteTable & { id: SQLiteColumn },
  targetType: string,
  windowPassed: SQL,
): Promise<number> {
  const rows = await db
    .delete(table)
    .where(purgeRule(targetType, table.id, windowPassed))
    .returning({ id: table.id });
  return rows.length;
}

export type ContactTable = SQLiteTable &
  ModeratedTable & {
    id: SQLiteColumn;
    deletedAt: SQLiteColumn;
    phone: SQLiteColumn;
    whatsapp: SQLiteColumn;
    messenger: SQLiteColumn;
  };

/**
 * The contacts of one post, or null when the post is missing, deleted or not visible to `viewer`
 * (the same answer for all three, so a hidden post is not revealed by probing).
 */
export async function contactsOf(
  db: Db,
  table: ContactTable,
  id: number,
  viewer: Viewer,
): Promise<Contacts | null> {
  const row = await db
    .select({ phone: table.phone, whatsapp: table.whatsapp, messenger: table.messenger })
    .from(table)
    .where(and(eq(table.id, id), isNull(table.deletedAt), visibleTo(table, viewer)))
    .get();
  if (!row) return null;
  const pick = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
  return {
    phone: pick(row.phone),
    whatsapp: pick(row.whatsapp),
    messenger: pick(row.messenger),
  };
}
