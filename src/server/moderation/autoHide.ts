import { auditActions } from "../../shared/auditActions";
import type { PushSender } from "../adapters/push";
import { audit } from "../audit";
import type { Db } from "../db/client";
import { limits } from "../limits";
import { notify } from "../notify";
import { moderatedPostsRepo } from "../repos/moderatedPosts";
import { reportsRepo } from "../repos/reports";
import { moderatedPostTypes, postTypeOf, type ModeratedPostTypes } from "./postTypes";

/**
 * Review on report. After a report is filed, once `limits.autoHide.reportThreshold` different users
 * have an open report on a moderated post, the post is hidden: moved to `pending_review` in one
 * guarded UPDATE (so `visibleTo()` shows it only to its author and mods), logged as an automatic
 * `system` action, and its author is told. A mod then approves it (reports close) or removes it.
 * Targets that are not moderated posts (a user, say) are left alone. Returns whether this call hid it.
 */
export async function autoHideIfReported(
  db: Db,
  target: { type: string; id: number },
  opts: { postTypes?: ModeratedPostTypes; push?: PushSender | null; now?: number } = {},
): Promise<boolean> {
  const type = postTypeOf(opts.postTypes ?? moderatedPostTypes, target.type);
  if (!type) return false;
  const now = opts.now ?? Date.now();

  const reporters = await reportsRepo(db).countOpenReporters(target.type, String(target.id));
  if (reporters < limits.autoHide.reportThreshold) return false;

  const repo = moderatedPostsRepo(db, type.table);
  const before = await repo.find(target.id);
  if (!before || before.deletedAt !== null || !(await repo.hide(target.id))) return false;

  await audit(
    db,
    {
      actor: "system",
      action: auditActions.autoHidePost,
      targetType: target.type,
      targetId: target.id,
      before: { status: before.status },
      reason: `${reporters} different users reported it`,
    },
    now,
  );
  await notify(
    db,
    [before.authorId],
    "post_hidden",
    { targetType: target.type, targetId: target.id },
    { now, push: opts.push },
  );
  return true;
}
