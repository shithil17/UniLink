import { and, asc, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { Db } from "../db/client";
import { postPhotos } from "../db/schema";
import { visibleTo, type ModeratedTable, type Viewer } from "./visibility";

/** A photo row as the kit passes it around. `position` 0 is the cover. */
export type PhotoRow = {
  key: string;
  position: number;
  width: number;
  height: number;
  bytes: number;
};

/** What a response says about a photo. */
export type PostPhotoRef = { key: string; width: number; height: number };

/** A post table whose photos the kit serves: moderation columns, `id` and `deleted_at`. */
export type PhotoPostTable = SQLiteTable &
  ModeratedTable & { id: SQLiteColumn; deletedAt: SQLiteColumn };

const isMod = (viewer: Viewer) => viewer?.role === "mod" || viewer?.role === "admin";

export function postPhotosRepo(db: Db) {
  const cols = {
    key: postPhotos.key,
    position: postPhotos.position,
    width: postPhotos.width,
    height: postPhotos.height,
    bytes: postPhotos.bytes,
  };
  return {
    /** The photos of one post, cover first. Uses `post_photos_target_idx`. */
    async forPost(targetType: string, targetId: number): Promise<PhotoRow[]> {
      return db
        .select(cols)
        .from(postPhotos)
        .where(and(eq(postPhotos.targetType, targetType), eq(postPhotos.targetId, targetId)))
        .orderBy(asc(postPhotos.position))
        .all();
    },
    /** The cover (position 0) of each post, for a feed page. At most `limits.photoPurgeBatchPosts` or a page of ids per call. */
    async coversFor(targetType: string, ids: number[]): Promise<Map<number, PostPhotoRef>> {
      if (ids.length === 0) return new Map();
      const rows = await db
        .select({
          targetId: postPhotos.targetId,
          key: postPhotos.key,
          width: postPhotos.width,
          height: postPhotos.height,
        })
        .from(postPhotos)
        .where(
          and(
            eq(postPhotos.targetType, targetType),
            inArray(postPhotos.targetId, ids),
            eq(postPhotos.position, 0),
          ),
        )
        .all();
      return new Map(
        rows.map((r) => [r.targetId, { key: r.key, width: r.width, height: r.height }]),
      );
    },
    /** The row for a key, or null. */
    async byKey(key: string) {
      const row = await db
        .select({ ...cols, targetType: postPhotos.targetType, targetId: postPhotos.targetId })
        .from(postPhotos)
        .where(eq(postPhotos.key, key))
        .get();
      return row ?? null;
    },
    /** Every key of the given posts (at most `limits.photoPurgeBatchPosts` ids per call). */
    async keysFor(targetType: string, ids: number[]): Promise<string[]> {
      if (ids.length === 0) return [];
      const rows = await db
        .select({ key: postPhotos.key })
        .from(postPhotos)
        .where(and(eq(postPhotos.targetType, targetType), inArray(postPhotos.targetId, ids)))
        .all();
      return rows.map((r) => r.key);
    },
    async deleteFor(targetType: string, ids: number[]): Promise<void> {
      if (ids.length === 0) return;
      await db
        .delete(postPhotos)
        .where(and(eq(postPhotos.targetType, targetType), inArray(postPhotos.targetId, ids)));
    },
    /** Inserts the rows of a new post. */
    async insert(targetType: string, targetId: number, rows: PhotoRow[]): Promise<void> {
      if (rows.length === 0) return;
      await db.insert(postPhotos).values(rows.map((r) => ({ ...r, targetType, targetId })));
    },
    /**
     * Makes `rows` the post's photos in one atomic batch: the old rows go, the new set (kept rows with
     * their new position, plus new ones) comes in.
     */
    async replace(targetType: string, targetId: number, rows: PhotoRow[]): Promise<void> {
      const clear = db
        .delete(postPhotos)
        .where(and(eq(postPhotos.targetType, targetType), eq(postPhotos.targetId, targetId)));
      if (rows.length === 0) {
        await clear;
        return;
      }
      await db.batch([
        clear,
        db.insert(postPhotos).values(rows.map((r) => ({ ...r, targetType, targetId }))),
      ]);
    },
    /**
     * Whether `viewer` may load photos of this post. Everyone needs the post to be visible and not
     * deleted; mods and admins see held and deleted posts too (to review a report, or after a removal
     * they may reverse). `live` is an extra condition for a post type whose finished posts leave the
     * app (resolved or expired); the post's author and mods skip it.
     */
    async postVisible(
      table: PhotoPostTable,
      id: number,
      viewer: Viewer,
      live?: SQL,
    ): Promise<boolean> {
      const liveFilter = live && viewer ? or(eq(table.authorId, viewer.id), live) : live;
      const filter = isMod(viewer)
        ? eq(table.id, id)
        : and(eq(table.id, id), isNull(table.deletedAt), visibleTo(table, viewer), liveFilter);
      const row = await db.select({ id: table.id }).from(table).where(filter).get();
      return row !== undefined;
    },
  };
}
