import { Hono } from "hono";
import type { z } from "zod";
import {
  matchesMagic,
  RESOURCE_FILE_SNIFF_BYTES,
  resourceFileType,
} from "../../../shared/resourceFiles";
import {
  uploadInit,
  type uploadedFile,
  type uploadIntent,
} from "../../../shared/schemas/resources";
import { fileStoreFromEnv } from "../../adapters/fileStore";
import { getDb } from "../../db/client";
import { limits } from "../../limits";
import { requireUser } from "../../middleware/auth";
import { rateLimit, rateLimitedResponse } from "../../middleware/rateLimit";
import type { AppEnv } from "../../middleware/types";
import { mayPost } from "../../moderation/probing";
import { resourceFilesRepo, type ResourceFileRow } from "../../repos/resourceFiles";
import { resourceRequestsRepo } from "../../repos/resources";
import { resourceSharesRepo } from "../../repos/resourceShares";
import { validateJson } from "../../validate";
import { attachmentDisposition, downloadDecision } from "./access";
import { notFound, paramId, postBlocked, sessionUser, storageUnavailable } from "./http";
import { requestState } from "./view";

const DAY_MS = 24 * 60 * 60 * 1000;

// This router owns the byte lifecycle, not the general request/share history. It creates a short
// lived upload record in D1, streams bytes into private R2, checks the actual file signature, and
// later streams the file back only after a fresh session and delivery-ownership check.
const storedView = (f: ResourceFileRow): z.infer<typeof uploadedFile> => ({
  id: f.id,
  name: f.name,
  size: f.sizeBytes,
  contentType: f.contentType,
  status: "stored",
});

/**
 * Uploads and downloads of course files. An upload is two calls: `POST /uploads` sets up an intent
 * bound to the signed-in uploader and its purpose (a request, or a direct share) and picks a random
 * storage key; `PUT /uploads/:id` streams the bytes through the Worker into the private R2 bucket and
 * checks them. The file is attached when the delivery that carries it is sent. Downloads go through
 * `GET /files/:id`, which checks the caller against the delivery every time. A storage key is never
 * sent to a client and the bucket has no public URL.
 */
