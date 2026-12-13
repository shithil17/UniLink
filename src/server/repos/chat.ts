import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { cutQuote, type ChatReactionKey } from "../../shared/schemas/chat";
import type { Db } from "../db/client";
import { chatMessages as t, chatMutes, chatReactions, users } from "../db/schema";
import { limits } from "../limits";
import { purgeRule } from "./postKit";
import { visibleTo } from "./visibility";

export type ChatRow = {
  id: number;
  authorId: number;
  username: string;
  body: string;
  replyToId: number | null;
  clientId: string;
  status: "published" | "pending_review" | "rejected";
  moderationCategory: (typeof t.moderationCategory.enumValues)[number] | null;
  createdAt: number;
  /** Set when a mod or the author removed it. */
  deletedAt: number | null;
};

const columns = {
  id: t.id,
  authorId: t.authorId,
  username: users.username,
  body: t.body,
  replyToId: t.replyToId,
  clientId: t.clientId,
  status: t.status,
  moderationCategory: t.moderationCategory,
  createdAt: t.createdAt,
  deletedAt: t.deletedAt,
};

/**
 * What a student sees in a room: published only, for everyone (a held or refused message lives in the
 * mod queue, even for its author), not deleted. The age limit is NOT here: see `isExpired()`.
 */
const inRoom = (programCode: string) =>
  and(eq(t.programCode, programCode), visibleTo(t, null), isNull(t.deletedAt));

/** Whether a message is past its 24 hours. Applied in code, never in the room queries (see `recentPage`). */
export const isExpired = (createdAt: number, now: number) =>
  createdAt <= now - limits.chat.messageTtlMs;

/**
 * The window of the nightly purge: a message at least 24 hours old (the same boundary as
 * `isExpired()`), whatever its status or soft-delete, except one waiting in the mod queue (held and
 * not deleted). An open report is excluded by the kit's purge rule. The `created_at` condition lets
 * SQLite walk `chat_messages_created_idx`.
 */
export function chatPurgeWindow(now: number): SQL {
  return and(
    lte(t.createdAt, now - limits.chat.messageTtlMs),
    sql`not (${t.status} = 'pending_review' and ${t.deletedAt} is null)`,
  ) as SQL;
}

/**
 * One batch as a single statement: delete the due rows, oldest first, at most `limit`. Ordered by
 * `created_at` (then id) rather than id alone, so SQLite walks `chat_messages_created_idx` instead of
 * scanning the table in id order.
 */
export const purgeBatchQuery = (db: Db, now: number, limit: number) =>
  db.delete(t).where(
    inArray(
      t.id,
      db
        .select({ id: t.id })
        .from(t)
        .where(purgeRule("chat_message", t.id, chatPurgeWindow(now)))
        .orderBy(asc(t.createdAt), asc(t.id))
        .limit(limit),
    ),
  );

export type ReactionSummary = {
  counts: { reaction: ChatReactionKey; count: number }[];
  mine: ChatReactionKey | null;
};

export type Quote = { username: string; body: string; createdAt: number };

