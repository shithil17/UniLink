import { Hono, type Context } from "hono";
import type { z } from "zod";
import { pageQuery } from "../../../shared/schemas/common";
import {
  recipientSelection,
  resourceShareInput,
  studentSearchQuery,
  type batchSummary,
  type recipientPreview,
  type resourceSharePage,
  type resourceShareView,
  type studentSearchResult,
} from "../../../shared/schemas/resources";
import { pushSenderFromEnv } from "../../adapters/push";
import { getDb, type Db } from "../../db/client";
import { limits } from "../../limits";
import { requireUser } from "../../middleware/auth";
import { rateLimit, rateLimitedResponse } from "../../middleware/rateLimit";
import type { AppEnv, SessionUser } from "../../middleware/types";
import { submitPost } from "../../moderation/submit";
import { notify } from "../../notify";
import { pageParams, toPage } from "../../paging";
import { resourceFilesRepo } from "../../repos/resourceFiles";
import { resourceSharesRepo, ShareNotSaved } from "../../repos/resourceShares";
import { validateJson, validateQuery } from "../../validate";
import { announceShare } from "./announce";
import { noText, notFound, paramId, postBlocked, sessionUser } from "./http";
import { filesOf, toReceivedShareView, toSentShareView } from "./view";

type ShareView = z.infer<typeof resourceShareView>;

// Direct shares are separate from answers to an existing request: the sender chooses recipients,
// while each recipient receives a private copy of the activity in their inbox. This router resolves
// the recipient selection, creates a moderated share, and exposes only the sender's or one recipient's
// view of its history. The file bytes themselves are handled by `files.ts`.
async function sentView(db: Db, shareId: number, me: SessionUser, now: number) {
  const share = await resourceSharesRepo(db).findSent(shareId, me.id);
  if (!share) return null;
  const files = await resourceFilesRepo(db).listForShares([share.id]);
  return toSentShareView(share, files, now);
}

/** Counts one action against the shared receipt/withdraw limit. Null when allowed. */
async function actionLimit(c: Context<AppEnv>, db: Db, me: SessionUser, now: number) {
  const hit = await rateLimit(
    db,
    `resource:share-action:${me.id}`,
    limits.resourceShares.actions.limit,
    limits.resourceShares.actions.windowMs,
    now,
  );
  return hit.allowed ? null : rateLimitedResponse(c, hit);
}

const recipientsChanged = (c: Context, message: string, extra: Record<string, unknown> = {}) =>
  c.json({ error: "recipients_changed", message, ...extra }, 409);

/**
 * Direct shares: a Drive or Docs link, or uploaded files, sent straight to students picked by
 * username or by batch. The note is screened like any post. Each recipient has their own row; a
 * recipient never learns who else got it, and the sender only sees counts. Search returns usernames
 * only, never a student ID, name, email or admission year.
 */
