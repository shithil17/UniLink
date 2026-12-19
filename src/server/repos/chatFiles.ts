import {
  and,
  asc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
  lte,
  sql,
  type SQL,
} from "drizzle-orm";
import type { ChatAttachment } from "../../shared/schemas/chat";
import type { Db } from "../db/client";
import { chatFiles, chatMessages } from "../db/schema";
import { limits } from "../limits";
import { purgeRule } from "./postKit";
import { chatPurgeWindow, chatRepo, ttlOfRoom, type ChatRow } from "./chat";

// The ledger of files in course rooms. It never touches bytes: it records who uploaded what for which
// room, links stored uploads to the message that carries them, and says which are due for deletion.
// The object key is read only by the upload, download and purge paths and never returned to a client.
export type ChatFileRow = typeof chatFiles.$inferSelect;

export type NewChatUpload = Pick<
  typeof chatFiles.$inferInsert,
  | "uploaderId"
  | "roomKey"
  | "kind"
  | "objectKey"
  | "name"
  | "contentType"
  | "sizeBytes"
  | "durationMs"
  | "peaks"
  | "uploadExpiresAt"
  | "createdAt"
>;

/** A stored file with the state of the message that carries it, for the download check. */
export type ChatFileForDownload = {
  file: ChatFileRow;
  message: {
    authorId: number;
    roomKey: string;
    status: ChatRow["status"];
    deletedAt: number | null;
    expiresAt: number;
  };
};

/** One file the purge should delete from storage. */
export type DueChatFile = { id: number; objectKey: string };

/** The uploader's own stored upload for this room that no message has taken yet and is still in its window. */
const sendable = (ids: number[], uploaderId: number, roomKey: string, now: number) =>
  and(
    inArray(chatFiles.id, ids),
    eq(chatFiles.uploaderId, uploaderId),
    eq(chatFiles.roomKey, roomKey),
    eq(chatFiles.status, "stored"),
    isNull(chatFiles.messageId),
    gt(chatFiles.uploadExpiresAt, now),
  ) as SQL;

export const toAttachment = (f: ChatFileRow): ChatAttachment => ({
  id: f.id,
  kind: f.kind,
  name: f.name,
  size: f.sizeBytes,
  contentType: f.contentType,
  width: f.width,
  height: f.height,
  durationMs: f.durationMs,
  peaks: f.peaks,
});

