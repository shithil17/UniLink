import type { Db } from "../db/client";
import { limits } from "../limits";
import type { ModelStep } from "../adapters/modelStep";
import { rateLimit } from "../middleware/rateLimit";
import type { SessionUser } from "../middleware/types";
import { submitPost, type SubmitResult } from "../moderation/submit";
import type { ScreenInput } from "../moderation/screen";
import { postPhotosRepo, type PhotoRow } from "../repos/postPhotos";
import type { moderationValues } from "../moderation/screen";
import type { NewPhoto, PhotoEntry } from "./multipart";
import { deleteObjects, getObjectBytes, newPhotoKey, putObjects, type PhotoObject } from "./store";

/*
 * Photo writes for every post type. Order matters: the objects are written to R2 first, then the post
 * and photo rows go to D1; if the D1 write fails the request deletes the objects it wrote. Photos a
 * request removes are deleted from R2 only after the D1 update. Photos go through `screen()` with the
 * text, so (without Clef) a post with photos is held for a moderator.
 *
 * ceiling: a Worker killed between the R2 write and the D1 write leaves an orphan object. The key
 * prefix (`<target_type>/`) makes a later sweep possible. Revisit if the bucket size drifts from the
 * sum of `post_photos.bytes`.
 */

type Values = ReturnType<typeof moderationValues>;

export type PhotoDeps = {
  db: Db;
  bucket: R2Bucket;
  env: { SCREEN_FORCE_REVIEW?: string };
  user: Pick<SessionUser, "id" | "createdAt">;
  targetType: string;
  model?: ModelStep;
  now?: number;
};

export type UploadCapped = { ok: false; reason: "upload_cap"; retryAfterMs: number };
export type PhotoSubmitResult = SubmitResult | UploadCapped;

/**
 * Counts `count` uploads against the per-user and the global daily caps, one `rateLimit()` hit per
 * photo, before anything is written. Every hit counts, including refused ones.
 */
export async function chargeUploads(
  db: Db,
  userId: number,
  count: number,
  now: number,
): Promise<UploadCapped | null> {
  for (let i = 0; i < count; i++) {
    const mine = await rateLimit(
      db,
      `photos:user:${userId}`,
      limits.photoUploadPerUser.limit,
      limits.photoUploadPerUser.windowMs,
      now,
    );
    if (!mine.allowed) return { ok: false, reason: "upload_cap", retryAfterMs: mine.retryAfterMs };
    const all = await rateLimit(
      db,
      "photos:global",
      limits.photoUploadGlobal.limit,
      limits.photoUploadGlobal.windowMs,
      now,
    );
    if (!all.allowed) return { ok: false, reason: "upload_cap", retryAfterMs: all.retryAfterMs };
  }
  return null;
}

const toObjects = (uploadId: string, targetType: string, photos: readonly NewPhoto[]) =>
  photos.map((p) => ({ key: newPhotoKey(targetType, uploadId), photo: p }));

export type CreateArgs = {
  /** The screened text and contacts. The photos are added here. */
  input: Omit<ScreenInput, "images">;
  photos: readonly NewPhoto[];
  /** Inserts the post row with the moderation values and returns its id. */
  save: (values: Values) => Promise<number>;
  /** Removes the post row again, if its photo rows could not be written after it was inserted. */
  discard?: (id: number) => Promise<void>;
};

/**
 * Create with photos: upload caps, then `submitPost()` (may-post check, `screen()` with the photos,
 * save, audit), with the R2 write and the photo rows wrapped around the caller's `save`.
 */
export async function createWithPhotos(
  deps: PhotoDeps,
  args: CreateArgs,
): Promise<PhotoSubmitResult> {
  const now = deps.now ?? Date.now();
  const capped = await chargeUploads(deps.db, deps.user.id, args.photos.length, now);
  if (capped) return capped;

  const uploadId = crypto.randomUUID();
  const staged = toObjects(uploadId, deps.targetType, args.photos);
  return submitPost(
    deps.db,
    deps.env,
    {
      user: deps.user,
      targetType: deps.targetType,
      input: { ...args.input, images: args.photos.map((p) => p.bytes) },
      save: async (values) => {
        const objects: PhotoObject[] = staged.map((s) => ({ key: s.key, bytes: s.photo.bytes }));
        await putObjects(deps.bucket, objects);
        let id: number | null = null;
        try {
          id = await args.save(values);
          await postPhotosRepo(deps.db).insert(
            deps.targetType,
            id,
            staged.map((s, position) => rowOf(s.key, position, s.photo)),
          );
          return id;
        } catch (err) {
          await deleteObjects(
            deps.bucket,
            objects.map((o) => o.key),
          ).catch(() => undefined);
          if (id !== null) await args.discard?.(id).catch(() => undefined);
          throw err;
        }
      },
    },
    { model: deps.model, now },
  );
}

