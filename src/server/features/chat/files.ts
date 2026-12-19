import { Hono, type Context } from "hono";
import type { z } from "zod";
import { chatFileMatches, planChatUpload } from "../../../shared/chatFiles";
import { PHOTO_PROBLEM_TEXT, checkWebp } from "../../../shared/webp";
import {
  cleanFileName,
  extensionOf,
  RESOURCE_FILE_SNIFF_BYTES,
} from "../../../shared/resourceFiles";
import {
  chatRoomQuery,
  chatUploadInit,
  type chatAttachment,
  type chatUploadIntent,
} from "../../../shared/schemas/chat";
import { fileStoreFromEnv } from "../../adapters/fileStore";
import { getDb } from "../../db/client";
import { limits } from "../../limits";
import { rateLimit, rateLimitedResponse, type RateLimitResult } from "../../middleware/rateLimit";
import type { AppEnv } from "../../middleware/types";
import { redactText } from "../../moderation/rules";
import { probingCooldown } from "../../moderation/probing";
import { chatRepo } from "../../repos/chat";
import { chatFilesRepo, toAttachment } from "../../repos/chatFiles";
import { validateJson, validateQuery } from "../../validate";
import { attachmentDisposition, FILE_SECURITY_HEADERS } from "../resources/access";
import { notFound, paramId, storageUnavailable } from "../resources/http";
import { cooldownResponse, mutedResponse, roomOf, user } from "./http";
import { openRoomByKey } from "./service";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A file name safe to store and show: student IDs and card numbers replaced in the name part (students
 * often name a file after their ID), the extension kept so its type still resolves.
 */
function redactFileName(name: string): string {
  const ext = extensionOf(name);
  const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
  return cleanFileName(`${redactText(stem)}${ext ? `.${ext}` : ""}`);
}

/** The refusals a send makes before anything else: a chat mute, then the probing cooldown. */
async function chatRefusal(c: Context<AppEnv>, now: number): Promise<Response | null> {
  const db = getDb(c.env.DB);
  const me = user(c);
  const mute = await chatRepo(db).activeMute(me.id, now);
  if (mute) return mutedResponse(c, { until: mute.expiresAt, reason: mute.reason });
  const cooldown = await probingCooldown(db, me, now);
  return cooldown.ok ? null : cooldownResponse(c, cooldown.retryAfterMs);
}

function quotaResponse(c: Context, hit: RateLimitResult, message: string) {
  c.header("Retry-After", String(Math.ceil(hit.retryAfterMs / 1000)));
  return c.json({ error: "upload_quota", message }, 429);
}

/** An attempt that did not win: the answer of whoever did (stored), or a refusal to try again. */
async function busy(
  c: Context<AppEnv>,
  files: ReturnType<typeof chatFilesRepo>,
  id: number,
  uploaderId: number,
) {
  const again = await files.findOwn(id, uploaderId);
  if (again?.status === "stored")
    return c.json(toAttachment(again) satisfies z.infer<typeof chatAttachment>);
  return c.json(
    { error: "upload_expired", message: "This upload ran out of time. Add the file again." },
    409,
  );
}

/**
 * Uploads and downloads of files, photos and voice notes in course rooms, mounted inside the chat
 * routes (which require a signed-in user). An upload is two calls, as for Materials: `POST /uploads`
 * sets up an intent bound to the uploader and the room, and `PUT /uploads/:id` streams the bytes into
 * the private R2 bucket under `chat/` and checks them. The send attaches stored uploads to its message.
 * Downloads go through `GET /files/:id`, which checks the room and the message every time. A storage
 * key is never sent to a client.
 */
