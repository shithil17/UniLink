import { and, asc, count, countDistinct, desc, eq, gt, inArray, lt } from "drizzle-orm";
import type { Db } from "../db/client";
import { reports, users } from "../db/schema";

export type ReportRow = typeof reports.$inferSelect;
export type ReportStatus = ReportRow["status"];

export type NewReport = Pick<
  typeof reports.$inferInsert,
  "targetType" | "targetId" | "reporterId" | "reason" | "createdAt"
>;

/** A report with the reporter's public handle (null if the reporter account is gone). */
export type ReportWithReporter = ReportRow & { reporter: string | null };

export type CreateReportResult = { ok: true; id: number } | { ok: false; duplicate: true };

/** The partial unique index on open reports names these columns in its failure message. */
function isDuplicateOpenReport(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if (/UNIQUE constraint failed: reports\./i.test(e.message)) return true;
  }
  return false;
}

export function reportsRepo(db: Db) {
  return {
    /** Files a report. A second open report from the same reporter on the same target is a duplicate. */
    async create(report: NewReport): Promise<CreateReportResult> {
      try {
        const row = await db.insert(reports).values(report).returning({ id: reports.id }).get();
        return { ok: true, id: row.id };
      } catch (err) {
        if (isDuplicateOpenReport(err)) return { ok: false, duplicate: true };
        throw err;
      }
    },
    async findById(id: number): Promise<ReportRow | null> {
      return (await db.select().from(reports).where(eq(reports.id, id)).get()) ?? null;
    },
    /**
     * One page of reports with a status. The open queue runs oldest first (work through it in order);
     * the closed lists run newest first. `cursor` is the last id of the previous page.
     */
    async listPage(
      status: ReportStatus,
      limit: number,
      cursor: number | null,
    ): Promise<ReportWithReporter[]> {
      const oldestFirst = status === "open";
      const rows = await db
        .select({ report: reports, reporter: users.username })
        .from(reports)
        .leftJoin(users, eq(users.id, reports.reporterId))
        .where(
          and(
            eq(reports.status, status),
            cursor === null
              ? undefined
              : oldestFirst
                ? gt(reports.id, cursor)
                : lt(reports.id, cursor),
          ),
        )
        .orderBy(oldestFirst ? asc(reports.id) : desc(reports.id))
        .limit(limit)
        .all();
      return rows.map((r) => ({ ...r.report, reporter: r.reporter }));
    },
    /**
     * How many different users have an open report on one target. A reporter counts once, however
     * many reports they filed. Reads only the target's rows through `reports_target_idx`.
     */
    async countOpenReporters(targetType: string, targetId: string): Promise<number> {
      const row = await db
        .select({ n: countDistinct(reports.reporterId) })
        .from(reports)
        .where(
          and(
            eq(reports.targetType, targetType),
            eq(reports.targetId, targetId),
            eq(reports.status, "open"),
          ),
        )
        .get();
      return row?.n ?? 0;
    },
    /**
     * The open reports on a page of posts of one type, for the review queue: each post's report
     * count and first reasons. One query through `reports_target_idx`, at most `perPost` rows each.
     */
    async openSummaryFor(
      targetType: string,
      targetIds: string[],
      perPost: number,
    ): Promise<Map<string, { count: number; reasons: string[] }>> {
      const summary = new Map<string, { count: number; reasons: string[] }>();
      if (targetIds.length === 0) return summary;
      const rows = await db
        .select({ targetId: reports.targetId, reason: reports.reason })
        .from(reports)
        .where(
          and(
            eq(reports.targetType, targetType),
            inArray(reports.targetId, targetIds),
            eq(reports.status, "open"),
          ),
        )
        .orderBy(asc(reports.id))
        .limit(targetIds.length * perPost)
        .all();
      for (const r of rows) {
        const entry = summary.get(r.targetId) ?? { count: 0, reasons: [] };
        entry.count += 1;
        entry.reasons.push(r.reason);
        summary.set(r.targetId, entry);
      }
      return summary;
    },
    /** How many reports are open. Counts the (status, id) index. */
    async countOpen(): Promise<number> {
      const row = await db
        .select({ n: count() })
        .from(reports)
        .where(eq(reports.status, "open"))
        .get();
      return row?.n ?? 0;
    },
    /**
     * Closes every open report on one target as handled, in one UPDATE, and returns what it closed.
     * Uses `reports_target_idx`.
     */
    async resolveOpenForTarget(
      targetType: string,
      targetId: string,
      by: number,
      note: string,
      now: number,
    ): Promise<ReportRow[]> {
      return db
        .update(reports)
        .set({ status: "resolved", resolvedBy: by, resolvedAt: now, resolveNote: note })
        .where(
          and(
            eq(reports.targetType, targetType),
            eq(reports.targetId, targetId),
            eq(reports.status, "open"),
          ),
        )
        .returning()
        .all();
    },
    /** Closes an open report. Null when it is already closed (or does not exist): one UPDATE, no read first. */
    async resolve(
      id: number,
      outcome: Exclude<ReportStatus, "open">,
      by: number,
      note: string | null,
      now: number,
    ): Promise<ReportRow | null> {
      const row = await db
        .update(reports)
        .set({ status: outcome, resolvedBy: by, resolvedAt: now, resolveNote: note })
        .where(and(eq(reports.id, id), eq(reports.status, "open")))
        .returning()
        .get();
      return row ?? null;
    },
  };
}