export const shareRoutes = new Hono<AppEnv>()
  .use(requireUser)
  // Search is intentionally by public username prefix only; this is the privacy boundary for the
  // recipient picker, so it does not become a student directory exposing IDs or private profile data.
  .get("/students", validateQuery(studentSearchQuery), async (c) => {
    const me = sessionUser(c);
    const db = getDb(c.env.DB);
    const hit = await rateLimit(
      db,
      `resource:student-search:${me.id}`,
      limits.studentSearch.rate.limit,
      limits.studentSearch.rate.windowMs,
    );
    if (!hit.allowed) return rateLimitedResponse(c, hit);
    const prefix = c.req.valid("query").q.toLowerCase();
    const names = await resourceSharesRepo(db).searchUsernames(
      prefix,
      me.id,
      limits.studentSearch.results,
    );
    return c.json({
      items: names.map((username) => ({ username })),
    } satisfies z.infer<typeof studentSearchResult>);
  })
  // A batch is the admission-year cohort already represented in the account record. Return a count
  // only so the sender can choose the cohort without learning its membership list.
  .get("/batches/:year", async (c) => {
    const year = Number(c.req.param("year"));
    if (!Number.isInteger(year) || year < 0 || year > 99) return notFound(c);
    const me = sessionUser(c);
    const db = getDb(c.env.DB);
    const hit = await rateLimit(
      db,
      `resource:student-search:${me.id}`,
      limits.studentSearch.rate.limit,
      limits.studentSearch.rate.windowMs,
    );
    if (!hit.allowed) return rateLimitedResponse(c, hit);
    const count = await resourceSharesRepo(db).countBatch(year, me.id);
    return c.json({ year, count } satisfies z.infer<typeof batchSummary>);
  })
  // The final count the sender reviews before sending: named students and the batch, deduplicated,
  // without the sender and banned users. Never lists the batch's members.
  .post("/shares/preview", validateJson(recipientSelection), async (c) => {
    const me = sessionUser(c);
    const body = c.req.valid("json");
    const db = getDb(c.env.DB);
    const hit = await rateLimit(
      db,
      `resource:student-search:${me.id}`,
      limits.studentSearch.rate.limit,
      limits.studentSearch.rate.windowMs,
    );
    if (!hit.allowed) return rateLimitedResponse(c, hit);
    if (body.usernames.includes(me.username)) {
      return c.json({ error: "self_recipient", message: "You can't share with yourself." }, 400);
    }
    const resolved = await resourceSharesRepo(db).resolveRecipients(
      me.id,
      body.usernames,
      body.batchYear,
      limits.resourceShares.recipientsMax,
    );
    return c.json({
      count: resolved.ids.length,
      unavailable: resolved.unavailable,
    } satisfies z.infer<typeof recipientPreview>);
  })
  // Sending re-resolves the reviewed selection. It refuses the send if membership changed, reserves
  // rate-limit budget, screens the note, attaches already-verified uploads, then notifies recipients
  // only if moderation publishes the share. The client key makes a timed-out retry idempotent.
  .post("/shares", validateJson(resourceShareInput), async (c) => {
    const me = sessionUser(c);
    const body = c.req.valid("json");
    const db = getDb(c.env.DB);
    const now = Date.now();
    const shares = resourceSharesRepo(db);

    // A retry of a send that already went through gets the same share back, not a second one.
    const existing = await shares.findByClientKey(me.id, body.clientKey);
    if (existing) {
      const view = await sentView(db, existing.id, me, now);
      return view ? c.json(view satisfies ShareView) : notFound(c);
    }

    const hit = await rateLimit(
      db,
      `resource:share:${me.id}`,
      limits.resourceShares.create.limit,
      limits.resourceShares.create.windowMs,
      now,
    );
    if (!hit.allowed) return rateLimitedResponse(c, hit);

    const { usernames, batchYear, expectedCount } = body.recipients;
    if (usernames.includes(me.username)) {
      return c.json({ error: "self_recipient", message: "You can't share with yourself." }, 400);
    }
    const resolved = await shares.resolveRecipients(
      me.id,
      usernames,
      batchYear,
      limits.resourceShares.recipientsMax,
    );
    if (resolved.unavailable.length > 0) {
      return recipientsChanged(
        c,
        `Some students can't receive shares now: ${resolved.unavailable.join(", ")}. Remove them and try again.`,
        { unavailable: resolved.unavailable },
      );
    }
    const count = resolved.ids.length;
    if (count === 0) {
      return c.json({ error: "no_recipients", message: "Pick at least one student." }, 400);
    }
    if (count > limits.resourceShares.recipientsMax) {
      return c.json(
        {
          error: "too_many_recipients",
          message: `A share can go to at most ${limits.resourceShares.recipientsMax} students.`,
        },
        400,
      );
    }
    if (count !== expectedCount) {
      return recipientsChanged(
        c,
        `This would now go to ${count} student${count === 1 ? "" : "s"}, not ${expectedCount}. Check the list and send again.`,
        { count },
      );
    }
    const reach = await rateLimit(
      db,
      `resource:share-recipients:${me.id}`,
      limits.resourceShares.recipientsPerDay,
      limits.resourceShares.create.windowMs,
      now,
      count,
    );
    if (!reach.allowed) return rateLimitedResponse(c, reach);

    const fileIds = body.delivery.kind === "file" ? body.delivery.fileIds : [];
    const files = resourceFilesRepo(db);
    if (
      fileIds.length > 0 &&
      (await files.countAttachable(fileIds, me.id, "share", null, now)) !== fileIds.length
    ) {
      return c.json(
        {
          error: "files_unavailable",
          message: "A file isn't ready or has expired. Upload it again.",
        },
        409,
      );
    }

    const note = body.note && body.note !== "" ? body.note : null;
    let result;
    try {
      result = await submitPost(
        db,
        c.env,
        {
          user: me,
          targetType: "resource_share",
          input: { texts: note === null ? noText : [note] },
          save: async (moderation) => {
            const saved = await shares.save(
              {
                authorId: me.id,
                kind: body.delivery.kind,
                url: body.delivery.kind === "link" ? body.delivery.url : null,
                note,
                clientKey: body.clientKey,
                expiresAt: now + limits.resourceFiles.keepMs,
                createdAt: now,
                ...moderation,
              },
              resolved.ids,
              fileIds,
              now,
            );
            if (!saved.ok) throw new ShareNotSaved(saved.reason);
            return saved.id;
          },
        },
        { now },
      );
    } catch (err) {
      if (!(err instanceof ShareNotSaved)) throw err;
      if (err.reason === "duplicate") {
        const again = await shares.findByClientKey(me.id, body.clientKey);
        const view = again && (await sentView(db, again.id, me, now));
        return view ? c.json(view satisfies ShareView) : notFound(c);
      }
      if (err.reason === "recipients_changed") {
        return recipientsChanged(
          c,
          "Who this goes to changed while sending. Check the list and send again.",
        );
      }
      return c.json(
        {
          error: "files_unavailable",
          message: "A file isn't ready or has expired. Upload it again.",
        },
        409,
      );
    }
    if (!result.ok) return postBlocked(c, result);
    if (result.outcome.status === "published") {
      await announceShare(db, result.id, { now, push: pushSenderFromEnv(c.env) });
    } else if (result.outcome.status === "rejected") {
      await files.purgeBy("share", result.id, now);
    }
    const view = await sentView(db, result.id, me, now);
    return view ? c.json(view satisfies ShareView, 201) : notFound(c);
  })
  // Registered before "/shares/:id" so these are never read as an id.
  // These lists are split by direction because the sender and recipient are allowed to see different
  // information: sender counts versus the current student's own receipt and the sender's handle.
  .get("/shares/sent", validateQuery(pageQuery), async (c) => {
    const params = pageParams(c.req.valid("query"), limits.resourceShares.page);
    if (!params) {
      return c.json({ error: "invalid_request", message: "That page cursor is not valid." }, 400);
    }
    const db = getDb(c.env.DB);
    const now = Date.now();
    const rows = await resourceSharesRepo(db).listSent(
      sessionUser(c).id,
      params.size + 1,
      params.cursor,
    );
    const page = toPage(rows, params.size);
    const files = await resourceFilesRepo(db).listForShares(page.items.map((s) => s.id));
    return c.json({
      items: page.items.map((s) => toSentShareView(s, filesOf(files, "shareId", s.id), now)),
      nextCursor: page.nextCursor,
    } satisfies z.infer<typeof resourceSharePage>);
  })
  .get("/shares/received", validateQuery(pageQuery), async (c) => {
    const params = pageParams(c.req.valid("query"), limits.resourceShares.page);
    if (!params) {
      return c.json({ error: "invalid_request", message: "That page cursor is not valid." }, 400);
    }
    const db = getDb(c.env.DB);
    const now = Date.now();
    const rows = await resourceSharesRepo(db).listReceived(
      sessionUser(c).id,
      params.size + 1,
      params.cursor,
    );
    const page = toPage(rows, params.size);
    const files = await resourceFilesRepo(db).listForShares(page.items.map((s) => s.id));
    return c.json({
      items: page.items.map((s) => toReceivedShareView(s, filesOf(files, "shareId", s.id), now)),
      nextCursor: page.nextCursor,
    } satisfies z.infer<typeof resourceSharePage>);
  })
  // A detail URL is not authorization. First try the sender's own record; otherwise require the
  // signed-in student to have a recipient row, then record their first open and return their view.
  .get("/shares/:id", async (c) => {
    const id = paramId(c);
    if (id === null) return notFound(c);
    const me = sessionUser(c);
    const db = getDb(c.env.DB);
    const now = Date.now();
    const own = await sentView(db, id, me, now);
    if (own) return c.json(own satisfies ShareView);
    const shares = resourceSharesRepo(db);
    const received = await shares.findReceived(id, me.id);
    // A held or rejected share has reached nobody yet.
    if (!received || received.status !== "published") return notFound(c);
    await shares.markOpened(id, me.id, now);
    const files = await resourceFilesRepo(db).listForShares([id]);
    return c.json(toReceivedShareView(received, files, now) satisfies ShareView);
  })
  // Receipt is per recipient. The last recipient to confirm starts the short file cleanup grace and
  // sends one notification to the sender; repeats do not create duplicate events.
  .post("/shares/:id/received", async (c) => {
    const id = paramId(c);
    if (id === null) return notFound(c);
    const me = sessionUser(c);
    const db = getDb(c.env.DB);
    const now = Date.now();
    const limited = await actionLimit(c, db, me, now);
    if (limited) return limited;

    const shares = resourceSharesRepo(db);
    const received = await shares.findReceived(id, me.id);
    if (!received || received.status !== "published") return notFound(c);
    if (received.receivedAt !== null) return c.json({ ok: true, receivedAt: received.receivedAt });
    if (received.deletedAt !== null || received.withdrawnAt !== null) {
      return c.json(
        {
          error: "unavailable",
          message: "This share was removed, so there is nothing to receive.",
        },
        409,
      );
    }
    const first = await shares.markReceived(id, me.id, now);
    // The last recipient to mark it received brings the purge forward and tells the sender, once.
    if (first && (await shares.pendingCount(id)) === 0) {
      await resourceFilesRepo(db).purgeBy("share", id, now + limits.resourceFiles.receivedGraceMs);
      await notify(
        db,
        [received.authorId],
        "resource_received",
        { shareId: id },
        { now, push: pushSenderFromEnv(c.env) },
      );
    }
    const after = await shares.findReceived(id, me.id);
    return c.json({ ok: true, receivedAt: after?.receivedAt ?? now });
  })
  // Withdrawal removes future access for every recipient. Already-downloaded copies cannot be
  // recalled, but the server marks the stored bytes for prompt cleanup.
  .post("/shares/:id/withdraw", async (c) => {
    const id = paramId(c);
    if (id === null) return notFound(c);
    const me = sessionUser(c);
    const db = getDb(c.env.DB);
    const now = Date.now();
    const limited = await actionLimit(c, db, me, now);
    if (limited) return limited;

    const shares = resourceSharesRepo(db);
    const share = await shares.findSent(id, me.id);
    if (!share) return notFound(c);
    if (share.withdrawnAt !== null) return c.json({ ok: true });
    if (await shares.withdraw(id, me.id, now)) {
      await resourceFilesRepo(db).purgeBy("share", id, now);
    }
    return c.json({ ok: true });
  });