export function chatFilesRepo(db: Db) {
  return {
    async createIntent(row: NewChatUpload): Promise<ChatFileRow> {
      return db.insert(chatFiles).values(row).returning().get();
    },

    /** The uploader's own file, or null when it is someone else's or missing. */
    async findOwn(id: number, uploaderId: number): Promise<ChatFileRow | null> {
      return (
        (await db
          .select()
          .from(chatFiles)
          .where(and(eq(chatFiles.id, id), eq(chatFiles.uploaderId, uploaderId)))
          .get()) ?? null
      );
    },

    /**
     * Starts an upload attempt: swaps the pending upload's object key from the one the caller read to
     * the attempt's own fresh key, so each attempt writes only to a key no other attempt shares. The
     * row always names the newest attempt's key, which is where the purge looks. False when the upload
     * is no longer pending in its window or another attempt got there first.
     */
    async claimAttempt(
      id: number,
      uploaderId: number,
      from: string,
      to: string,
      now: number,
    ): Promise<boolean> {
      const rows = await db
        .update(chatFiles)
        .set({ objectKey: to })
        .where(
          and(
            eq(chatFiles.id, id),
            eq(chatFiles.uploaderId, uploaderId),
            eq(chatFiles.status, "pending"),
            eq(chatFiles.objectKey, from),
            gt(chatFiles.uploadExpiresAt, now),
          ),
        )
        .returning({ id: chatFiles.id });
      return rows.length > 0;
    },

    /**
     * Marks an upload stored once its bytes passed the checks, with the photo size the server read.
     * Guarded: only the uploader's pending upload still inside its window, and only by the attempt
     * that still owns its key (`key`), so bytes another attempt wrote never become the stored file.
     * The window restarts, so the message can be sent within it. False when a guard failed (a
     * duplicate completion, a newer attempt, or a lapse).
     */
    async markStored(
      id: number,
      uploaderId: number,
      key: string,
      now: number,
      size: { width: number; height: number } | null,
    ): Promise<boolean> {
      const rows = await db
        .update(chatFiles)
        .set({
          status: "stored",
          storedAt: now,
          uploadExpiresAt: now + limits.chat.files.uploadWindowMs,
          ...(size ?? {}),
        })
        .where(
          and(
            eq(chatFiles.id, id),
            eq(chatFiles.uploaderId, uploaderId),
            eq(chatFiles.status, "pending"),
            eq(chatFiles.objectKey, key),
            gt(chatFiles.uploadExpiresAt, now),
          ),
        )
        .returning({ id: chatFiles.id });
      return rows.length > 0;
    },

    /** Marks an upload whose bytes failed the checks (by the attempt owning `key`). It cannot be retried; the purge removes it. */
    async markFailed(id: number, uploaderId: number, key: string): Promise<void> {
      await db
        .update(chatFiles)
        .set({ status: "failed" })
        .where(
          and(
            eq(chatFiles.id, id),
            eq(chatFiles.uploaderId, uploaderId),
            eq(chatFiles.status, "pending"),
            eq(chatFiles.objectKey, key),
          ),
        );
    },

    /** The files among `ids` a send by this uploader to this room could attach right now. */
    async findSendable(
      ids: number[],
      uploaderId: number,
      roomKey: string,
      now: number,
    ): Promise<ChatFileRow[]> {
      if (ids.length === 0) return [];
      return db
        .select()
        .from(chatFiles)
        .where(sendable(ids, uploaderId, roomKey, now))
        .all();
    },

    /**
     * Saves a message and attaches its files in one D1 batch (one transaction). The insert is itself
     * conditional on all of the files still being eligible, so two sends racing for the same file
     * cannot both win and no message is ever saved without its files. A second insert with the same
     * (author, client id) changes nothing. Returns the saved row and whether this call created it, or
     * null when the files were no longer eligible and nothing was saved.
     */
    async insertWithFiles(
      v: {
        authorId: number;
        programCode: string;
        roomKey: string;
        body: string;
        replyToId: number | null;
        clientId: string;
      },
      moderation: Record<string, unknown>,
      fileIds: number[],
      now: number,
    ): Promise<{ row: ChatRow; created: boolean } | null> {
      const values: Record<string, unknown> = {
        ...v,
        createdAt: now,
        expiresAt: now + ttlOfRoom(v.roomKey),
        ...moderation,
      };
      // Every column of the table, in table order (the insert-select form takes no column names).
      // Anything not set is null, which gives the id its autoincrement and the rest their absence.
      const row = sql.join(
        Object.keys(getTableColumns(chatMessages)).map((k) => sql`${values[k] ?? null}`),
        sql`, `,
      );
      const mine = sql`select 1 from ${chatMessages} where ${chatMessages.authorId} = ${v.authorId} and ${chatMessages.clientId} = ${v.clientId}`;
      const [inserted] = await db.batch([
        db
          .insert(chatMessages)
          .select(
            sql`select ${row} where (select count(*) from ${chatFiles} where ${sendable(fileIds, v.authorId, v.roomKey, now)}) = ${fileIds.length}`,
          )
          .onConflictDoNothing({ target: [chatMessages.authorId, chatMessages.clientId] })
          .returning({ id: chatMessages.id }),
        db
          .update(chatFiles)
          .set({
            messageId: sql`(select ${chatMessages.id} from ${chatMessages} where ${chatMessages.authorId} = ${v.authorId} and ${chatMessages.clientId} = ${v.clientId})`,
            attachedAt: now,
          })
          // Only when this call's insert created the row: a racing send with the same client id inserts
          // nothing and must not attach its own files to the first message.
          .where(
            and(
              sendable(fileIds, v.authorId, v.roomKey, now),
              sql`exists (${mine})`,
              sql`changes() > 0`,
            ),
          ),
      ]);
      const saved = await chatRepo(db).findByClientId(v.authorId, v.clientId);
      if (!saved) return null;
      return { row: saved, created: inserted.length > 0 };
    },

    /** The stored files of these messages, in upload order, in as few queries as fit D1's parameter cap. */
    async attachmentsFor(messageIds: number[]): Promise<Map<number, ChatAttachment[]>> {
      const out = new Map<number, ChatAttachment[]>();
      const unique = [...new Set(messageIds)];
      // The status filter binds one more parameter beside the ids.
      const chunk = limits.d1MaxBoundParams - 1;
      for (let i = 0; i < unique.length; i += chunk) {
        const rows = await db
          .select()
          .from(chatFiles)
          .where(
            and(
              inArray(chatFiles.messageId, unique.slice(i, i + chunk)),
              eq(chatFiles.status, "stored"),
            ),
          )
          .orderBy(asc(chatFiles.id))
          .all();
        for (const r of rows) {
          const list = out.get(r.messageId as number) ?? [];
          list.push(toAttachment(r));
          out.set(r.messageId as number, list);
        }
      }
      return out;
    },

    /** A stored file with its message, or null when it is missing, unattached or not stored. */
    async findForDownload(id: number): Promise<ChatFileForDownload | null> {
      const row = await db
        .select({
          file: chatFiles,
          authorId: chatMessages.authorId,
          roomKey: chatMessages.roomKey,
          status: chatMessages.status,
          deletedAt: chatMessages.deletedAt,
          expiresAt: chatMessages.expiresAt,
        })
        .from(chatFiles)
        .innerJoin(chatMessages, eq(chatMessages.id, chatFiles.messageId))
        .where(and(eq(chatFiles.id, id), eq(chatFiles.status, "stored")))
        .get();
      if (!row) return null;
      const { file, ...message } = row;
      return { file, message };
    },

    /**
     * Files whose bytes are due for deletion, at most `limit`:
     * - files of a message due for purge, by the message rules (its own expiry, whatever its status or
     *   removal, except one waiting in the mod queue or with an open report);
     * - uploads no message took (never finished, never sent, failed, or their message is gone) once
     *   their window and the margin are over.
     */
    async listDue(now: number, limit: number): Promise<DueChatFile[]> {
      const attached = await db
        .select({ id: chatFiles.id, objectKey: chatFiles.objectKey })
        .from(chatFiles)
        .innerJoin(chatMessages, eq(chatMessages.id, chatFiles.messageId))
        .where(purgeRule("chat_message", chatMessages.id, chatPurgeWindow(now)))
        .orderBy(asc(chatMessages.expiresAt), asc(chatFiles.id))
        .limit(limit)
        .all();
      if (attached.length >= limit) return attached;
      const unsent = await db
        .select({ id: chatFiles.id, objectKey: chatFiles.objectKey })
        .from(chatFiles)
        .where(
          and(
            isNull(chatFiles.messageId),
            lte(chatFiles.uploadExpiresAt, now - limits.chat.files.purgeMarginMs),
          ),
        )
        .orderBy(asc(chatFiles.uploadExpiresAt))
        .limit(limit - attached.length)
        .all();
      return [...attached, ...unsent];
    },

    /** Deletes these rows (their bytes are already gone) and returns how many went. */
    async deleteRows(ids: number[]): Promise<number> {
      const chunks: number[][] = [];
      for (let i = 0; i < ids.length; i += limits.d1MaxBoundParams) {
        chunks.push(ids.slice(i, i + limits.d1MaxBoundParams));
      }
      const [first, ...rest] = chunks.map((chunk) =>
        db.delete(chatFiles).where(inArray(chatFiles.id, chunk)).returning({ id: chatFiles.id }),
      );
      if (!first) return 0;
      return (await db.batch([first, ...rest])).flat().length;
    },
  };
}
