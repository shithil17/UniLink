import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { z } from "zod";
import type { contacts } from "../../shared/schemas/common";
import type { LostFoundFeedQuery } from "../../shared/schemas/lostFound";
import type { Db } from "../db/client";
import { lostFoundPosts as t } from "../db/schema";
import { limits } from "../limits";
import { authorDeletedBefore, notExpired } from "./postKit";
import { visibleTo, type Viewer } from "./visibility";

type Contacts = z.infer<typeof contacts>;

/**
 * SQL for lost and found posts. The columns every feed and detail query reads: never the contacts
 * (only the contact endpoint reads those) and never the verification detail (only `verificationOf()`,
 * which the poster alone reaches).
 */
const publicColumns = {
  id: t.id,
  authorId: t.authorId,
  type: t.type,
  title: t.title,
  category: t.category,
  description: t.description,
  place: t.place,
  date: t.date,
  state: t.state,
  resolvedAt: t.resolvedAt,
  expiresAt: t.expiresAt,
  renewals: t.renewals,
  status: t.status,
  reviewCategory: t.moderationCategory,
  appealedAt: t.moderationAppealedAt,
  createdAt: t.createdAt,
};

export type LostFoundRow = {
  id: number;
  authorId: number;
  type: "lost" | "found";
  title: string;
  category: (typeof t.category.enumValues)[number];
  description: string;
  place: string;
  date: string;
  state: "open" | "resolved";
  resolvedAt: number | null;
  expiresAt: number;
  renewals: number;
  status: "published" | "pending_review" | "rejected";
  reviewCategory: string | null;
  appealedAt: number | null;
  createdAt: number;
};

/** The fields a create or an edit writes (contacts included; they are read back only by the contact endpoint). */
export type LostFoundFields = {
  type: "lost" | "found";
  title: string;
  category: LostFoundRow["category"];
  description: string;
  place: string;
  date: string;
  contacts: Contacts;
  verificationDetail: string | null;
};

const orNull = (v: string | undefined) => (v !== undefined && v !== "" ? v : null);

const contactColumns = (c: Contacts) => ({
  phone: orNull(c.phone),
  whatsapp: orNull(c.whatsapp),
  messenger: orNull(c.messenger),
});

