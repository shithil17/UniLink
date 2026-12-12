import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  sql,
} from "drizzle-orm";
import type { Db } from "../db/client";
import { resourceFiles, resourceShareRecipients, resourceShares, users } from "../db/schema";
import { limits } from "../limits";
import { resourceFilesRepo } from "./resourceFiles";

// A direct share has one parent row and one private recipient row per student. This repository
// resolves recipients, writes the parent/recipients/files together, and builds separate safe views
// for sender and recipient. The route layer makes policy decisions; this layer keeps the SQL together.
export type ResourceShareRow = typeof resourceShares.$inferSelect;
export type NewResourceShare = Omit<
  typeof resourceShares.$inferInsert,
  "id" | "withdrawnAt" | "deletedAt" | "deletedBy"
>;

/** A share with the counts its sender sees. */
export type SentShare = ResourceShareRow & { recipientCount: number; receivedCount: number };

/** A share as one recipient has it: the sender's handle and their own row. */
export type ReceivedShare = ResourceShareRow & {
  sender: string | null;
  openedAt: number | null;
  receivedAt: number | null;
};

export type SaveShareResult =
  | { ok: true; id: number }
  | { ok: false; reason: "recipients_changed" | "files_unavailable" | "duplicate" };

/** Thrown from inside a save so `submitPost()` writes nothing more; the route answers it. */
export class ShareNotSaved extends Error {
  readonly reason: Extract<SaveShareResult, { ok: false }>["reason"];
  constructor(reason: Extract<SaveShareResult, { ok: false }>["reason"]) {
    super(`share not saved: ${reason}`);
    this.reason = reason;
  }
}

const isUniqueFailure = (err: unknown) => {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if (e.message.includes("UNIQUE constraint failed")) return true;
  }
  return false;
};

/** Users a share may go to: not banned and not the sender. */
const eligible = (senderId: number) => and(isNull(users.bannedAt), ne(users.id, senderId));

