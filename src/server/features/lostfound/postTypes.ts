import { lostFoundPosts } from "../../db/schema";
import type { ModeratedPostType } from "../../moderation/postTypes";
import { postPhotosRepo } from "../../repos/postPhotos";
import { announceFound } from "./announce";

/**
 * The text a mod reads in the queue: title, description and place, as the poster wrote them. The
 * verification detail is the poster's private note and is left out, and so are the contacts, so the
 * queue never shows either. (The detail is still screened, so a rule hit on it rejects the post.)
 */
const publicText = (row: Record<string, unknown>): string[] =>
  [row.title, row.description, row.place].filter(
    (v): v is string => typeof v === "string" && v !== "",
  );

export const lostFoundPostType: ModeratedPostType = {
  table: lostFoundPosts,
  screenedText: publicText,
  // Held photo posts are approved from the queue, so a mod has to see the photos there.
  photos: async (db, id) => (await postPhotosRepo(db).forPost("lost_found", id)).map((p) => p.key),
  // A held found post sends its possible-match notices when a mod approves it, not before.
  afterApprove: (db, id, opts) => announceFound(db, id, opts),
};
