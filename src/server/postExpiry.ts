/**
 * Expiry and renewal for a post type. A type states its rule once in `limits.ts` (how long a post
 * lives and how many times it can be renewed) and every create and renew goes through here, so the
 * rule is never re-derived per route. Instants are UTC epoch ms; a lifetime is a plain span, so no
 * local-day maths is involved.
 */
export type ExpiryRule = {
  /** How long a post lives from creation, and how long each renewal adds. */
  lifetimeMs: number;
  /** How many times the author can renew. 0 means never. */
  maxRenewals: number;
};

/** The `expires_at` of a post created at `now`. */
export function expiresAtFor(rule: ExpiryRule, now: number): number {
  return now + rule.lifetimeMs;
}

export type RenewResult =
  | { ok: true; expiresAt: number; renewals: number }
  | { ok: false; reason: "expired" | "renewal_limit" };

/**
 * The new expiry for a renewal. An expired post has left the feed and is not brought back (the author
 * posts again), and a post past its renewal count is refused. A renewal extends from the current
 * expiry, so renewing early loses no days.
 */
export function renewExpiry(
  rule: ExpiryRule,
  post: { expiresAt: number; renewals: number },
  now: number,
): RenewResult {
  if (post.expiresAt <= now) return { ok: false, reason: "expired" };
  if (post.renewals >= rule.maxRenewals) return { ok: false, reason: "renewal_limit" };
  return { ok: true, expiresAt: post.expiresAt + rule.lifetimeMs, renewals: post.renewals + 1 };
}
