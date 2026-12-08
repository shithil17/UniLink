import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { makeWebp } from "../../../shared/webp.fixture";
import { FakeModelStep } from "../../adapters/modelStep";
import { getDb } from "../../db/client";
import { moderationColumns } from "../../db/moderationColumns";
import { postPhotos } from "../../db/schema";
import { limits } from "../../limits";
import type { AppEnv, Role } from "../../middleware/types";
import { parsePhotoForm } from "../../photos/multipart";
import { purgeDueWithPhotos } from "../../photos/purge";
import { chargeUploads, createWithPhotos, editWithPhotos } from "../../photos/submit";
import { authorDeletedBefore } from "../../repos/postKit";
import { createTestUser } from "../../test/factories";
import { photoRoutesFor } from "./routes";

// No post type uses photos yet, so the kit runs on a throwaway table shaped like one, with a tiny
// create/edit pair standing in for a type's routes. The photo endpoint is the real one.
const posts = sqliteTable("photo_posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  authorId: integer("author_id").notNull(),
  title: text("title").notNull(),
  ...moderationColumns,
  deletedAt: integer("deleted_at"),
  deletedBy: integer("deleted_by"),
});
const TYPE = "photo_post";
const db = () => getDb(env.DB);
const bucket = () => env.POST_PHOTOS;

let author: number;
let other: number;
let mod: number;
let model = new FakeModelStep(async () => ({
  verdict: "approve",
  category: "fine",
  confidence: null,
  scores: {},
}));
let failSave = false;

function app() {
  const a = new Hono<AppEnv>();
  a.use(async (c, next) => {
    const h = c.req.header("x-user");
    if (h) {
      const [id, role] = h.split(":");
      c.set("user", {
        id: Number(id),
        role: role as Role,
        username: "u",
        admissionYear: 22,
        mustChangePassword: false,
        createdAt: 0,
        sessionId: 1,
      });
    } else c.set("user", null);
    await next();
  });
  const fail = (c: import("hono").Context, form: Awaited<ReturnType<typeof parsePhotoForm>>) =>
    c.json(form.ok ? {} : { error: form.error, field: form.field, message: form.message }, 400);

  a.post("/posts", async (c) => {
    const user = c.get("user")!;
    const form = await parsePhotoForm(c.req.raw, { allowKept: false });
    if (!form.ok) return fail(c, form);
    const { title } = form.data as { title: string };
    const result = await createWithPhotos(
      { db: db(), bucket: bucket(), env: c.env, user, targetType: TYPE, model },
      {
        input: { texts: [title] },
        photos: form.entries.flatMap((e) => (e.kind === "new" ? [e] : [])),
        save: async (values) => {
          if (failSave) throw new Error("d1 down");
          const row = await db()
            .insert(posts)
            .values({ authorId: user.id, title, ...values })
            .returning({ id: posts.id })
            .get();
          return row.id;
        },
        discard: async (id) => void (await db().delete(posts).where(eq(posts.id, id))),
      },
    );
    if (!result.ok) return c.json({ error: result.reason }, 429);
    return c.json({ id: result.id, status: result.outcome.status });
  });

  a.put("/posts/:id", async (c) => {
    const user = c.get("user")!;
    const id = Number(c.req.param("id"));
    const form = await parsePhotoForm(c.req.raw, { allowKept: true });
    if (!form.ok) return fail(c, form);
    const { title } = form.data as { title: string };
    const result = await editWithPhotos(
      { db: db(), bucket: bucket(), env: c.env, user, targetType: TYPE, model },
      {
        postId: id,
        entries: form.entries,
        textChanged: false,
        input: { texts: [title] },
        save: async (values) => {
          await db().update(posts).set(values).where(eq(posts.id, id));
        },
      },
    );
    if (!result.ok) return c.json({ error: result.reason }, 400);
    return c.json({ ok: true });
  });

  a.route("/photos", photoRoutesFor({ [TYPE]: posts }));
  return a;
}

const send = (path: string, as: string | null, method: string, body?: FormData) =>
  app().request(path, { method, body, headers: as ? { "x-user": as } : {} }, env);

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0]);
const file = (bytes: Uint8Array) =>
  new File([bytes as Uint8Array<ArrayBuffer>], "p.webp", { type: "image/webp" });
const webp = (width = 800) => makeWebp({ width, height: 600 });

function form(title: string, photos: (Uint8Array | string)[] = []) {
  const f = new FormData();
  f.set("data", JSON.stringify({ title }));
  for (const p of photos) f.append("photos", typeof p === "string" ? p : file(p));
  return f;
}

const objects = async () => (await bucket().list()).objects.map((o) => o.key);
const photoRows = async () => db().select().from(postPhotos).all();
const postRows = async () => db().select().from(posts).all();

async function create(photos: Uint8Array[], as = `${author}:student`) {
  const res = await send("/posts", as, "POST", form("A red umbrella", photos));
  return { res, body: (await res.json()) as { id: number; status: string; error?: string } };
}

