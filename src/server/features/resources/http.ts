import type { Context } from "hono";
import type { AppEnv, SessionUser } from "../../middleware/types";
import type { MayPost } from "../../moderation/probing";

// These small helpers keep separate resource route files speaking the same API language. In
// particular, `notFound` intentionally makes a missing file/share look like an unauthorized one,
// and `sessionUser` always reads identity from the signed-in session rather than the request body.
// Small helpers the resource routers share, so a 404 or a refused post reads the same everywhere.

export const sessionUser = (c: Context<AppEnv>): SessionUser => c.get("user") as SessionUser;

/** The one answer for something missing or not the caller's: it never says which. */
export const notFound = (c: Context) => c.json({ error: "not_found" }, 404);

/** A positive integer route param, or null. */
export function paramId(c: Context, name = "id"): number | null {
  const n = Number(c.req.param(name));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export const noText: never[] = [];

/** The 429 for a post that may not be made yet: a new account, or the probing cooldown. */
export function postBlocked(c: Context, blocked: Extract<MayPost, { ok: false }>) {
  c.header("Retry-After", String(Math.ceil(blocked.retryAfterMs / 1000)));
  return c.json(
    {
      error: blocked.reason,
      message:
        blocked.reason === "new_account"
          ? "New accounts can post after their first day. Try again later."
          : "You can post again shortly. Try again later.",
    },
    429,
  );
}

/** The 503 when the file store is missing or failing. Nothing was changed. */
export const storageUnavailable = (c: Context) =>
  c.json(
    {
      error: "storage_unavailable",
      message: "File storage isn't available right now. Try again in a few minutes.",
    },
    503,
  );
