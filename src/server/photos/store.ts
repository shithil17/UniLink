import { limits } from "../limits";

/** Where a photo is stored: `<target_type>/<upload id>/<random>.webp`. The prefix makes an orphan sweep possible. */
export function newPhotoKey(targetType: string, uploadId: string): string {
  return `${targetType}/${uploadId}/${crypto.randomUUID().replaceAll("-", "")}.webp`;
}

/** The shape every key made by `newPhotoKey` has. A kept key from a client must match it before it is looked up. */
export const PHOTO_KEY_PATTERN = /^[a-z][a-z0-9_]*\/[0-9a-f-]{36}\/[0-9a-f]{32}\.webp$/;

export type PhotoObject = { key: string; bytes: Uint8Array };

/** Deletes objects in R2 batches of at most 1,000 keys (R2's `delete()` limit). */
export async function deleteObjects(bucket: R2Bucket, keys: readonly string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += limits.r2DeleteBatch) {
    await bucket.delete(keys.slice(i, i + limits.r2DeleteBatch));
  }
}

/**
 * Writes the objects. If one write fails, the ones already written are deleted and the error is
 * rethrown, so a failed request leaves nothing behind.
 */
export async function putObjects(bucket: R2Bucket, objects: readonly PhotoObject[]): Promise<void> {
  const written: string[] = [];
  try {
    for (const { key, bytes } of objects) {
      await bucket.put(key, bytes, { httpMetadata: { contentType: "image/webp" } });
      written.push(key);
    }
  } catch (err) {
    await deleteObjects(bucket, written).catch(() => undefined);
    throw err;
  }
}

/** The bytes of a stored photo, or null when the object is missing. */
export async function getObjectBytes(bucket: R2Bucket, key: string): Promise<Uint8Array | null> {
  const object = await bucket.get(key);
  return object ? new Uint8Array(await object.arrayBuffer()) : null;
}