export const fileRoutes = new Hono<AppEnv>()
  .use(requireUser)
  // Step one: create a server-owned upload intent. The intent ties the bytes to the signed-in sender
  // and to either an open request or a future direct share; callers never choose an R2 object key.
  .post("/uploads", validateJson(uploadInit), async (c) => {
    const me = sessionUser(c);
    const body = c.req.valid("json");
    const db = getDb(c.env.DB);
    const now = Date.now();
    if (!fileStoreFromEnv(c.env)) return storageUnavailable(c);

    const hit = await rateLimit(
      db,
      `resource:upload:${me.id}`,
      limits.resourceFiles.uploadsPerUser.limit,
      limits.resourceFiles.uploadsPerUser.windowMs,
      now,
    );
    if (!hit.allowed) return rateLimitedResponse(c, hit);
    const allowed = await mayPost(db, me, now);
    if (!allowed.ok) return postBlocked(c, allowed);

    if (body.purpose === "submission" && body.requestId !== undefined) {
      const request = await resourceRequestsRepo(db).findVisible(body.requestId, {
        id: me.id,
        role: me.role,
      });
      if (!request || request.status !== "published") return notFound(c);
      if (request.authorId === me.id) {
        return c.json(
          { error: "own_request", message: "You can't send files to your own request." },
          400,
        );
      }
      if (requestState(request, now) !== "open") {
        return c.json({ error: "closed", message: "This request is no longer open." }, 409);
      }
    }

    // The byte caps are the R2 spending limit. They count what is set up, so an abandoned upload
    // still counts for the day. REVIEW: this is currently before the allowed-extension check below,
    // so a rejected filename can consume daily byte budget without uploading bytes.
    const mine = await rateLimit(
      db,
      `resource:upload-bytes:${me.id}`,
      limits.resourceFiles.bytesPerUserPerDay,
      DAY_MS,
      now,
      body.size,
    );
    if (!mine.allowed) {
      c.header("Retry-After", String(Math.ceil(mine.retryAfterMs / 1000)));
      return c.json(
        {
          error: "upload_quota",
          message:
            "You've uploaded as much as you can today. Try again tomorrow, or share a Drive link.",
        },
        429,
      );
    }
    const everyone = await rateLimit(
      db,
      "resource:upload-bytes:all",
      limits.resourceFiles.bytesPerDay,
      DAY_MS,
      now,
      body.size,
    );
    if (!everyone.allowed) {
      c.header("Retry-After", String(Math.ceil(everyone.retryAfterMs / 1000)));
      return c.json(
        {
          error: "upload_quota",
          message: "File uploads are paused for today. Share a Drive link instead.",
        },
        429,
      );
    }

    const type = resourceFileType(body.name);
    if (!type) {
      return c.json({ error: "invalid_request", message: "That file type can't be shared." }, 400);
    }
    const file = await resourceFilesRepo(db).createIntent({
      uploaderId: me.id,
      purpose: body.purpose,
      requestId: body.requestId ?? null,
      objectKey: `resource-files/${crypto.randomUUID()}`,
      name: body.name,
      contentType: type.contentType,
      sizeBytes: body.size,
      uploadExpiresAt: now + limits.resourceFiles.uploadWindowMs,
      createdAt: now,
    });
    return c.json(
      {
        id: file.id,
        name: file.name,
        size: file.sizeBytes,
        contentType: file.contentType,
        uploadUrl: `/api/resources/uploads/${file.id}`,
        expiresAt: file.uploadExpiresAt,
      } satisfies z.infer<typeof uploadIntent>,
      201,
    );
  })
  // Step two: stream the selected bytes to R2 and verify the stored bytes. Only after this succeeds
  // can a separate request/share operation attach the file to a student-visible delivery.
  .put("/uploads/:id", async (c) => {
    const id = paramId(c);
    if (id === null) return notFound(c);
    const me = sessionUser(c);
    const db = getDb(c.env.DB);
    const now = Date.now();
    const store = fileStoreFromEnv(c.env);
    if (!store) return storageUnavailable(c);
    const files = resourceFilesRepo(db);

    const file = await files.findOwn(id, me.id);
    if (!file) return notFound(c);
    // A repeat after a timeout, when the first try did finish: the same answer again.
    if (file.status === "stored") return c.json(storedView(file));
    if (file.status !== "pending" || file.uploadExpiresAt <= now) {
      return c.json(
        { error: "upload_expired", message: "This upload ran out of time. Add the file again." },
        409,
      );
    }
    const length = Number(c.req.header("content-length"));
    const body = c.req.raw.body;
    if (!body || length !== file.sizeBytes) {
      return c.json(
        {
          error: "size_mismatch",
          message: "The file changed after it was picked. Add it again.",
        },
        400,
      );
    }

    let stored: number;
    try {
      stored = await store.put(file.objectKey, body, file.sizeBytes, file.contentType);
    } catch (err) {
      console.error("upload failed", err instanceof Error ? err.name : "unknown");
      // Nothing is marked: the intent stays pending, so the same upload can be retried in its window.
      return c.json(
        { error: "upload_failed", message: "The upload didn't finish. Try again." },
        503,
      );
    }

    // Never trust the name, type or length the browser gave: check what was stored.
    const head =
      stored === file.sizeBytes
        ? await store.head(file.objectKey, RESOURCE_FILE_SNIFF_BYTES).catch(() => null)
        : null;
    const type = resourceFileType(file.name);
    if (!head || !type || !matchesMagic(type, head)) {
      await store.delete([file.objectKey]).catch(() => undefined);
      await files.markFailed(file.id, me.id);
      return c.json(
        {
          error: "file_rejected",
          message:
            "That file's contents don't match its type, or it is damaged. Check it and add it again.",
        },
        400,
      );
    }

    if (!(await files.markStored(file.id, me.id, now))) {
      const again = await files.findOwn(file.id, me.id);
      if (again?.status === "stored") return c.json(storedView(again));
      return c.json(
        { error: "upload_expired", message: "This upload ran out of time. Add the file again." },
        409,
      );
    }
    const done = await files.findOwn(file.id, me.id);
    return done ? c.json(storedView(done)) : notFound(c);
  })
  // Downloads always come back through the Worker, so it can check current permissions and attach
  // private, no-cache response headers. A direct R2 URL would bypass those checks after revocation.
  .get("/files/:id", async (c) => {
    const id = paramId(c);
    if (id === null) return notFound(c);
    const me = sessionUser(c);
    const db = getDb(c.env.DB);
    const now = Date.now();

    const hit = await rateLimit(
      db,
      `resource:download:${me.id}`,
      limits.resourceFiles.downloadsPerUser.limit,
      limits.resourceFiles.downloadsPerUser.windowMs,
      now,
    );
    if (!hit.allowed) return rateLimitedResponse(c, hit);

    const file = await resourceFilesRepo(db).findForDownload(id);
    if (!file) return notFound(c);
    const recipient =
      file.shareId !== null && (await resourceSharesRepo(db).isRecipient(file.shareId, me.id));
    const decision = downloadDecision(file, me, recipient, now);
    if (decision === "not_found") return notFound(c);
    const gone = () =>
      c.json({ error: "file_gone", message: "This file has expired or was removed." }, 410);
    if (decision === "gone") return gone();

    const store = fileStoreFromEnv(c.env);
    if (!store) return storageUnavailable(c);
    let object;
    try {
      object = await store.get(file.objectKey);
    } catch (err) {
      console.error("download failed", err instanceof Error ? err.name : "unknown");
      return storageUnavailable(c);
    }
    if (!object) return gone();
    return new Response(object.body, {
      headers: {
        "content-type": file.contentType,
        "content-length": String(object.size),
        "content-disposition": attachmentDisposition(file.name),
        // Never rendered by the app's origin, never cached by a shared cache, never sniffed.
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
        "cache-control": "private, no-store",
        "cross-origin-resource-policy": "same-origin",
        "referrer-policy": "no-referrer",
      },
    });
  });