const rowOf = (key: string, position: number, p: NewPhoto): PhotoRow => ({
  key,
  position,
  width: p.width,
  height: p.height,
  bytes: p.bytes.length,
});

export type EditArgs = {
  postId: number;
  /** The photos in their final order: kept keys and new files. */
  entries: readonly PhotoEntry[];
  /** True when a screened text field changed. */
  textChanged: boolean;
  input: Omit<ScreenInput, "images">;
  /** Updates the post row with the new moderation values (the text fields, if any changed). */
  save: (values: Values) => Promise<void>;
};

export type EditResult =
  | PhotoSubmitResult
  | { ok: true; unchanged: true }
  | { ok: false; reason: "unknown_photo" };

/**
 * Edit with photos (replace, remove, reorder). Nothing changed: no work, no screening. Otherwise the
 * post is screened again with its final photos (kept ones are read back from R2), new objects are
 * written, the post and photo rows are updated, and only then are removed objects deleted from R2.
 */
export async function editWithPhotos(deps: PhotoDeps, args: EditArgs): Promise<EditResult> {
  const now = deps.now ?? Date.now();
  const repo = postPhotosRepo(deps.db);
  const current = await repo.forPost(deps.targetType, args.postId);
  const byKey = new Map(current.map((r) => [r.key, r]));

  const keptKeys = args.entries.flatMap((e) => (e.kind === "kept" ? [e.key] : []));
  if (keptKeys.some((k) => !byKey.has(k)) || new Set(keptKeys).size !== keptKeys.length) {
    return { ok: false, reason: "unknown_photo" };
  }
  const newPhotos = args.entries.flatMap((e) => (e.kind === "new" ? [e] : []));
  const sameOrder =
    newPhotos.length === 0 &&
    keptKeys.length === current.length &&
    keptKeys.every((k, i) => k === current[i].key);
  if (sameOrder && !args.textChanged) return { ok: true, unchanged: true };

  const capped = await chargeUploads(deps.db, deps.user.id, newPhotos.length, now);
  if (capped) return capped;

  const uploadId = crypto.randomUUID();
  const staged = new Map(
    toObjects(uploadId, deps.targetType, newPhotos).map((s) => [s.photo, s.key]),
  );

  const images: Uint8Array[] = [];
  for (const e of args.entries) {
    if (e.kind === "new") images.push(e.bytes);
    else {
      const bytes = await getObjectBytes(deps.bucket, e.key);
      if (!bytes) return { ok: false, reason: "unknown_photo" };
      images.push(bytes);
    }
  }

  const result = await submitPost(
    deps.db,
    deps.env,
    {
      user: deps.user,
      targetType: deps.targetType,
      input: { ...args.input, images },
      save: async (values) => {
        const objects: PhotoObject[] = [...staged].map(([photo, key]) => ({
          key,
          bytes: photo.bytes,
        }));
        await putObjects(deps.bucket, objects);
        try {
          await args.save(values);
          await repo.replace(
            deps.targetType,
            args.postId,
            args.entries.map((e, position) =>
              e.kind === "kept"
                ? { ...(byKey.get(e.key) as PhotoRow), position }
                : rowOf(staged.get(e) as string, position, e),
            ),
          );
          return args.postId;
        } catch (err) {
          await deleteObjects(
            deps.bucket,
            objects.map((o) => o.key),
          ).catch(() => undefined);
          throw err;
        }
      },
    },
    { model: deps.model, now },
  );
  if (!result.ok) return result;

  // The D1 update stands, so a failed delete only leaves an orphan; it is not an error for the user.
  const keep = new Set(keptKeys);
  await deleteObjects(
    deps.bucket,
    current.filter((r) => !keep.has(r.key)).map((r) => r.key),
  ).catch((err) =>
    console.error("photo cleanup failed", err instanceof Error ? err.name : "unknown"),
  );
  return result;
}