beforeAll(async () => {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS photo_posts (id integer PRIMARY KEY AUTOINCREMENT NOT NULL, author_id integer NOT NULL, title text NOT NULL, status text DEFAULT 'pending_review' NOT NULL, moderation_category text, moderation_flags text, moderation_confidence real, moderation_model text, moderation_appealed_at integer, deleted_at integer, deleted_by integer)",
  ).run();
});

beforeEach(async () => {
  for (const table of [
    "photo_posts",
    "post_photos",
    "audit_log",
    "rate_limits",
    "sessions",
    "users",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  const { objects: left } = await bucket().list();
  if (left.length > 0) await bucket().delete(left.map((o) => o.key));
  failSave = false;
  model = new FakeModelStep(async () => ({
    verdict: "approve",
    category: "fine",
    confidence: null,
    scores: {},
  }));
  author = (await createTestUser(db())).id;
  other = (await createTestUser(db())).id;
  mod = (await createTestUser(db(), { role: "mod" })).id;
});

describe("create with photos", () => {
  it("refuses a fourth photo before anything is written", async () => {
    const { res, body } = await create([webp(), webp(), webp(), webp()]);
    expect(res.status).toBe(400);
    expect(body.error).toBe("invalid_photo");
    expect(await objects()).toHaveLength(0);
    expect(await postRows()).toHaveLength(0);
  });

  it("never lets a non-WebP reach R2 or the model", async () => {
    for (const bad of [png, makeWebp({ exifChunk: true, format: "VP8X" }), webp(1601)]) {
      const { res } = await create([webp(), bad]);
      expect(res.status).toBe(400);
    }
    expect(await objects()).toHaveLength(0);
    expect(model.calls).toHaveLength(0);
    expect(await postRows()).toHaveLength(0);
    const hits = await env.DB.prepare("SELECT count(*) AS n FROM rate_limits").first<{
      n: number;
    }>();
    expect(hits?.n).toBe(0);
  });

  it("holds a post with photos for a moderator under the stub model", async () => {
    model = undefined as never;
    const res = await send("/posts", `${author}:student`, "POST", form("Keys", [webp()]));
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("pending_review");
    expect(await objects()).toHaveLength(1);
    const rows = await photoRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: TYPE, position: 0, width: 800, height: 600 });
    expect(rows[0].key).toMatch(new RegExp(`^${TYPE}/[0-9a-f-]{36}/[0-9a-f]{32}\\.webp$`));
  });

  it("leaves no object behind when the D1 write fails", async () => {
    failSave = true;
    const res = await send("/posts", `${author}:student`, "POST", form("x", [webp(), webp()]));
    expect(res.status).toBe(500);
    expect(await objects()).toHaveLength(0);
    expect(await photoRows()).toHaveLength(0);
  });
});

describe("edit with photos", () => {
  it("deletes the object of a removed photo after the update, and reorders", async () => {
    const { body } = await create([webp(100), webp(200), webp(300)]);
    const before = await photoRows();
    const [a, b, c] = before.sort((x, y) => x.position - y.position).map((r) => r.key);
    expect(await objects()).toHaveLength(3);
    const callsBefore = model.calls.length;

    const res = await send(
      `/posts/${body.id}`,
      `${author}:student`,
      "PUT",
      form("A red umbrella", [c, a]),
    );
    expect(res.status).toBe(200);
    const after = (await photoRows()).sort((x, y) => x.position - y.position);
    expect(after.map((r) => r.key)).toEqual([c, a]);
    expect((await objects()).sort()).toEqual([a, c].sort());
    expect(await bucket().head(b)).toBeNull();
    // A changed photo set is screened again, with the kept photos read back from R2.
    expect(model.calls.length).toBe(callsBefore + 1);
    expect(model.calls.at(-1)?.images).toHaveLength(2);
  });

  it("adds a new photo, keeps the rest, and refuses a key the post does not own", async () => {
    const { body } = await create([webp(100)]);
    const [kept] = await photoRows();
    const ok = await send(
      `/posts/${body.id}`,
      `${author}:student`,
      "PUT",
      form("t", [kept.key, webp(400)]),
    );
    expect(ok.status).toBe(200);
    expect(await photoRows()).toHaveLength(2);

    const foreign = `${TYPE}/${crypto.randomUUID()}/${"a".repeat(32)}.webp`;
    const bad = await send(`/posts/${body.id}`, `${author}:student`, "PUT", form("t", [foreign]));
    expect(bad.status).toBe(400);
    expect(await photoRows()).toHaveLength(2);
  });

  it("does nothing, and does not screen, when nothing changed", async () => {
    const { body } = await create([webp()]);
    const [kept] = await photoRows();
    const calls = model.calls.length;
    await send(`/posts/${body.id}`, `${author}:student`, "PUT", form("t", [kept.key]));
    expect(model.calls.length).toBe(calls);
  });
});

