import { and, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { resourceFiles, resourceRequests, resourceShares, resourceSubmissions } from "../db/schema";
import { limits } from "../limits";

// This repository is the database-side ledger for uploaded files. It never serves bytes itself;
// instead, it records who owns an upload, which delivery it belongs to, and when R2 bytes are due
// for deletion. Keeping those rules here means routes and scheduled cleanup use the same lifecycle.
export type ResourceFileRow = typeof resourceFiles.$inferSelect;
export type NewUploadIntent = Pick<
  typeof resourceFiles.$inferInsert,
  | "uploaderId"
  | "purpose"
  | "requestId"
  | "objectKey"
  | "name"
  | "contentType"
  | "sizeBytes"
  | "uploadExpiresAt"
  | "createdAt"
>;

/** A file with what its download check needs to know about the delivery that carries it. */
export type FileForDownload = ResourceFileRow & {
  submission: {
    authorId: number;
    status: string;
    deletedAt: number | null;
    rejectedAt: number | null;
    requestAuthorId: number;
    requestDeletedAt: number | null;
  } | null;
  share: {
    authorId: number;
    status: string;
    deletedAt: number | null;
    withdrawnAt: number | null;
  } | null;
};

/** One file the purge should delete from storage. */
export type DueFile = { id: number; objectKey: string };

const fileColumns = {
  id: resourceFiles.id,
  name: resourceFiles.name,
  sizeBytes: resourceFiles.sizeBytes,
  contentType: resourceFiles.contentType,
  status: resourceFiles.status,
  purgeAfter: resourceFiles.purgeAfter,
  submissionId: resourceFiles.submissionId,
  shareId: resourceFiles.shareId,
};

/** The public facts of an attached file, for the screens. Never the object key. */
export type AttachedFile = {
  id: number;
  name: string;
  sizeBytes: number;
  contentType: string;
  status: ResourceFileRow["status"];
  purgeAfter: number | null;
  submissionId: number | null;
  shareId: number | null;
};

/** A stored file that is not attached yet and is the uploader's, for this purpose (and request). */
const attachable = (
  ids: number[],
  uploaderId: number,
  purpose: ResourceFileRow["purpose"],
  requestId: number | null,
  now: number,
) =>
  and(
    inArray(resourceFiles.id, ids),
    eq(resourceFiles.uploaderId, uploaderId),
    eq(resourceFiles.purpose, purpose),
    requestId === null ? isNull(resourceFiles.requestId) : eq(resourceFiles.requestId, requestId),
    eq(resourceFiles.status, "stored"),
    isNull(resourceFiles.attachedAt),
    isNull(resourceFiles.submissionId),
    isNull(resourceFiles.shareId),
    gt(resourceFiles.uploadExpiresAt, now),
  );

/**
 * Uploaded files. Every read and write that a user drives takes the uploader's id and filters on it;
 * the download check reads a file with its delivery and decides in the route. The object key is read
 * only by the upload, download and purge paths and never returned to a client.
 */
export function resourceFilesRepo(db: Db) {
  return {
    async createIntent(row: NewUploadIntent): Promise<ResourceFileRow> {
      return db.insert(resourceFiles).values(row).returning().get();
    },
    async find(id: number): Promise<ResourceFileRow | null> {
      return (await db.select().from(resourceFiles).where(eq(resourceFiles.id, id)).get()) ?? null;
    },
    /** The uploader's own file, or null when it is someone else's or missing. */
    async findOwn(id: number, uploaderId: number): Promise<ResourceFileRow | null> {
      return (
        (await db
          .select()
          .from(resourceFiles)
          .where(and(eq(resourceFiles.id, id), eq(resourceFiles.uploaderId, uploaderId)))
          .get()) ?? null
      );
    },
    /**
     * Marks an upload stored once its bytes passed the checks. Guarded: only the uploader's pending
     * upload still inside its window. The window restarts, so the delivery can be sent within it.
     * False when a guard failed (a duplicate completion that already won, or a lapsed upload).
     */
    async markStored(id: number, uploaderId: number, now: number): Promise<boolean> {
      const rows = await db
        .update(resourceFiles)
        .set({
          status: "stored",
          storedAt: now,
          uploadExpiresAt: now + limits.resourceFiles.uploadWindowMs,
        })
        .where(
          and(
            eq(resourceFiles.id, id),
            eq(resourceFiles.uploaderId, uploaderId),
            eq(resourceFiles.status, "pending"),
            gt(resourceFiles.uploadExpiresAt, now),
          ),
        )
        .returning({ id: resourceFiles.id });
      return rows.length > 0;
    },
    /** Marks an upload whose bytes failed the checks. It cannot be retried; the purge removes it. */
    async markFailed(id: number, uploaderId: number): Promise<void> {
      await db
        .update(resourceFiles)
        .set({ status: "failed" })
        .where(
          and(
            eq(resourceFiles.id, id),
            eq(resourceFiles.uploaderId, uploaderId),
            eq(resourceFiles.status, "pending"),
          ),
        );
    },
    /** How many of these files the uploader may attach right now (stored, unattached, same purpose). */
    async countAttachable(
      ids: number[],
      uploaderId: number,
      purpose: ResourceFileRow["purpose"],
      requestId: number | null,
      now: number,
    ): Promise<number> {
      if (ids.length === 0) return 0;
      const row = await db
        .select({ n: sql<number>`count(*)` })
        .from(resourceFiles)
        .where(attachable(ids, uploaderId, purpose, requestId, now))
        .get();
      return row?.n ?? 0;
    },
    /**
     * The statement that attaches files to a delivery saved in the same batch. `parentId` is a subquery
     * that finds the delivery inside the batch's transaction. Guarded like `countAttachable`, so a file
     * that changed in between is simply not attached and the caller's count check fails.
     */
    attachStatement(
      target: "submission" | "share",
      parentId: ReturnType<typeof sql<number>>,
      ids: number[],
      uploaderId: number,
      requestId: number | null,
      now: number,
    ) {
      return db
        .update(resourceFiles)
        .set({
          ...(target === "submission" ? { submissionId: parentId } : { shareId: parentId }),
          attachedAt: now,
          purgeAfter: now + limits.resourceFiles.keepMs,
        })
        .where(attachable(ids, uploaderId, target, requestId, now));
    },
    /** Files attached to a delivery, in upload order. */
    async countAttached(target: "submission" | "share", parentId: number): Promise<number> {
      const row = await db
        .select({ n: sql<number>`count(*)` })
        .from(resourceFiles)
        .where(
          target === "submission"
            ? eq(resourceFiles.submissionId, parentId)
            : eq(resourceFiles.shareId, parentId),
        )
        .get();
      return row?.n ?? 0;
    },
    /** Puts attached files back to unattached (a delivery that failed its checks), so they can be sent again. */
    async detach(target: "submission" | "share", parentId: number): Promise<void> {
      await db
        .update(resourceFiles)
        .set({ submissionId: null, shareId: null, attachedAt: null, purgeAfter: null })
        .where(
          target === "submission"
            ? eq(resourceFiles.submissionId, parentId)
            : eq(resourceFiles.shareId, parentId),
        );
    },
    /** The files of these submissions, in upload order. */
    async listForSubmissions(ids: number[]): Promise<AttachedFile[]> {
      if (ids.length === 0) return [];
      return db
        .select(fileColumns)
        .from(resourceFiles)
        .where(inArray(resourceFiles.submissionId, ids))
        .orderBy(resourceFiles.id)
        .all();
    },
    /** The files of these shares, in upload order. */
    async listForShares(ids: number[]): Promise<AttachedFile[]> {
      if (ids.length === 0) return [];
      return db
        .select(fileColumns)
        .from(resourceFiles)
        .where(inArray(resourceFiles.shareId, ids))
        .orderBy(resourceFiles.id)
        .all();
    },
    /**
     * Brings the purge of a delivery's stored files forward to `at` (never later than it already is):
     * every recipient has them, or the delivery was turned down or withdrawn.
     */
    async purgeBy(target: "submission" | "share", parentId: number, at: number): Promise<void> {
      await db
        .update(resourceFiles)
        .set({ purgeAfter: sql`min(coalesce(${resourceFiles.purgeAfter}, ${at}), ${at})` })
        .where(
          and(
            target === "submission"
              ? eq(resourceFiles.submissionId, parentId)
              : eq(resourceFiles.shareId, parentId),
            eq(resourceFiles.status, "stored"),
          ),
        );
    },
    /** A file with its delivery, for the download check. Null when the file does not exist. */
    async findForDownload(id: number): Promise<FileForDownload | null> {
      const row = await db
        .select({
          file: resourceFiles,
          subAuthorId: resourceSubmissions.authorId,
          subStatus: resourceSubmissions.status,
          subDeletedAt: resourceSubmissions.deletedAt,
          subRejectedAt: resourceSubmissions.rejectedAt,
          reqAuthorId: resourceRequests.authorId,
          reqDeletedAt: resourceRequests.deletedAt,
          shareAuthorId: resourceShares.authorId,
          shareStatus: resourceShares.status,
          shareDeletedAt: resourceShares.deletedAt,
          shareWithdrawnAt: resourceShares.withdrawnAt,
        })
        .from(resourceFiles)
        .leftJoin(resourceSubmissions, eq(resourceSubmissions.id, resourceFiles.submissionId))
        .leftJoin(resourceRequests, eq(resourceRequests.id, resourceSubmissions.requestId))
        .leftJoin(resourceShares, eq(resourceShares.id, resourceFiles.shareId))
        .where(eq(resourceFiles.id, id))
        .get();
      if (!row) return null;
      return {
        ...row.file,
        submission:
          row.subAuthorId !== null && row.reqAuthorId !== null
            ? {
                authorId: row.subAuthorId,
                status: row.subStatus ?? "rejected",
                deletedAt: row.subDeletedAt,
                rejectedAt: row.subRejectedAt,
                requestAuthorId: row.reqAuthorId,
                requestDeletedAt: row.reqDeletedAt,
              }
            : null,
        share:
          row.shareAuthorId !== null
            ? {
                authorId: row.shareAuthorId,
                status: row.shareStatus ?? "rejected",
                deletedAt: row.shareDeletedAt,
                withdrawnAt: row.shareWithdrawnAt,
              }
            : null,
      };
    },
    /**
     * Files whose bytes are due for deletion at `now`, oldest first, at most `limit`:
     * - uploads never finished, or finished and never attached, past their window;
     * - stored files past their purge time (keep period, or the grace after every recipient had them);
     * - stored files whose delivery is gone (deleted with its request, share or user), turned down by
     *   the screen or a mod, withdrawn by its sender, or removed by a mod longer ago than the grace that
     *   leaves room for a reversal.
     * Each branch is served by `resource_files_upload_expiry_idx`, `resource_files_purge_idx` or the
     * parent indexes.
     */
    async listDue(now: number, limit: number): Promise<DueFile[]> {
      const removedBefore = now - limits.resourceFiles.removedGraceMs;
      return db
        .select({ id: resourceFiles.id, objectKey: resourceFiles.objectKey })
        .from(resourceFiles)
        .where(
          or(
            and(
              inArray(resourceFiles.status, ["pending", "failed"]),
              lte(resourceFiles.uploadExpiresAt, now),
            ),
            and(
              eq(resourceFiles.status, "stored"),
              or(
                and(isNull(resourceFiles.attachedAt), lte(resourceFiles.uploadExpiresAt, now)),
                // REVIEW: this can purge a file on its original one-week deadline even if a
                // moderator removed the parent less than `removedGraceMs` ago. If the reversal
                // grace is strict, deletion time must account for both clocks, not just either.
                lte(resourceFiles.purgeAfter, now),
                and(
                  isNotNull(resourceFiles.attachedAt),
                  isNull(resourceFiles.submissionId),
                  isNull(resourceFiles.shareId),
                ),
                sql`exists (
                  select 1 from ${resourceSubmissions}
                  inner join ${resourceRequests} on ${resourceRequests.id} = ${resourceSubmissions.requestId}
                  where ${resourceSubmissions.id} = ${resourceFiles.submissionId}
                    and (${resourceSubmissions.status} = 'rejected'
                      or ${resourceSubmissions.rejectedAt} is not null
                      or ${resourceSubmissions.deletedAt} <= ${removedBefore}
                      or ${resourceRequests.deletedAt} <= ${removedBefore})
                )`,
                sql`exists (
                  select 1 from ${resourceShares}
                  where ${resourceShares.id} = ${resourceFiles.shareId}
                    and (${resourceShares.status} = 'rejected'
                      or ${resourceShares.withdrawnAt} is not null
                      or ${resourceShares.deletedAt} <= ${removedBefore})
                )`,
              ),
            ),
          ),
        )
        .orderBy(resourceFiles.id)
        .limit(limit)
        .all();
    },
    /**
     * Records that these files' bytes are deleted. Rows still attached to a delivery stay (as `purged`)
     * so its history names its files; rows with no delivery are deleted outright. Returns the count.
     */
    async markPurged(ids: number[], now: number): Promise<number> {
      let n = 0;
      for (let i = 0; i < ids.length; i += limits.d1MaxBoundParams) {
        const chunk = ids.slice(i, i + limits.d1MaxBoundParams);
        const [kept, gone] = await db.batch([
          db
            .update(resourceFiles)
            .set({ status: "purged", purgedAt: now })
            .where(
              and(
                inArray(resourceFiles.id, chunk),
                or(isNotNull(resourceFiles.submissionId), isNotNull(resourceFiles.shareId)),
              ),
            )
            .returning({ id: resourceFiles.id }),
          db
            .delete(resourceFiles)
            .where(
              and(
                inArray(resourceFiles.id, chunk),
                isNull(resourceFiles.submissionId),
                isNull(resourceFiles.shareId),
              ),
            )
            .returning({ id: resourceFiles.id }),
        ]);
        n += kept.length + gone.length;
      }
      return n;
    },
    /** Purged rows whose delivery has since been deleted: nothing left to name them for. */
    async deletePurgedOrphans(): Promise<number> {
      const rows = await db
        .delete(resourceFiles)
        .where(
          and(
            eq(resourceFiles.status, "purged"),
            isNull(resourceFiles.submissionId),
            isNull(resourceFiles.shareId),
          ),
        )
        .returning({ id: resourceFiles.id });
      return rows.length;
    },
  };
}
