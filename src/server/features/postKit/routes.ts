import { createFactory } from "hono/factory";
import type { Context } from "hono";
import type { SoftDeleteTargets } from "../../softDelete";
import { z } from "zod";
import type { contacts } from "../../../shared/schemas/common";
import { getDb } from "../../db/client";
import { limits } from "../../limits";
import { requireUser } from "../../middleware/auth";
import { rateLimitBy } from "../../middleware/rateLimit";
import type { AppEnv, SessionUser } from "../../middleware/types";
import { contactsOf, type ContactTable } from "../../repos/postKit";
import { softDeleteRepo } from "../../repos/softDelete";
import { softDelete, softDeleteTargets } from "../../softDelete";

/*
 * The two endpoint patterns every post type mounts on its own router:
 *
 *   router.get("/:id/contact", ...contactRevealHandlers(table));
 *   router.delete("/:id", ...authorDeleteHandlers("lost_found"));
 *
 * Both need a signed-in user. A post that is missing, hidden from the caller or not theirs to delete is
 * a plain 404, so neither endpoint tells a caller whether a hidden post exists.
 */

/** The audit reason an author's own delete is written with. `reverse()` refuses these. */
export const AUTHOR_DELETE_REASON = "author";

const factory = createFactory<AppEnv>();

const notFound = (c: Context) => c.json({ error: "not_found" }, 404);

function paramId(c: Context): number | null {
  const parsed = z.coerce.number().int().positive().safeParse(c.req.param("id"));
  return parsed.success ? parsed.data : null;
}

/**
 * `GET /:id/contact`: the post's contacts, only through this endpoint and never in a feed. Login
 * required and rate-limited per user, then the post must be visible to the caller (`visibleTo()`).
 */
export function contactRevealHandlers(table: ContactTable) {
  return factory.createHandlers(
    requireUser,
    rateLimitBy(
      (c) => `contact:user:${(c.get("user") as SessionUser).id}`,
      limits.contactReveal.limit,
      limits.contactReveal.windowMs,
    ),
    async (c) => {
      const user = c.get("user") as SessionUser;
      const id = paramId(c);
      if (id === null) return notFound(c);
      const found = await contactsOf(getDb(c.env.DB), table, id, user);
      if (!found) return notFound(c);
      return c.json(found satisfies z.infer<typeof contacts>);
    },
  );
}

/**
 * `DELETE /:id`: the author removes their own post. It is `softDelete()` with the author as actor and
 * reason `author`, so the post vanishes for everyone at once and the audit row is written; the type's
 * cron job removes the row after `limits.authorDeletePurgeMs`. Anyone else, and an already-deleted
 * post, gets 404.
 */
export function authorDeleteHandlers(
  targetType: string,
  targets: SoftDeleteTargets = softDeleteTargets,
  // Runs after the delete stands (for the chat's live "removed" event). It must not throw.
  after?: (c: Context<AppEnv>, id: number) => Promise<void>,
) {
  return factory.createHandlers(requireUser, async (c) => {
    const user = c.get("user") as SessionUser;
    const id = paramId(c);
    const table = targets[targetType];
    if (id === null || !table) return notFound(c);
    const db = getDb(c.env.DB);
    if ((await softDeleteRepo(db, table).authorOf(id)) !== user.id) return notFound(c);
    const result = await softDelete(
      db,
      { actor: user.id, targetType, targetId: id, reason: AUTHOR_DELETE_REASON },
      { targets },
    );
    if (!result.ok) return notFound(c);
    await after?.(c, id);
    return c.json({ ok: true });
  });
}
