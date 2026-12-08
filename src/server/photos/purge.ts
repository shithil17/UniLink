import type { SQL } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { Db } from "../db/client";
import { limits } from "../limits";
import { deleteRowsById, dueIds } from "../repos/postKit";
import { postPhotosRepo } from "../repos/postPhotos";
import { deleteObjects } from "./store";

/**
 * The purge step for a post type with photos, for its cron job. It picks the due posts with the kit's
 * `purgeRule()` (at most `limits.photoPurgeBatchPosts`, so the keys fit one batched R2 delete), deletes
 * their R2 objects, and only then deletes the photo rows and the post rows. If the object delete
 * throws, every row is still there and the next run retries; the leftover posts go on the next run.
 * Returns how many posts were removed.
 */
export async function purgeDueWithPhotos(
  db: Db,
  bucket: R2Bucket,
  table: SQLiteTable & { id: SQLiteColumn },
  targetType: string,
  windowPassed: SQL,
): Promise<number> {
  const ids = await dueIds(db, table, targetType, windowPassed, limits.photoPurgeBatchPosts);
  if (ids.length === 0) return 0;
  const photos = postPhotosRepo(db);
  await deleteObjects(bucket, await photos.keysFor(targetType, ids));
  await photos.deleteFor(targetType, ids);
  await deleteRowsById(db, table, ids);
  return ids.length;
}