export function resourceSharesRepo(db: Db) {
  return {
    /**
     * Public handles starting with `prefix`, for the recipient picker: a range scan on the unique
     * username index (usernames are lowercase ASCII, so `{` sorts after every username character).
     * Never the student ID, name, email or admission year. The sender and banned users are left out.
     */
    async searchUsernames(prefix: string, senderId: number, limit: number): Promise<string[]> {
      const rows = await db
        .select({ username: users.username })
        .from(users)
        .where(
          and(gte(users.username, prefix), lt(users.username, `${prefix}{`), eligible(senderId)),
        )
        .orderBy(asc(users.username))
        .limit(limit)
        .all();
      return rows.map((r) => r.username);
    },
    /** How many students a batch share would reach (walks `users_admission_year_idx`). */
    async countBatch(year: number, senderId: number): Promise<number> {
      const row = await db
        .select({ n: count() })
        .from(users)
        .where(and(eq(users.admissionYear, year), eligible(senderId)))
        .get();
      return row?.n ?? 0;
    },
    /**
     * The ids a share would go to: the named students that may receive it, and up to `cap + 1`
     * students of the batch (one over, so the caller can tell the batch is too big). `unavailable`
     * lists names that matched nobody eligible (unknown, banned or deleted since the sender picked them).
     */
    async resolveRecipients(
      senderId: number,
      usernames: string[],
      batchYear: number | undefined,
      cap: number,
    ): Promise<{ ids: number[]; unavailable: string[] }> {
      const unique = [...new Set(usernames)];
      const found = new Map<string, number>();
      for (let i = 0; i < unique.length; i += limits.d1MaxBoundParams - 2) {
        const rows = await db
          .select({ id: users.id, username: users.username })
          .from(users)
          .where(
            and(
              inArray(users.username, unique.slice(i, i + limits.d1MaxBoundParams - 2)),
              eligible(senderId),
            ),
          )
          .all();
        for (const r of rows) found.set(r.username, r.id);
      }
      const ids = new Set(found.values());
      if (batchYear !== undefined) {
        const rows = await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.admissionYear, batchYear), eligible(senderId)))
          .limit(cap + 1)
          .all();
        for (const r of rows) ids.add(r.id);
      }
      return { ids: [...ids], unavailable: unique.filter((u) => !found.has(u)) };
    },
    async find(id: number): Promise<ResourceShareRow | null> {
      return (
        (await db.select().from(resourceShares).where(eq(resourceShares.id, id)).get()) ?? null
      );
    },
    async findByClientKey(authorId: number, clientKey: string): Promise<ResourceShareRow | null> {
      return (
        (await db
          .select()
          .from(resourceShares)
          .where(
            and(eq(resourceShares.authorId, authorId), eq(resourceShares.clientKey, clientKey)),
          )
          .get()) ?? null
      );
    },
    /**
     * Saves a share, one row per recipient and its files in one D1 batch (one transaction), then checks
     * that every recipient and file made it in. Recipients are re-checked inside the batch (an
     * `insert ... select` over users that are still eligible), and files are attached only while they
     * are the sender's stored, unattached uploads. When a count falls short, the share is taken out
     * again and its files put back, so nothing is half-sent and the sender can retry with the same files.
     */
    async save(
      row: NewResourceShare,
      recipientIds: number[],
      fileIds: number[],
      now: number,
    ): Promise<SaveShareResult> {
      const shareId = sql<number>`(select ${resourceShares.id} from ${resourceShares}
        where ${resourceShares.authorId} = ${row.authorId} and ${resourceShares.clientKey} = ${row.clientKey})`;
      const files = resourceFilesRepo(db);
      // Each statement binds the chunk plus a few fixed values, inside D1's 100-parameter cap.
      const chunkSize = limits.d1MaxBoundParams - 10;
      const recipientInserts = [];
      for (let i = 0; i < recipientIds.length; i += chunkSize) {
        recipientInserts.push(
          db.insert(resourceShareRecipients).select(
            db
              .select({
                shareId: resourceShares.id,
                recipientId: users.id,
                openedAt: sql<number | null>`null`.as("opened_at"),
                receivedAt: sql<number | null>`null`.as("received_at"),
                createdAt: sql<number>`${now}`.as("created_at"),
              })
              .from(users)
              .innerJoin(
                resourceShares,
                and(
                  eq(resourceShares.authorId, row.authorId),
                  eq(resourceShares.clientKey, row.clientKey),
                ),
              )
              .where(
                and(
                  inArray(users.id, recipientIds.slice(i, i + chunkSize)),
                  eligible(row.authorId),
                ),
              ),
          ),
        );
      }
      try {
        await db.batch([
          db.insert(resourceShares).values(row),
          ...recipientInserts,
          ...(fileIds.length > 0
            ? [files.attachStatement("share", shareId, fileIds, row.authorId, null, now)]
            : []),
        ]);
      } catch (err) {
        if (isUniqueFailure(err)) return { ok: false, reason: "duplicate" };
        throw err;
      }
      const saved = await this.findByClientKey(row.authorId, row.clientKey);
      if (!saved) throw new Error("share missing after save");
      const [recipients, attached] = await Promise.all([
        this.recipientCount(saved.id),
        files.countAttached("share", saved.id),
      ]);
      if (recipients === recipientIds.length && attached === fileIds.length) {
        return { ok: true, id: saved.id };
      }
      await files.detach("share", saved.id);
      await db.delete(resourceShares).where(eq(resourceShares.id, saved.id));
      return {
        ok: false,
        reason: recipients !== recipientIds.length ? "recipients_changed" : "files_unavailable",
      };
    },
    async recipientCount(shareId: number): Promise<number> {
      const row = await db
        .select({ n: count() })
        .from(resourceShareRecipients)
        .where(eq(resourceShareRecipients.shareId, shareId))
        .get();
      return row?.n ?? 0;
    },
    /** Everyone a share went to, for its notification only. Never returned to a client. */
    async recipientIds(shareId: number): Promise<number[]> {
      const rows = await db
        .select({ id: resourceShareRecipients.recipientId })
        .from(resourceShareRecipients)
        .where(eq(resourceShareRecipients.shareId, shareId))
        .all();
      return rows.map((r) => r.id);
    },
    /** One page of a sender's shares, newest first, with recipient and receipt counts. */
    async listSent(authorId: number, limit: number, beforeId: number | null): Promise<SentShare[]> {
      return db
        .select({
          ...getTableColumns(resourceShares),
          recipientCount: sql<number>`(select count(*) from ${resourceShareRecipients} r where r.share_id = ${resourceShares.id})`,
          receivedCount: sql<number>`(select count(*) from ${resourceShareRecipients} r where r.share_id = ${resourceShares.id} and r.received_at is not null)`,
        })
        .from(resourceShares)
        .where(
          and(
            eq(resourceShares.authorId, authorId),
            isNull(resourceShares.deletedAt),
            beforeId === null ? undefined : lt(resourceShares.id, beforeId),
          ),
        )
        .orderBy(desc(resourceShares.id))
        .limit(limit)
        .all();
    },
    /**
     * One page of the shares a student received, newest first: published ones only (a held share
     * reaches nobody yet). Removed and withdrawn ones stay listed so the history makes sense; the
     * route hides their content. Walks `resource_share_recipients_recipient_idx`.
     */
    async listReceived(
      recipientId: number,
      limit: number,
      beforeId: number | null,
    ): Promise<ReceivedShare[]> {
      return db
        .select({
          ...getTableColumns(resourceShares),
          sender: users.username,
          openedAt: resourceShareRecipients.openedAt,
          receivedAt: resourceShareRecipients.receivedAt,
        })
        .from(resourceShareRecipients)
        .innerJoin(resourceShares, eq(resourceShares.id, resourceShareRecipients.shareId))
        .leftJoin(users, eq(users.id, resourceShares.authorId))
        .where(
          and(
            eq(resourceShareRecipients.recipientId, recipientId),
            eq(resourceShares.status, "published"),
            beforeId === null ? undefined : lt(resourceShareRecipients.shareId, beforeId),
          ),
        )
        .orderBy(desc(resourceShareRecipients.shareId))
        .limit(limit)
        .all();
    },
    /** One share as a recipient has it, or null when they are not one of its recipients. */
    async findReceived(shareId: number, recipientId: number): Promise<ReceivedShare | null> {
      return (
        (await db
          .select({
            ...getTableColumns(resourceShares),
            sender: users.username,
            openedAt: resourceShareRecipients.openedAt,
            receivedAt: resourceShareRecipients.receivedAt,
          })
          .from(resourceShareRecipients)
          .innerJoin(resourceShares, eq(resourceShares.id, resourceShareRecipients.shareId))
          .leftJoin(users, eq(users.id, resourceShares.authorId))
          .where(
            and(
              eq(resourceShareRecipients.shareId, shareId),
              eq(resourceShareRecipients.recipientId, recipientId),
            ),
          )
          .get()) ?? null
      );
    },
    /** One of the sender's own shares with its counts, or null. */
    async findSent(shareId: number, authorId: number): Promise<SentShare | null> {
      const rows = await db
        .select({
          ...getTableColumns(resourceShares),
          recipientCount: sql<number>`(select count(*) from ${resourceShareRecipients} r where r.share_id = ${resourceShares.id})`,
          receivedCount: sql<number>`(select count(*) from ${resourceShareRecipients} r where r.share_id = ${resourceShares.id} and r.received_at is not null)`,
        })
        .from(resourceShares)
        .where(
          and(
            eq(resourceShares.id, shareId),
            eq(resourceShares.authorId, authorId),
            isNull(resourceShares.deletedAt),
          ),
        )
        .all();
      return rows[0] ?? null;
    },
    /** Whether `userId` is one of the share's recipients (the download check). */
    async isRecipient(shareId: number, userId: number): Promise<boolean> {
      const row = await db
        .select({ n: count() })
        .from(resourceShareRecipients)
        .where(
          and(
            eq(resourceShareRecipients.shareId, shareId),
            eq(resourceShareRecipients.recipientId, userId),
          ),
        )
        .get();
      return (row?.n ?? 0) > 0;
    },
    /** First open by a recipient. Guarded, so later opens keep the first time. */
    async markOpened(shareId: number, recipientId: number, now: number): Promise<void> {
      await db
        .update(resourceShareRecipients)
        .set({ openedAt: now })
        .where(
          and(
            eq(resourceShareRecipients.shareId, shareId),
            eq(resourceShareRecipients.recipientId, recipientId),
            isNull(resourceShareRecipients.openedAt),
          ),
        );
    },
    /**
     * A recipient marks the share received. Guarded on `received_at is null`, so a repeat or a race
     * changes nothing; true only for the call that set it.
     */
    async markReceived(shareId: number, recipientId: number, now: number): Promise<boolean> {
      const rows = await db
        .update(resourceShareRecipients)
        .set({
          receivedAt: now,
          openedAt: sql`coalesce(${resourceShareRecipients.openedAt}, ${now})`,
        })
        .where(
          and(
            eq(resourceShareRecipients.shareId, shareId),
            eq(resourceShareRecipients.recipientId, recipientId),
            isNull(resourceShareRecipients.receivedAt),
          ),
        )
        .returning({ shareId: resourceShareRecipients.shareId });
      return rows.length > 0;
    },
    /** How many recipients have not marked the share received. */
    async pendingCount(shareId: number): Promise<number> {
      const row = await db
        .select({ n: count() })
        .from(resourceShareRecipients)
        .where(
          and(
            eq(resourceShareRecipients.shareId, shareId),
            isNull(resourceShareRecipients.receivedAt),
          ),
        )
        .get();
      return row?.n ?? 0;
    },
    /** The sender withdraws a live share. Guarded; true only for the call that withdrew it. */
    async withdraw(shareId: number, authorId: number, now: number): Promise<boolean> {
      const rows = await db
        .update(resourceShares)
        .set({ withdrawnAt: now })
        .where(
          and(
            eq(resourceShares.id, shareId),
            eq(resourceShares.authorId, authorId),
            isNull(resourceShares.withdrawnAt),
            isNull(resourceShares.deletedAt),
          ),
        )
        .returning({ id: resourceShares.id });
      return rows.length > 0;
    },
    /** For the report queue: "Link: drive.google.com/..." or "Files: notes.pdf, slides.pptx". */
    async labelsByIds(ids: number[]): Promise<Map<number, string>> {
      const labels = new Map<number, string>();
      const unique = [...new Set(ids)];
      for (let i = 0; i < unique.length; i += limits.d1MaxBoundParams) {
        const chunk = unique.slice(i, i + limits.d1MaxBoundParams);
        const rows = await db
          .select({ id: resourceShares.id, url: resourceShares.url })
          .from(resourceShares)
          .where(inArray(resourceShares.id, chunk))
          .all();
        const names = await db
          .select({ shareId: resourceFiles.shareId, name: resourceFiles.name })
          .from(resourceFiles)
          .where(inArray(resourceFiles.shareId, chunk))
          .orderBy(resourceFiles.id)
          .all();
        for (const r of rows) {
          const files = names.filter((n) => n.shareId === r.id).map((n) => n.name);
          labels.set(r.id, r.url !== null ? r.url : `Files: ${files.join(", ") || "none"}`);
        }
      }
      return labels;
    },
    async authorIdsByIds(ids: number[]): Promise<Map<number, number>> {
      const authors = new Map<number, number>();
      const unique = [...new Set(ids)];
      for (let i = 0; i < unique.length; i += limits.d1MaxBoundParams) {
        const rows = await db
          .select({ id: resourceShares.id, authorId: resourceShares.authorId })
          .from(resourceShares)
          .where(inArray(resourceShares.id, unique.slice(i, i + limits.d1MaxBoundParams)))
          .all();
        for (const r of rows) authors.set(r.id, r.authorId);
      }
      return authors;
    },
    /**
     * Hard-deletes share history older than `cutoff`, with its recipient rows (cascade). Its file rows
     * lose their share and are cleaned by the file purge, which deletes any bytes left first.
     */
    async purgeCreatedBefore(cutoff: number): Promise<number> {
      const rows = await db
        .delete(resourceShares)
        .where(lt(resourceShares.createdAt, cutoff))
        .returning({ id: resourceShares.id });
      return rows.length;
    },
  };
}
