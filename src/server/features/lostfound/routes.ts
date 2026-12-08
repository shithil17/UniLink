import { Hono, type Context } from "hono";
import { createFactory } from "hono/factory";
import type { z } from "zod";
import { addDays, dhakaToday } from "../../../shared/calendar";
import {
  lostFoundFeedQuery,
  lostFoundInput,
  type LostFoundInput,
  type lostFoundFeedPage,
  type lostFoundMinePage,
} from "../../../shared/schemas/lostFound";
import { pageQuery } from "../../../shared/schemas/common";
import type { ModelStep } from "../../adapters/modelStep";
import { pushSenderFromEnv } from "../../adapters/push";
import { getDb } from "../../db/client";
import { lostFoundPosts } from "../../db/schema";
import { limits } from "../../limits";
import { requireUser } from "../../middleware/auth";
import { rateLimit, rateLimitedResponse } from "../../middleware/rateLimit";
import type { AppEnv, SessionUser } from "../../middleware/types";
import { askModerator } from "../../moderation/appeal";
import { pageParams, toPage } from "../../paging";
import { parsePhotoForm, type PhotoEntry } from "../../photos/multipart";
import { createWithPhotos, editWithPhotos, type PhotoDeps } from "../../photos/submit";
import { renewExpiry, expiresAtFor } from "../../postExpiry";
import { lostFoundRepo, type LostFoundFields, type LostFoundRow } from "../../repos/lostFound";
import { postPhotosRepo } from "../../repos/postPhotos";
import { validateQuery } from "../../validate";
import { authorDeleteHandlers, contactRevealHandlers } from "../postKit/routes";
import { announceFound } from "./announce";
import { isLiveFor, toDetail, toMine, toSummary } from "./view";

export const LOST_FOUND = "lost_found";

const factory = createFactory<AppEnv>();
const user = (c: Context<AppEnv>): SessionUser => c.get("user") as SessionUser;
const notFound = (c: Context) => c.json({ error: "not_found" }, 404);

