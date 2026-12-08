import { and, eq, gt, type SQL } from "drizzle-orm";
import { lostFoundPosts } from "../db/schema";
import type { PhotoPostTable } from "../repos/postPhotos";

/** The post tables whose photos `GET /api/photos/:key` serves, keyed by `post_photos.target_type`. */
export type PhotoTargets = Readonly<Record<string, PhotoPostTable>>;

/**
 * Every post type with photos, keyed by the target type (the same key as the moderation and
 * soft-delete registries). A type adds one line here when it ships: its table needs `id`, `author_id`,
 * the shared moderation columns and `deleted_at`. The serving endpoint then applies the type's
 * visibility with no other change.
 */
export const photoTargets: PhotoTargets = { lost_found: lostFoundPosts };

/** The registered table for a key from the database. Own keys only. */
export function photoTargetOf(targets: PhotoTargets, key: string): PhotoPostTable | undefined {
  return Object.hasOwn(targets, key) ? targets[key] : undefined;
}

/**
 * Extra "still live" condition per target type, for types whose resolved or expired posts leave the app
 * (their detail is a 404 for other students, so their photos are too). The author and mods skip it.
 */
export type PhotoLiveness = Readonly<Record<string, (now: number) => SQL | undefined>>;

export const photoLiveness: PhotoLiveness = {
  lost_found: (now) => and(eq(lostFoundPosts.state, "open"), gt(lostFoundPosts.expiresAt, now)),
};