/** `%`, `_` and the escape character are literal in a search term. */
const likeOf = (term: string) => `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const contains = (col: SQLiteColumn, term: string): SQL =>
  sql`${col} like ${likeOf(term)} escape '\\'`;

/**
 * The cleanup window: expired or resolved at least `limits.lostFound.purgeAfterMs` ago, or deleted by
 * the author at least `limits.authorDeletePurgeMs` ago. The kit's `purgeRule()` adds "no open report".
 * ceiling: the cron query scans the table once a day; rows leave within weeks, so it stays small.
 * Revisit if the table grows past a few thousand live rows.
 */
export function lostFoundPurgeWindow(now: number): SQL {
  const cutoff = now - limits.lostFound.purgeAfterMs;
  return or(
    lt(t.expiresAt, cutoff),
    and(isNotNull(t.resolvedAt), lt(t.resolvedAt, cutoff)),
    authorDeletedBefore(t, now - limits.authorDeletePurgeMs),
  ) as SQL;
}

export function lostFoundRepo(db: Db) {
  return {
    /** Inserts a post with the screening result already spread into `moderation`. Returns its id. */
    async insert(
      authorId: number,
      f: LostFoundFields,
      moderation: Record<string, unknown>,
      now: number,
      expiresAt: number,
    ): Promise<number> {
      const row = await db
        .insert(t)
        .values({
          authorId,
          type: f.type,
          title: f.title,
          category: f.category,
          description: f.description,
          place: f.place,
          date: f.date,
          ...contactColumns(f.contacts),
          verificationDetail: f.type === "found" ? f.verificationDetail : null,
          expiresAt,
          createdAt: now,
          updatedAt: now,
          ...moderation,
        })
        .returning({ id: t.id })
        .get();
      return row.id;
    },

    /** Removes a row again (the photo rows could not be written after it). Not a soft delete: nobody has seen it. */
    async discard(id: number): Promise<void> {
      await db.delete(t).where(eq(t.id, id));
    },

    /** One live post visible to `viewer` (`visibleTo()`), without contacts or verification detail. */
    async findVisible(id: number, viewer: Viewer): Promise<LostFoundRow | null> {
      const row = await db
        .select(publicColumns)
        .from(t)
        .where(and(eq(t.id, id), isNull(t.deletedAt), visibleTo(t, viewer)))
        .get();
      return (row as LostFoundRow | undefined) ?? null;
    },

    /** Report-queue labels: the title of each post, by id. */
    async labelsByIds(ids: number[]): Promise<Map<number, string>> {
      const out = new Map<number, string>();
      const unique = [...new Set(ids)];
      for (let i = 0; i < unique.length; i += limits.d1MaxBoundParams) {
        const rows = await db
          .select({ id: t.id, title: t.title })
          .from(t)
          .where(inArray(t.id, unique.slice(i, i + limits.d1MaxBoundParams)))
          .all();
        for (const r of rows) out.set(r.id, r.title);
      }
      return out;
    },

    /** The author of each post, by id. */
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

    /** A post by id with no viewer, for the possible-match notice that runs after a mod's approval. */
    async findForAnnounce(id: number): Promise<LostFoundRow | null> {
      const row = await db
        .select(publicColumns)
        .from(t)
        .where(and(eq(t.id, id), isNull(t.deletedAt)))
        .get();
      return (row as LostFoundRow | undefined) ?? null;
    },

    /** Marks the post's possible-match notices as sent. True only for the call that changed it, so they go out once. */
    async markAnnounced(id: number, now: number): Promise<boolean> {
      const res = await db
        .update(t)
        .set({ announcedAt: now })
        .where(and(eq(t.id, id), isNull(t.announcedAt)))
        .returning({ id: t.id });
      return res.length > 0;
    },

    /** The author's own live post, any status. */
    async findOwn(id: number, authorId: number): Promise<LostFoundRow | null> {
      const row = await db
        .select(publicColumns)
        .from(t)
        .where(and(eq(t.id, id), eq(t.authorId, authorId), isNull(t.deletedAt)))
        .get();
      return (row as LostFoundRow | undefined) ?? null;
    },

    /** The private verification detail. Takes the author id, so only the poster's own call can read it. */
    async verificationOf(id: number, authorId: number): Promise<string | null> {
      const row = await db
        .select({ v: t.verificationDetail })
        .from(t)
        .where(and(eq(t.id, id), eq(t.authorId, authorId)))
        .get();
      return row?.v ?? null;
    },

    /** The poster's own contacts. Takes the author id, so only the poster's own call can read them. */
    async contactsOfAuthor(id: number, authorId: number): Promise<Contacts> {
      const row = await db
        .select({ phone: t.phone, whatsapp: t.whatsapp, messenger: t.messenger })
        .from(t)
        .where(and(eq(t.id, id), eq(t.authorId, authorId), isNull(t.deletedAt)))
        .get();
      const pick = (v: string | null | undefined) => (v ? v : undefined);
      return {
        phone: pick(row?.phone),
        whatsapp: pick(row?.whatsapp),
        messenger: pick(row?.messenger),
      };
    },

    /**
     * One page of the feed, newest first: published, open, not expired, not deleted and visible to
     * `viewer`, with the filters. The unfiltered feed reads (state, expires_at) and a category filter
     * (category, state, expires_at), so only live rows are read; pages are cut by id.
     */
    async feed(
      viewer: Viewer,
      f: Omit<LostFoundFeedQuery, "cursor" | "limit">,
      now: number,
      size: number,
      cursor: number | null,
    ): Promise<LostFoundRow[]> {
      const rows = await db
        .select(publicColumns)
        .from(t)
        .where(
          and(
            isNull(t.deletedAt),
            eq(t.status, "published"),
            visibleTo(t, viewer),
            eq(t.state, "open"),
            notExpired(t.expiresAt, now),
            f.type ? eq(t.type, f.type) : undefined,
            f.category ? eq(t.category, f.category) : undefined,
            f.date ? eq(t.date, f.date) : undefined,
            f.place ? contains(t.place, f.place) : undefined,
            f.q ? or(contains(t.title, f.q), contains(t.description, f.q)) : undefined,
            cursor === null ? undefined : lt(t.id, cursor),
          ),
        )
        .orderBy(desc(t.id))
        .limit(size)
        .all();
      return rows as LostFoundRow[];
    },

    /** The author's own posts, newest first, any status, expired and resolved included. */
    async listMine(
      authorId: number,
      size: number,
      cursor: number | null,
    ): Promise<(LostFoundRow & { verificationDetail: string | null })[]> {
      const rows = await db
        .select({ ...publicColumns, verificationDetail: t.verificationDetail })
        .from(t)
        .where(
          and(
            eq(t.authorId, authorId),
            isNull(t.deletedAt),
            cursor === null ? undefined : lt(t.id, cursor),
          ),
        )
        .orderBy(desc(t.id))
        .limit(size)
        .all();
      return rows as (LostFoundRow & { verificationDetail: string | null })[];
    },

    /**
     * Writes an edit: the fields and the new screening result. The type never changes. False when the
     * post is not the author's, is deleted, is no longer open, or is held for a moderator.
     */
    async update(
      id: number,
      authorId: number,
      f: LostFoundFields,
      moderation: Record<string, unknown>,
      now: number,
    ): Promise<boolean> {
      const rows = await db
        .update(t)
        .set({
          title: f.title,
          category: f.category,
          description: f.description,
          place: f.place,
          date: f.date,
          ...contactColumns(f.contacts),
          verificationDetail: f.type === "found" ? f.verificationDetail : null,
          updatedAt: now,
          ...moderation,
        })
        .where(
          and(
            eq(t.id, id),
            eq(t.authorId, authorId),
            isNull(t.deletedAt),
            eq(t.state, "open"),
            // A moderator holds it (reports moved it here): an edit must not republish it, even when
            // the reports landed after the route's own check.
            ne(t.status, "pending_review"),
          ),
        )
        .returning({ id: t.id });
      return rows.length > 0;
    },

    /** An edit that changes nothing screened: contacts, date and verification detail only. */
    async updateUnscreened(
      id: number,
      authorId: number,
      f: LostFoundFields,
      now: number,
    ): Promise<boolean> {
      const rows = await db
        .update(t)
        .set({
          date: f.date,
          ...contactColumns(f.contacts),
          verificationDetail: f.type === "found" ? f.verificationDetail : null,
          updatedAt: now,
        })
        .where(
          and(
            eq(t.id, id),
            eq(t.authorId, authorId),
            isNull(t.deletedAt),
            eq(t.state, "open"),
            // A moderator holds it (reports moved it here): an edit must not republish it, even when
            // the reports landed after the route's own check.
            ne(t.status, "pending_review"),
          ),
        )
        .returning({ id: t.id });
      return rows.length > 0;
    },

    /** Marks an open, unexpired post resolved. One guarded UPDATE, so a double tap resolves it once. */
    async resolve(id: number, authorId: number, now: number): Promise<boolean> {
      const rows = await db
        .update(t)
        .set({ state: "resolved", resolvedAt: now, updatedAt: now })
        .where(
          and(
            eq(t.id, id),
            eq(t.authorId, authorId),
            isNull(t.deletedAt),
            eq(t.state, "open"),
            notExpired(t.expiresAt, now),
          ),
        )
        .returning({ id: t.id });
      return rows.length > 0;
    },

    /**
     * Applies a renewal computed by `renewExpiry()`. Guarded on the values it was computed from, so two
     * taps renew once; the table's renewals check is the backstop.
     */
    async renew(
      id: number,
      authorId: number,
      from: { expiresAt: number; renewals: number },
      to: { expiresAt: number; renewals: number },
      now: number,
    ): Promise<boolean> {
      const rows = await db
        .update(t)
        .set({ expiresAt: to.expiresAt, renewals: to.renewals, updatedAt: now })
        .where(
          and(
            eq(t.id, id),
            eq(t.authorId, authorId),
            isNull(t.deletedAt),
            eq(t.state, "open"),
            eq(t.expiresAt, from.expiresAt),
            eq(t.renewals, from.renewals),
          ),
        )
        .returning({ id: t.id });
      return rows.length > 0;
    },

    /**
     * Who to tell about a new found post: the owners of open, published, unexpired lost posts in the
     * same category created inside the match window, except the poster. Distinct, at most `max`.
     */
    async matchOwners(
      post: { authorId: number; category: LostFoundRow["category"] },
      now: number,
      max: number,
    ): Promise<number[]> {
      const rows = await db
        .selectDistinct({ authorId: t.authorId })
        .from(t)
        .where(
          and(
            eq(t.category, post.category),
            eq(t.state, "open"),
            eq(t.type, "lost"),
            eq(t.status, "published"),
            isNull(t.deletedAt),
            notExpired(t.expiresAt, now),
            sql`${t.createdAt} >= ${now - limits.lostFound.matchWindowMs}`,
            sql`${t.authorId} <> ${post.authorId}`,
          ),
        )
        .limit(max)
        .all();
      return rows.map((r) => r.authorId);
    },
  };
}
