import type { PushSender } from "../../adapters/push";
import type { Db } from "../../db/client";
import { limits } from "../../limits";
import { notify } from "../../notify";
import { lostFoundRepo } from "../../repos/lostFound";

type Opts = { now: number; push?: PushSender | null };

/**
 * The possible-match notice: tells the owners of open lost posts in the same category, from the match
 * window, that a found post went up. Runs once a found post is published: right after the screen passes
 * it, or when a mod approves it. A lost post, a post that is not (or no longer) live, and a post that
 * has been resolved or has expired are skipped, and so is a post that was already announced. The payload is the post id only: nobody is told who
 * else was notified, and the poster is never in the list.
 */
export async function announceFound(db: Db, postId: number, opts: Opts): Promise<void> {
  const repo = lostFoundRepo(db);
  // A mod approving a held post is not its author, so this reads as the system, not as a viewer.
  const post = await repo.findForAnnounce(postId);
  if (
    !post ||
    post.type !== "found" ||
    post.status !== "published" ||
    post.state !== "open" ||
    post.expiresAt <= opts.now
  ) {
    return;
  }
  if (!(await repo.markAnnounced(postId, opts.now))) return;
  const owners = await repo.matchOwners(post, opts.now, limits.lostFound.matchFanoutMax);
  await notify(db, owners, "lost_found_possible_match", { postId }, opts);
}