function paramId(c: Context): number | null {
  const n = Number(c.req.param("id"));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const badCursor = (c: Context) =>
  c.json({ error: "invalid_request", message: "That page cursor is not valid." }, 400);

/** The 429 for a post that may not be made yet, or an upload cap that is used up. */
function blocked(
  c: Context,
  b: { reason: "new_account" | "cooldown" | "upload_cap"; retryAfterMs: number },
) {
  c.header("Retry-After", String(Math.ceil(b.retryAfterMs / 1000)));
  const message =
    b.reason === "new_account"
      ? "New accounts can post after their first day. Try again later."
      : b.reason === "upload_cap"
        ? "You've added a lot of photos today. Try again later."
        : "You can post again shortly. Try again later.";
  return c.json({ error: b.reason, message }, 429);
}

/** The date must be a real Asia/Dhaka day: not in the future, not older than the cap. */
function dateProblem(date: string, now: number): string | null {
  const today = dhakaToday(now);
  if (date > today) return "The date can't be in the future.";
  if (date < addDays(today, -limits.lostFound.dateMaxAgeDays)) {
    return `The date can be at most ${limits.lostFound.dateMaxAgeDays} days ago.`;
  }
  return null;
}

/**
 * The text the screen reads. The verification detail is private to the poster but it is user-written,
 * so the rules (student IDs, card numbers, links) run over it too, like the model; it never leaves the
 * post except to its poster.
 */
const screenedTexts = (
  f: Pick<LostFoundInput, "title" | "description" | "place"> & {
    verificationDetail?: string | undefined;
  },
) => [f.title, f.description, f.place, ...(f.verificationDetail ? [f.verificationDetail] : [])];

const fieldsOf = (body: LostFoundInput): LostFoundFields => ({
  type: body.type,
  title: body.title,
  category: body.category,
  description: body.description,
  place: body.place,
  date: body.date,
  contacts: body.contacts,
  verificationDetail:
    body.type === "found" && body.verificationDetail ? body.verificationDetail : null,
});

/**
 * "ID or card" posts with photos always go to a moderator, whatever the model says: they must check
 * that no number is readable. It rides the screen's force-review switch, so the rules still run first
 * (a number in the text is still rejected) and the audit row says the post was held.
 */
const needsHold = (category: string, photoCount: number) =>
  category === "id_or_card" && photoCount > 0;

const envFor = (env: Env, hold: boolean): { SCREEN_FORCE_REVIEW?: string } =>
  hold ? { SCREEN_FORCE_REVIEW: "1" } : env;

/**
 * Lost and found, mounted at /api/lostfound. Posts are user-written: create and edit are multipart
 * (the fields as JSON plus up to 3 WebP photos), screened by `screen()`, and shown only through
 * `visibleTo()`. Other students get contacts from the kit's contact endpoint; the poster's own detail carries theirs (to prefill the
 * edit form), and the verification detail goes only to its poster.
 */
export function lostFoundRoutesFor(deps: { model?: ModelStep } = {}) {
  const photoDeps = (c: Context<AppEnv>, hold: boolean, now: number): PhotoDeps => ({
    db: getDb(c.env.DB),
    bucket: c.env.POST_PHOTOS,
    env: envFor(c.env, hold),
    user: user(c),
    targetType: LOST_FOUND,
    model: deps.model,
    now,
  });

  /** 404 for a post a non-owner may not see because it is resolved or expired (the contact endpoint's guard). */
  const liveGuard = factory.createMiddleware(async (c, next) => {
    const id = paramId(c);
    if (id === null) return notFound(c);
    const me = user(c);
    const row = await lostFoundRepo(getDb(c.env.DB)).findVisible(id, me);
    if (!row || !isLiveFor(row, me, Date.now())) return notFound(c);
    await next();
  });

  /** The post, with its photos and (for its poster) the verification detail and contacts. */
  async function detailOf(c: Context<AppEnv>, row: LostFoundRow) {
    const db = getDb(c.env.DB);
    const mine = row.authorId === user(c).id;
    const photos = await postPhotosRepo(db).forPost(LOST_FOUND, row.id);
    const repo = lostFoundRepo(db);
    const owner = mine
      ? {
          verificationDetail: await repo.verificationOf(row.id, row.authorId),
          contacts: await repo.contactsOfAuthor(row.id, row.authorId),
        }
      : null;
    return toDetail(
      row,
      photos.map(({ key, width, height }) => ({ key, width, height })),
      owner,
    );
  }

  return (
    new Hono<AppEnv>()
      .use(requireUser)

      // ---- feed and my posts (before "/:id", so "mine" is never read as an id)
      .get("/", validateQuery(lostFoundFeedQuery), async (c) => {
        const { cursor, limit, ...filters } = c.req.valid("query");
        const params = pageParams({ cursor, limit }, limits.lostFound.page);
        if (!params) return badCursor(c);
        const db = getDb(c.env.DB);
        const rows = await lostFoundRepo(db).feed(
          user(c),
          filters,
          Date.now(),
          params.size + 1,
          params.cursor,
        );
        const page = toPage(rows, params.size);
        const covers = await postPhotosRepo(db).coversFor(
          LOST_FOUND,
          page.items.map((r) => r.id),
        );
        return c.json({
          items: page.items.map((r) => toSummary(r, covers.get(r.id) ?? null)),
          nextCursor: page.nextCursor,
        } satisfies z.infer<typeof lostFoundFeedPage>);
      })
      .get("/mine", validateQuery(pageQuery), async (c) => {
        const { cursor, limit } = c.req.valid("query");
        const params = pageParams({ cursor, limit }, limits.lostFound.page);
        if (!params) return badCursor(c);
        const db = getDb(c.env.DB);
        const rows = await lostFoundRepo(db).listMine(user(c).id, params.size + 1, params.cursor);
        const page = toPage(rows, params.size);
        const covers = await postPhotosRepo(db).coversFor(
          LOST_FOUND,
          page.items.map((r) => r.id),
        );
        return c.json({
          items: page.items.map((r) => toMine(r, covers.get(r.id) ?? null)),
          nextCursor: page.nextCursor,
        } satisfies z.infer<typeof lostFoundMinePage>);
      })

      // ---- create
      .post("/", async (c) => {
        const me = user(c);
        const form = await parsePhotoForm(c.req.raw, { allowKept: false });
        if (!form.ok) return c.json(form, form.status);
        const parsed = lostFoundInput.safeParse(form.data);
        if (!parsed.success) {
          return c.json(
            {
              error: "invalid_request",
              message: parsed.error.issues[0]?.message ?? "Invalid post.",
            },
            400,
          );
        }
        const body = parsed.data;
        const now = Date.now();
        const problem = dateProblem(body.date, now);
        if (problem) return c.json({ error: "invalid_date", message: problem }, 400);

        const db = getDb(c.env.DB);
        const hit = await rateLimit(
          db,
          `lostfound:create:${me.id}`,
          limits.lostFound.create.limit,
          limits.lostFound.create.windowMs,
          now,
        );
        if (!hit.allowed) return rateLimitedResponse(c, hit);

        const photos = form.entries.flatMap((e) => (e.kind === "new" ? [e] : []));
        const repo = lostFoundRepo(db);
        const fields = fieldsOf(body);
        const result = await createWithPhotos(
          photoDeps(c, needsHold(body.category, photos.length), now),
          {
            input: { texts: screenedTexts(body), contacts: body.contacts },
            photos,
            save: (moderation) =>
              repo.insert(
                me.id,
                fields,
                moderation,
                now,
                expiresAtFor(limits.lostFound.expiry, now),
              ),
            discard: (id) => repo.discard(id),
          },
        );
        if (!result.ok) return blocked(c, result);
        if (result.outcome.status === "published" && body.type === "found") {
          await announceFound(db, result.id, { now, push: pushSenderFromEnv(c.env) });
        }
        const created = await repo.findOwn(result.id, me.id);
        return created ? c.json(await detailOf(c, created), 201) : notFound(c);
      })

      // ---- one post
      .get("/:id", async (c) => {
        const id = paramId(c);
        if (id === null) return notFound(c);
        const me = user(c);
        const row = await lostFoundRepo(getDb(c.env.DB)).findVisible(id, me);
        if (!row || !isLiveFor(row, me, Date.now())) return notFound(c);
        return c.json(await detailOf(c, row));
      })

      // ---- edit: screened again
      .patch("/:id", async (c) => {
        const id = paramId(c);
        if (id === null) return notFound(c);
        const me = user(c);
        const form = await parsePhotoForm(c.req.raw, { allowKept: true });
        if (!form.ok) return c.json(form, form.status);
        const parsed = lostFoundInput.safeParse(form.data);
        if (!parsed.success) {
          return c.json(
            {
              error: "invalid_request",
              message: parsed.error.issues[0]?.message ?? "Invalid post.",
            },
            400,
          );
        }
        const body = parsed.data;
        const now = Date.now();
        const db = getDb(c.env.DB);
        const repo = lostFoundRepo(db);

        const post = await repo.findOwn(id, me.id);
        if (!post) return notFound(c);
        if (post.state !== "open" || post.expiresAt <= now) {
          return c.json(
            { error: "closed", message: "This post is closed. Post a new one instead." },
            409,
          );
        }
        if (body.type !== post.type) {
          return c.json(
            { error: "type_locked", message: "A post can't change between lost and found." },
            400,
          );
        }
        const problem = dateProblem(body.date, now);
        if (problem && body.date !== post.date) {
          return c.json({ error: "invalid_date", message: problem }, 400);
        }

        const hit = await rateLimit(
          db,
          `lostfound:change:${me.id}`,
          limits.lostFound.change.limit,
          limits.lostFound.change.windowMs,
          now,
        );
        if (!hit.allowed) return rateLimitedResponse(c, hit);

        const fields = fieldsOf(body);
        const before = await repo.verificationOf(id, me.id);
        const textChanged =
          post.title !== fields.title ||
          post.description !== fields.description ||
          post.place !== fields.place ||
          post.category !== fields.category ||
          (before ?? null) !== fields.verificationDetail;
        const entries: PhotoEntry[] = form.entries;

        const result = await editWithPhotos(
          photoDeps(c, needsHold(body.category, entries.length), now),
          {
            postId: id,
            entries,
            textChanged,
            input: { texts: screenedTexts(body), contacts: body.contacts },
            save: async (moderation) => {
              if (!(await repo.update(id, me.id, fields, moderation, now))) {
                throw new Error("lost_found edit lost a race");
              }
            },
          },
        );
        if (!result.ok) {
          if ("reason" in result && result.reason === "unknown_photo") {
            return c.json(
              {
                error: "invalid_photo",
                field: "photos",
                message: "A photo is missing. Reload and try again.",
              },
              400,
            );
          }
          return blocked(c, result as Parameters<typeof blocked>[1]);
        }
        if ("unchanged" in result) await repo.updateUnscreened(id, me.id, fields, now);
        else if (
          result.outcome.status === "published" &&
          post.status !== "published" &&
          post.type === "found"
        ) {
          await announceFound(db, id, { now, push: pushSenderFromEnv(c.env) });
        }
        const updated = await repo.findOwn(id, me.id);
        return updated ? c.json(await detailOf(c, updated)) : notFound(c);
      })

      // ---- resolve and renew
      .post("/:id/resolve", async (c) => {
        const id = paramId(c);
        if (id === null) return notFound(c);
        const me = user(c);
        const db = getDb(c.env.DB);
        const now = Date.now();
        const hit = await rateLimit(
          db,
          `lostfound:change:${me.id}`,
          limits.lostFound.change.limit,
          limits.lostFound.change.windowMs,
          now,
        );
        if (!hit.allowed) return rateLimitedResponse(c, hit);
        const repo = lostFoundRepo(db);
        if (!(await repo.findOwn(id, me.id))) return notFound(c);
        if (!(await repo.resolve(id, me.id, now))) {
          return c.json({ error: "not_open", message: "This post is already closed." }, 409);
        }
        return c.json({ ok: true });
      })
      .post("/:id/renew", async (c) => {
        const id = paramId(c);
        if (id === null) return notFound(c);
        const me = user(c);
        const db = getDb(c.env.DB);
        const now = Date.now();
        const hit = await rateLimit(
          db,
          `lostfound:change:${me.id}`,
          limits.lostFound.change.limit,
          limits.lostFound.change.windowMs,
          now,
        );
        if (!hit.allowed) return rateLimitedResponse(c, hit);
        const repo = lostFoundRepo(db);
        const post = await repo.findOwn(id, me.id);
        if (!post) return notFound(c);
        const renewed =
          post.state === "open"
            ? renewExpiry(limits.lostFound.expiry, post, now)
            : ({ ok: false, reason: "expired" } as const);
        if (!renewed.ok) {
          return c.json(
            {
              error: renewed.reason,
              message:
                renewed.reason === "renewal_limit"
                  ? "You've already renewed this post once."
                  : "This post is closed. Post a new one instead.",
            },
            409,
          );
        }
        if (!(await repo.renew(id, me.id, post, renewed, now))) {
          return c.json({ error: "not_open", message: "This post can't be renewed." }, 409);
        }
        return c.json({ ok: true, expiresAt: renewed.expiresAt, renewals: renewed.renewals });
      })

      // ---- "Ask a moderator to look" on a rejected post
      .post("/:id/resubmit", async (c) => {
        const id = paramId(c);
        if (id === null) return notFound(c);
        const result = await askModerator(getDb(c.env.DB), {
          userId: user(c).id,
          targetType: LOST_FOUND,
          targetId: id,
        });
        if (result.ok) return c.json({ ok: true });
        if (result.reason === "rate_limited") {
          c.header("Retry-After", String(Math.ceil(result.retryAfterMs / 1000)));
          return c.json(
            { error: "rate_limited", message: "Too many requests. Try again later." },
            429,
          );
        }
        if (result.reason === "not_rejected") {
          return c.json(
            { error: "not_rejected", message: "Only a rejected post can be sent." },
            409,
          );
        }
        return notFound(c);
      })

      // ---- the shared kit: contact reveal and author delete
      .get("/:id/contact", liveGuard, ...contactRevealHandlers(lostFoundPosts))
      .delete("/:id", ...authorDeleteHandlers(LOST_FOUND))
  );
}

export const lostFoundRoutes = lostFoundRoutesFor();