describe("serving", () => {
  async function key() {
    // The stub model holds every post with photos, so the post starts as pending_review.
    model = undefined as never;
    const { body } = await create([webp()]);
    return { id: body.id, key: (await photoRows())[0].key };
  }
  const get = (k: string, as: string | null) => send(`/photos/${k}`, as, "GET");

  it("needs a login and streams a published photo with long private caching", async () => {
    const { id, key: k } = await key();
    await env.DB.prepare("UPDATE photo_posts SET status = 'published' WHERE id = ?").bind(id).run();
    expect((await get(k, null)).status).toBe(401);
    const res = await get(k, `${other}:student`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/webp");
    expect(res.headers.get("Cache-Control")).toBe(
      `private, max-age=${limits.photoCacheMaxAgeSeconds}, immutable`,
    );
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(webp());
  });

  it("hides a pending post's photo from other students, not from its author or a mod", async () => {
    const { key: k } = await key();
    expect((await get(k, `${other}:student`)).status).toBe(404);
    expect((await get(k, `${author}:student`)).status).toBe(200);
    expect((await get(k, `${mod}:mod`)).status).toBe(200);
  });

  it("hides a rejected or author-deleted post's photo from others, not from a mod", async () => {
    const { id, key: k } = await key();
    await env.DB.prepare("UPDATE photo_posts SET status = 'rejected' WHERE id = ?").bind(id).run();
    expect((await get(k, `${other}:student`)).status).toBe(404);

    await env.DB.prepare(
      "UPDATE photo_posts SET status = 'published', deleted_at = 1, deleted_by = author_id WHERE id = ?",
    )
      .bind(id)
      .run();
    expect((await get(k, `${other}:student`)).status).toBe(404);
    expect((await get(k, `${author}:student`)).status).toBe(404);
    expect((await get(k, `${mod}:mod`)).status).toBe(200);
  });

  it("is a 404 for an unknown key or an unregistered type", async () => {
    expect((await get("nope/x/y.webp", `${mod}:mod`)).status).toBe(404);
    await bucket().put("other_type/a/b.webp", webp());
    await env.DB.prepare(
      "INSERT INTO post_photos (target_type, target_id, key, position, width, height, bytes) VALUES ('other_type', 1, 'other_type/a/b.webp', 0, 1, 1, 1)",
    ).run();
    expect((await get("other_type/a/b.webp", `${mod}:mod`)).status).toBe(404);
  });
});

describe("upload caps", () => {
  const windowStart = () =>
    Math.floor(Date.now() / limits.photoUploadPerUser.windowMs) *
    limits.photoUploadPerUser.windowMs;
  const seed = (key: string, count: number) =>
    env.DB.prepare("INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, ?)")
      .bind(key, windowStart(), count)
      .run();

  it("refuses photos over the per-user daily cap, before R2 is touched", async () => {
    await seed(`photos:user:${author}`, limits.photoUploadPerUser.limit);
    const { res, body } = await create([webp()]);
    expect(res.status).toBe(429);
    expect(body.error).toBe("upload_cap");
    expect(await objects()).toHaveLength(0);
    // Another student is unaffected.
    expect((await create([webp()], `${other}:student`)).res.status).toBe(200);
  });

  it("refuses photos over the global daily cap", async () => {
    await seed("photos:global", limits.photoUploadGlobal.limit);
    expect((await create([webp()])).res.status).toBe(429);
    expect(await objects()).toHaveLength(0);
  });

  it("counts one upload per photo", async () => {
    const limit = limits.photoUploadPerUser.limit;
    expect(await chargeUploads(db(), author, limit, Date.now())).toBeNull();
    expect((await chargeUploads(db(), author, 1, Date.now()))?.reason).toBe("upload_cap");
  });
});

describe("purge", () => {
  async function deletedPost() {
    const { body } = await create([webp(), webp()]);
    await env.DB.prepare(
      "UPDATE photo_posts SET deleted_at = 1000, deleted_by = author_id WHERE id = ?",
    )
      .bind(body.id)
      .run();
    return body.id;
  }
  const due = () => authorDeletedBefore(posts, 9e12);

  it("deletes the objects before the rows, so a failed delete retries next run", async () => {
    await deletedPost();
    const seenRows: number[] = [];
    const flaky = {
      delete: async () => {
        seenRows.push((await photoRows()).length, (await postRows()).length);
        throw new Error("r2 down");
      },
    } as unknown as R2Bucket;

    await expect(purgeDueWithPhotos(db(), flaky, posts, TYPE, due())).rejects.toThrow("r2 down");
    expect(seenRows).toEqual([2, 1]);
    expect(await postRows()).toHaveLength(1);
    expect(await photoRows()).toHaveLength(2);
    expect(await objects()).toHaveLength(2);

    expect(await purgeDueWithPhotos(db(), bucket(), posts, TYPE, due())).toBe(1);
    expect(await postRows()).toHaveLength(0);
    expect(await photoRows()).toHaveLength(0);
    expect(await objects()).toHaveLength(0);
  });

  it("keeps a post with an open report and its photos", async () => {
    const id = await deletedPost();
    await env.DB.prepare(
      "INSERT INTO reports (target_type, target_id, reporter_id, reason, status, created_at) VALUES (?, ?, ?, 'scam', 'open', 1)",
    )
      .bind(TYPE, String(id), other)
      .run();
    expect(await purgeDueWithPhotos(db(), bucket(), posts, TYPE, due())).toBe(0);
    expect(await objects()).toHaveLength(2);
  });
});