export const chatFileRoutes = new Hono<AppEnv>()
  // Step one. The order of checks matters: the room (404 like elsewhere), the same mute and cooldown
  // as a send, the type and size (so a refusal spends no byte budget), the hourly limit, the byte caps.
  .post("/uploads", validateQuery(chatRoomQuery), validateJson(chatUploadInit), async (c) => {
    const me = user(c);
    const db = getDb(c.env.DB);
    const now = Date.now();
    const body = c.req.valid("json");

    const room = await roomOf(c, c.req.valid("query"));
    if (room instanceof Response) return room;
    if (room.kind !== "course") {
      return c.json(
        { error: "files_unavailable", message: "Files can only be sent in course rooms." },
        400,
      );
    }
    const refused = await chatRefusal(c, now);
    if (refused) return refused;

    const plan = planChatUpload(body);
    if (!plan.ok) return c.json({ error: plan.error, message: plan.message }, 400);
    if (!fileStoreFromEnv(c.env)) return storageUnavailable(c);

    const hit = await rateLimit(
      db,
      `chat:upload:${me.id}`,
      limits.chat.files.uploads.limit,
      limits.chat.files.uploads.windowMs,
      now,
    );
    if (!hit.allowed) return rateLimitedResponse(c, hit);

    // The byte caps are the R2 spending limit. They count what is set up, so an abandoned upload
    // still counts for the day.
    const mine = await rateLimit(
      db,
      `chat:upload-bytes:${me.id}`,
      limits.chat.files.bytesPerUserPerDay,
      DAY_MS,
      now,
      body.size,
    );
    if (!mine.allowed) {
      return quotaResponse(
        c,
        mine,
        "You've sent as many files as you can today. Try again tomorrow, or share a link.",
      );
    }
    const everyone = await rateLimit(
      db,
      "chat:upload-bytes:all",
      limits.chat.files.bytesPerDay,
      DAY_MS,
      now,
      body.size,
    );
    if (!everyone.allowed) {
      return quotaResponse(c, everyone, "File sending is paused for today. Share a link instead.");
    }

    const file = await chatFilesRepo(db).createIntent({
      uploaderId: me.id,
      roomKey: room.key,
      kind: body.kind,
      objectKey: `chat/${crypto.randomUUID()}`,
      name: redactFileName(plan.name),
      contentType: plan.contentType,
      sizeBytes: body.size,
      durationMs: body.kind === "voice" ? (body.durationMs ?? null) : null,
      // Display only, like the length: dropped for any other kind rather than refused.
      peaks: body.kind === "voice" ? (body.peaks ?? null) : null,
      uploadExpiresAt: now + limits.chat.files.uploadWindowMs,
      createdAt: now,
    });
    return c.json(
      {
        id: file.id,
        kind: file.kind,
        name: file.name,
        size: file.sizeBytes,
        contentType: file.contentType,
        uploadUrl: `/api/chat/uploads/${file.id}`,
        expiresAt: file.uploadExpiresAt,
      } satisfies z.infer<typeof chatUploadIntent>,
      201,
    );
  })

  // Step two: stream the bytes into R2 and check what was stored, never what the browser said.
  .put("/uploads/:id", async (c) => {
    const id = paramId(c);
    if (id === null) return notFound(c);
    const me = user(c);
    const db = getDb(c.env.DB);
    const now = Date.now();
    const files = chatFilesRepo(db);

    const file = await files.findOwn(id, me.id);
    if (!file) return notFound(c);
    // Leaving the room or losing the course ends uploads to it too.
    if (!(await openRoomByKey(db, me, file.roomKey, now))) return notFound(c);
    const refused = await chatRefusal(c, now);
    if (refused) return refused;
    // A repeat after a timeout, when the first try did finish: the same answer again.
    if (file.status === "stored")
      return c.json(toAttachment(file) satisfies z.infer<typeof chatAttachment>);
    if (file.status !== "pending" || file.uploadExpiresAt <= now) {
      return c.json(
        { error: "upload_expired", message: "This upload ran out of time. Add the file again." },
        409,
      );
    }
    const store = fileStoreFromEnv(c.env);
    if (!store) return storageUnavailable(c);
    const length = Number(c.req.header("content-length"));
    const body = c.req.raw.body;
    if (!body || length !== file.sizeBytes) {
      return c.json(
        { error: "size_mismatch", message: "The file changed after it was picked. Add it again." },
        400,
      );
    }

    // Every attempt writes to a key of its own, swapped into the row first. Two PUTs for one upload
    // therefore never share an object: only the attempt whose key is still on the row when it finishes
    // can mark the upload stored, and a stored upload's key never changes again. A failed or dropped
    // attempt leaves its key on the row, so the purge (which deletes the row's key) finds it, and the
    // next attempt deletes it. The one gap: an attempt that is taken over and then dies before its own
    // cleanup leaves one object that no row names, at most one per overlapping PUT.
    const key = `chat/${crypto.randomUUID()}`;
    if (!(await files.claimAttempt(file.id, me.id, file.objectKey, key, now))) {
      return busy(c, files, file.id, me.id);
    }
    await store.delete([file.objectKey]).catch(() => undefined);

    let stored: number;
    try {
      stored = await store.put(key, body, file.sizeBytes, file.contentType);
    } catch (err) {
      console.error("chat upload failed", err instanceof Error ? err.name : "unknown");
      // Nothing is marked: the intent stays pending, so the same upload can be retried in its window.
      return c.json(
        { error: "upload_failed", message: "The upload didn't finish. Try again." },
        503,
      );
    }

    // Check what was stored. A photo is read whole (it is under the photo limit) so the parser can
    // refuse hidden data and read its size; anything else needs only its first bytes.
    let problem: string | null = null;
    let size: { width: number; height: number } | null = null;
    try {
      if (stored !== file.sizeBytes) {
        problem = "That file's contents don't match its size. Add it again.";
      } else if (file.kind === "image") {
        const object = await store.get(key);
        const bytes = object ? new Uint8Array(await new Response(object.body).arrayBuffer()) : null;
        const checked = bytes
          ? checkWebp(bytes, {
              maxBytes: limits.screen.imageMaxBytes,
              maxSidePx: limits.screen.imageMaxSidePx,
            })
          : null;
        if (!checked || !checked.ok) {
          problem = PHOTO_PROBLEM_TEXT[checked && !checked.ok ? checked.reason : "not_webp"];
        } else size = { width: checked.width, height: checked.height };
      } else {
        const head = await store.head(key, RESOURCE_FILE_SNIFF_BYTES);
        if (!head || !chatFileMatches(file.kind, file.name, head)) {
          problem =
            "That file's contents don't match its type, or it is damaged. Check it and add it again.";
        }
      }
    } catch (err) {
      console.error("chat upload check failed", err instanceof Error ? err.name : "unknown");
      return c.json(
        { error: "upload_failed", message: "The upload didn't finish. Try again." },
        503,
      );
    }
    if (problem) {
      await store.delete([key]).catch(() => undefined);
      await files.markFailed(file.id, me.id, key);
      return c.json({ error: "file_rejected", message: problem }, 400);
    }

    if (!(await files.markStored(file.id, me.id, key, now, size))) {
      // Not the winner: its bytes were never the stored ones. Only its own object goes.
      await store.delete([key]).catch(() => undefined);
      return busy(c, files, file.id, me.id);
    }
    const done = await files.findOwn(file.id, me.id);
    return done ? c.json(toAttachment(done) satisfies z.infer<typeof chatAttachment>) : notFound(c);
  })

  // Every download is checked again: the room, and that the message is still one this viewer can see.
  // A mod or admin can also open the files of a held, hidden or removed message, to judge a report.
  .get("/files/:id", async (c) => {
    const id = paramId(c);
    if (id === null) return notFound(c);
    const me = user(c);
    const db = getDb(c.env.DB);
    const now = Date.now();

    const hit = await rateLimit(
      db,
      `chat:download:${me.id}`,
      limits.chat.files.downloads.limit,
      limits.chat.files.downloads.windowMs,
      now,
    );
    if (!hit.allowed) return rateLimitedResponse(c, hit);

    const found = await chatFilesRepo(db).findForDownload(id);
    if (!found) return notFound(c);
    const { file, message } = found;
    // The rule of the message list: published, not removed, not expired.
    const visible =
      message.status === "published" && message.deletedAt === null && message.expiresAt > now;
    if (me.role === "student") {
      if (!visible || !(await openRoomByKey(db, me, message.roomKey, now))) return notFound(c);
    }

    const store = fileStoreFromEnv(c.env);
    if (!store) return storageUnavailable(c);
    let object;
    try {
      object = await store.get(file.objectKey);
    } catch (err) {
      console.error("chat download failed", err instanceof Error ? err.name : "unknown");
      return storageUnavailable(c);
    }
    if (!object) return notFound(c);

    // Photos and voice notes play in the app; `?download=1` saves one instead (the player's fallback).
    const inline = file.kind !== "file" && c.req.query("download") !== "1";
    return new Response(object.body, {
      headers: {
        "content-type": file.contentType,
        "content-length": String(object.size),
        "content-disposition": inline ? "inline" : attachmentDisposition(file.name),
        ...FILE_SECURITY_HEADERS,
        // A photo may stay in the browser until its message expires, never longer. Everything else,
        // and any file a mod opens on a message students can't see, is never stored.
        "cache-control":
          file.kind === "image" && visible
            ? `private, max-age=${Math.max(0, Math.floor((message.expiresAt - now) / 1000))}`
            : "private, no-store",
      },
    });
  });