export function chatRepo(db: Db) {
  return {
    /**
     * Hard-deletes due messages in batches of `batchRows`, oldest first, for at most `maxBatches`
     * rounds, and returns how many went. Reactions follow by foreign-key cascade; replies keep
     * their (unenforced) pointer and read "Message unavailable". A run that hits the cap leaves the
     * rest for the next night.
     */
    async purgeDue(
      now: number,
      { batchRows, maxBatches }: { batchRows: number; maxBatches: number } = limits.chat.purge,
    ): Promise<number> {
      let removed = 0;
      for (let i = 0; i < maxBatches; i++) {
        const n = (await purgeBatchQuery(db, now, batchRows).returning({ id: t.id })).length;
        removed += n;
        if (n < batchRows) break;
      }
      return removed;
    },

    /** Deletes mutes whose end has passed (never indefinite ones) and returns how many went. */
    async purgeExpiredMutes(now: number): Promise<number> {
      const rows = await db
        .delete(chatMutes)
        .where(and(isNotNull(chatMutes.expiresAt), lte(chatMutes.expiresAt, now)))
        .returning({ userId: chatMutes.userId });
      return rows.length;
    },

    /**
     * One page of a room, newest first: up to `limit` rows older than `cursor` (a message id). It walks
     * the (program_code, id) index from the newest end with a LIMIT and leaves the age out of the SQL,
     * so a quiet room holding thousands of expired, not yet purged rows is never scanned. Ids and
     * `created_at` rise together, so the rows are cut at the first expired one: once a row has expired
     * everything older has too, and there is no next page. Callers ask for `size + 1` rows to know
     * whether another page exists.
     */
    async recentPage(
      programCode: string,
      limit: number,
      cursor: number | null,
      now: number,
    ): Promise<ChatRow[]> {
      const rows = (await db
        .select(columns)
        .from(t)
        .innerJoin(users, eq(users.id, t.authorId))
        .where(and(inRoom(programCode), cursor === null ? undefined : lt(t.id, cursor)))
        .orderBy(desc(t.id))
        .limit(limit)
        .all()) as ChatRow[];
      const firstExpired = rows.findIndex((r) => isExpired(r.createdAt, now));
      return firstExpired === -1 ? rows : rows.slice(0, firstExpired);
    },

    /**
     * The newest visible message of a room that `exceptAuthor` did not write, or null when there is none
     * or it has expired (older ones are older still). One row off the same index, so it is cheap; a
     * student who wrote the whole recent tail makes it walk past their own rows, a few more reads.
     */
    async latestVisibleId(
      programCode: string,
      now: number,
      exceptAuthor: number | null = null,
    ): Promise<number | null> {
      const row = await db
        .select({ id: t.id, createdAt: t.createdAt })
        .from(t)
        .where(
          and(
            inRoom(programCode),
            exceptAuthor === null ? undefined : ne(t.authorId, exceptAuthor),
          ),
        )
        .orderBy(desc(t.id))
        .limit(1)
        .get();
      return row && !isExpired(row.createdAt, now) ? row.id : null;
    },

    /** Reaction counts per message and the viewer's own, in one grouped query over the page's ids. */
    async reactionsFor(
      messageIds: number[],
      viewerId: number,
    ): Promise<Map<number, ReactionSummary>> {
      const out = new Map<number, ReactionSummary>();
      if (messageIds.length === 0) return out;
      const rows = await db
        .select({
          messageId: chatReactions.messageId,
          reaction: chatReactions.reaction,
          count: sql<number>`count(*)`,
          mine: sql<number>`sum(${chatReactions.userId} = ${viewerId})`,
        })
        .from(chatReactions)
        .where(inArray(chatReactions.messageId, messageIds))
        .groupBy(chatReactions.messageId, chatReactions.reaction)
        .all();
      for (const r of rows) {
        const entry = out.get(r.messageId) ?? { counts: [], mine: null };
        entry.counts.push({ reaction: r.reaction, count: r.count });
        if (r.mine > 0) entry.mine = r.reaction;
        out.set(r.messageId, entry);
      }
      return out;
    },

    /**
     * The room of a message a viewer may react to: published, not deleted, not expired, and in
     * `programCode` (null for a mod or admin, who may open any room). Null otherwise, so a message in
     * another room looks exactly like a missing one.
     */
    async reactable(
      id: number,
      programCode: string | null,
      now: number,
    ): Promise<{ programCode: string } | null> {
      const row = await db
        .select({ programCode: t.programCode, createdAt: t.createdAt })
        .from(t)
        .where(
          and(
            eq(t.id, id),
            visibleTo(t, null),
            isNull(t.deletedAt),
            programCode === null ? undefined : eq(t.programCode, programCode),
          ),
        )
        .get();
      return row && !isExpired(row.createdAt, now) ? { programCode: row.programCode } : null;
    },

    /**
     * Sets or clears one user's reaction on a message in a single statement, and says whether anything
     * changed (the same reaction again, or clearing none, changes nothing). `gone` is a message that
     * was purged in between: the foreign key refuses the row, and nothing was written.
     */
    async setReaction(
      messageId: number,
      userId: number,
      reaction: ChatReactionKey | null,
      now: number,
    ): Promise<"changed" | "unchanged" | "gone"> {
      try {
        const rows =
          reaction === null
            ? await db
                .delete(chatReactions)
                .where(
                  and(eq(chatReactions.messageId, messageId), eq(chatReactions.userId, userId)),
                )
                .returning({ id: chatReactions.messageId })
            : await db
                .insert(chatReactions)
                .values({ messageId, userId, reaction, createdAt: now })
                .onConflictDoUpdate({
                  target: [chatReactions.messageId, chatReactions.userId],
                  set: { reaction, createdAt: now },
                  setWhere: ne(chatReactions.reaction, reaction),
                })
                .returning({ id: chatReactions.messageId });
        return rows.length > 0 ? "changed" : "unchanged";
      } catch (err) {
        const exists = await db.select({ id: t.id }).from(t).where(eq(t.id, messageId)).get();
        if (exists) throw err;
        return "gone";
      }
    },

    /**
     * The quotes of replied-to messages, by id, in one query. A message is left out (the quote reads
     * "Message unavailable") when it is missing, expired, not published, deleted or in another room.
     */
    async quotesFor(ids: number[], programCode: string, now: number): Promise<Map<number, Quote>> {
      const out = new Map<number, Quote>();
      const unique = [...new Set(ids)];
      if (unique.length === 0) return out;
      const rows = await db
        .select({ id: t.id, username: users.username, body: t.body, createdAt: t.createdAt })
        .from(t)
        .innerJoin(users, eq(users.id, t.authorId))
        .where(and(inArray(t.id, unique), inRoom(programCode)))
        .all();
      for (const r of rows) {
        if (isExpired(r.createdAt, now)) continue;
        out.set(r.id, { username: r.username, body: cutQuote(r.body), createdAt: r.createdAt });
      }
      return out;
    },

    /** A message visible in this room right now (a valid reply target). */
    async isVisibleInRoom(id: number, programCode: string, now: number): Promise<boolean> {
      return (await this.quotesFor([id], programCode, now)).has(id);
    },

    /**
     * A message by id with its room and whether it is deleted, whatever its state: the live announcer
     * needs the room of a message that was just hidden or removed too.
     */
    async stateOf(id: number): Promise<{
      row: ChatRow;
      programCode: string;
      deleted: boolean;
    } | null> {
      const row = await db
        .select({ ...columns, programCode: t.programCode, deletedAt: t.deletedAt })
        .from(t)
        .innerJoin(users, eq(users.id, t.authorId))
        .where(eq(t.id, id))
        .get();
      if (!row) return null;
      const { programCode, deletedAt, ...rest } = row;
      return { row: rest as ChatRow, programCode, deleted: deletedAt !== null };
    },

    /** This author's message with this client id, whatever its status (a retry gets the same outcome). */
    async findByClientId(authorId: number, clientId: string): Promise<ChatRow | null> {
      const row = await db
        .select(columns)
        .from(t)
        .innerJoin(users, eq(users.id, t.authorId))
        .where(and(eq(t.authorId, authorId), eq(t.clientId, clientId)))
        .get();
      return (row as ChatRow | undefined) ?? null;
    },

    /**
     * Inserts a message with the screening result spread into `moderation`. A second insert with the
     * same (author, client id) changes nothing and returns the existing row, with `created: false`.
     */
    async insert(
      v: {
        authorId: number;
        programCode: string;
        body: string;
        replyToId: number | null;
        clientId: string;
      },
      moderation: Record<string, unknown>,
      now: number,
    ): Promise<{ row: ChatRow; created: boolean }> {
      const inserted = await db
        .insert(t)
        .values({ ...v, createdAt: now, ...moderation })
        .onConflictDoNothing({ target: [t.authorId, t.clientId] })
        .returning({ id: t.id });
      const row = await this.findByClientId(v.authorId, v.clientId);
      if (!row) throw new Error("chat insert vanished");
      return { row, created: inserted.length > 0 };
    },

    /** The mute on this user that is in force now, or null (an expired one does not count). */
    async activeMute(
      userId: number,
      now: number,
    ): Promise<{ expiresAt: number | null; reason: string } | null> {
      const row = await db
        .select({ expiresAt: chatMutes.expiresAt, reason: chatMutes.reason })
        .from(chatMutes)
        .where(
          and(
            eq(chatMutes.userId, userId),
            or(isNull(chatMutes.expiresAt), sql`${chatMutes.expiresAt} > ${now}`),
          ),
        )
        .get();
      return row ?? null;
    },

    /** The active mutes among these users, by user id: what the mod user list shows. */
    async activeMutes(
      userIds: number[],
      now: number,
    ): Promise<Map<number, { expiresAt: number | null; reason: string }>> {
      if (userIds.length === 0) return new Map();
      const rows = await db
        .select({
          userId: chatMutes.userId,
          expiresAt: chatMutes.expiresAt,
          reason: chatMutes.reason,
        })
        .from(chatMutes)
        .where(
          and(
            inArray(chatMutes.userId, userIds),
            or(isNull(chatMutes.expiresAt), sql`${chatMutes.expiresAt} > ${now}`),
          ),
        )
        .all();
      return new Map(rows.map((r) => [r.userId, { expiresAt: r.expiresAt, reason: r.reason }]));
    },

    /** Sets the user's mute, replacing any earlier one: one row per user, so a single upsert. */
    async setMute(
      userId: number,
      mute: { mutedBy: number; reason: string; mutedAt: number; expiresAt: number | null },
    ): Promise<void> {
      await db
        .insert(chatMutes)
        .values({ userId, ...mute })
        .onConflictDoUpdate({ target: chatMutes.userId, set: mute });
    },

    /** Removes the user's mute row. */
    async clearMute(userId: number): Promise<void> {
      await db.delete(chatMutes).where(eq(chatMutes.userId, userId));
    },

    /** A published, live, unexpired message as a report target: its author, or null. */
    async findReportable(id: number, now: number): Promise<{ authorId: number } | null> {
      const row = await db
        .select({ authorId: t.authorId, createdAt: t.createdAt })
        .from(t)
        .where(and(eq(t.id, id), visibleTo(t, null), isNull(t.deletedAt)))
        .get();
      return row && !isExpired(row.createdAt, now) ? { authorId: row.authorId } : null;
    },

    /** Report-queue labels: the short quote of each message, by id. */
    async labelsByIds(ids: number[]): Promise<Map<number, string>> {
      const out = new Map<number, string>();
      const unique = [...new Set(ids)];
      for (let i = 0; i < unique.length; i += limits.d1MaxBoundParams) {
        const rows = await db
          .select({ id: t.id, body: t.body })
          .from(t)
          .where(inArray(t.id, unique.slice(i, i + limits.d1MaxBoundParams)))
          .all();
        for (const r of rows) out.set(r.id, cutQuote(r.body));
      }
      return out;
    },

    /** The author of each message, by id. */
    async authorIdsByIds(ids: number[]): Promise<Map<number, number>> {
      const out = new Map<number, number>();
      const unique = [...new Set(ids)];
      for (let i = 0; i < unique.length; i += limits.d1MaxBoundParams) {
        const rows = await db
          .select({ id: t.id, authorId: t.authorId })
          .from(t)
          .where(inArray(t.id, unique.slice(i, i + limits.d1MaxBoundParams)))
          .all();
        for (const r of rows) out.set(r.id, r.authorId);
      }
      return out;
    },
  };
}
