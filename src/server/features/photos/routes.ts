import { Hono } from "hono";
import { getDb } from "../../db/client";
import { limits } from "../../limits";
import { requireUser } from "../../middleware/auth";
import type { AppEnv, SessionUser } from "../../middleware/types";
import {
  photoLiveness,
  photoTargetOf,
  photoTargets,
  type PhotoLiveness,
  type PhotoTargets,
} from "../../photos/targets";
import { postPhotosRepo } from "../../repos/postPhotos";

/**
 * `GET /api/photos/:key`: streams one stored photo. The key's row names the post, and the post's own
 * visibility decides (`visibleTo()` plus not deleted, plus the type's liveness rule such as "open and unexpired" for everyone but its author, with mods and admins seeing held and deleted
 * posts). Hidden, pending, deleted, unknown and missing are all the same 404. A key never gets new
 * content, so the browser may keep it for a long time.
 *
 * ceiling: every uncached photo is one Worker request against the 100,000/day free limit, and feeds
 * load full-size covers (no thumbnails). Revisit if photo requests pass about 30% of daily requests or
 * users report heavy data use.
 */
export const photoRoutesFor = (targets: PhotoTargets, liveness: PhotoLiveness = photoLiveness) =>
  new Hono<AppEnv>().use(requireUser).get("/:key{.+}", async (c) => {
    const user = c.get("user") as SessionUser;
    const notFound = () => c.json({ error: "not_found" }, 404);
    const db = getDb(c.env.DB);
    const row = await postPhotosRepo(db).byKey(c.req.param("key"));
    const table = row && photoTargetOf(targets, row.targetType);
    if (!row || !table) return notFound();
    const live = Object.hasOwn(liveness, row.targetType)
      ? liveness[row.targetType](Date.now())
      : undefined;
    if (!(await postPhotosRepo(db).postVisible(table, row.targetId, user, live))) return notFound();

    const object = await c.env.POST_PHOTOS.get(row.key);
    if (!object) return notFound();
    return c.body(object.body, 200, {
      "Content-Type": "image/webp",
      "Content-Length": String(object.size),
      "Cache-Control": `private, max-age=${limits.photoCacheMaxAgeSeconds}, immutable`,
      "X-Content-Type-Options": "nosniff",
    });
  });

export const photoRoutes = photoRoutesFor(photoTargets);
