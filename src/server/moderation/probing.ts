import type { Db } from "../db/client";
import { limits } from "../limits";
import { canPost } from "../middleware/canPost";
import { rateLimit } from "../middleware/rateLimit";
import type { SessionUser } from "../middleware/types";
import { usersRepo } from "../repos/users";

/** The rate-limit key that counts a user's automatic rejections. Clearing the flag resets it. */
export const probingKey = (userId: number) => `probe:${userId}`;

export type MayPost =
  | { ok: true }
  | { ok: false; reason: "new_account" | "cooldown"; retryAfterMs: number };

/**
 * Call before creating or editing any user-written post. Combines the new-account wait (`canPost`)
 * with the probing cooldown. The caller answers 429 with `retryAfterMs` when `ok` is false.
 */
export async function mayPost(
  db: Db,
  user: Pick<SessionUser, "id" | "createdAt">,
  now: number = Date.now(),
): Promise<MayPost> {
  const newAccount = canPost(user, now);
  if (!newAccount.ok)
    return { ok: false, reason: "new_account", retryAfterMs: newAccount.retryAfterMs };

  return probingCooldown(db, user, now);
}

/**
 * The probing cooldown alone, without the new-account wait. `mayPost` ends with it; chat, which new
 * accounts may use at once, calls it directly.
 */
export async function probingCooldown(
  db: Db,
  user: Pick<SessionUser, "id">,
  now: number = Date.now(),
): Promise<{ ok: true } | { ok: false; reason: "cooldown"; retryAfterMs: number }> {
  const state = await usersRepo(db).probingState(user.id);
  const until = state?.postingBlockedUntil ?? 0;
  return until > now ? { ok: false, reason: "cooldown", retryAfterMs: until - now } : { ok: true };
}

/**
 * Call when the screen rejects a user's post (not when a mod does). Counts the rejection through
 * `rateLimit()`; the third in an hour starts the posting cooldown and flags the user for the mod panel.
 * Returns true when this rejection triggered the cooldown.
 *
 * ceiling: the count is a fixed window, so rejections split across a window boundary do not add up.
 * Revisit if probing slips through that gap.
 */
export async function recordRejection(
  db: Db,
  userId: number,
  now: number = Date.now(),
): Promise<boolean> {
  const { rejections, windowMs, cooldownMs } = limits.probing;
  const hit = await rateLimit(db, probingKey(userId), rejections, windowMs, now);
  if (hit.count < rejections) return false;
  await usersRepo(db).blockPosting(userId, now + cooldownMs, now);
  return true;
}
