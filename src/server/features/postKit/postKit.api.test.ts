import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { getDb } from "../../db/client";
import { limits } from "../../limits";
import type { AppEnv, Role } from "../../middleware/types";
import { authorDeletedBefore, notExpired, purgeDue } from "../../repos/postKit";
import { reportsRepo } from "../../repos/reports";
import { reverse } from "../../reverse";
import { softDelete, type SoftDeleteTargets } from "../../softDelete";
import { createTestUser } from "../../test/factories";
import { authorDeleteHandlers, contactRevealHandlers } from "./routes";

// No post type exists yet, so the kit is exercised on a throwaway table shaped like one. It borrows
// the `resource_request` type name so the removal notice has words, which lets the test see that an
// author's own delete tells nobody.
const posts = sqliteTable("kit_posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  authorId: integer("author_id").notNull(),
  status: text("status").notNull(),
  phone: text("phone"),
  whatsapp: text("whatsapp"),
  messenger: text("messenger"),
  expiresAt: integer("expires_at").notNull(),
  deletedAt: integer("deleted_at"),
  deletedBy: integer("deleted_by"),
});
const TYPE = "resource_request";
const targets: SoftDeleteTargets = { [TYPE]: posts };

const db = () => getDb(env.DB);
let author: number;
let other: number;
let mod: number;
let admin: number;

/** A tiny app whose "session" is the x-user header: `id:role`. */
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
        programCode: null,
      });
    } else c.set("user", null);
    await next();
  });
  a.get("/:id/contact", ...contactRevealHandlers(posts));
  a.delete("/:id", ...authorDeleteHandlers(TYPE, targets));
  return a;
}
const call = (path: string, as: string | null, method = "GET") =>
  app().request(path, { method, headers: as ? { "x-user": as } : {} }, env);

const row = (id: number) =>
  env.DB.prepare("SELECT * FROM kit_posts WHERE id = ?").bind(id).first<{
    deleted_at: number | null;
    deleted_by: number | null;
  }>();
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

beforeAll(async () => {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS kit_posts (id integer PRIMARY KEY AUTOINCREMENT NOT NULL, author_id integer NOT NULL, status text NOT NULL, phone text, whatsapp text, messenger text, expires_at integer NOT NULL, deleted_at integer, deleted_by integer)",
  ).run();
});

beforeEach(async () => {
  for (const table of [
    "kit_posts",
    "reports",
    "notifications",
    "audit_log",
    "rate_limits",
    "sessions",
    "users",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  author = (await createTestUser(db())).id;
  other = (await createTestUser(db())).id;
  mod = (await createTestUser(db(), { role: "mod" })).id;
  admin = (await createTestUser(db(), { role: "admin" })).id;
  await env.DB.prepare(
    "INSERT INTO kit_posts (id, author_id, status, phone, expires_at) VALUES (1, ?, 'published', '+8801712345678', 9e12), (2, ?, 'pending_review', '+8801712345678', 9e12)",
  )
    .bind(author, author)
    .run();
});

describe("contact reveal", () => {
  it("needs a login", async () => {
    expect((await call("/1/contact", null)).status).toBe(401);
  });

  it("returns the contacts of a visible post, with only the filled kinds", async () => {
    const res = await call("/1/contact", `${other}:student`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ phone: "+8801712345678" });
  });

  it("hides a held post from others, but not from its author or a mod", async () => {
    expect((await call("/2/contact", `${other}:student`)).status).toBe(404);
    expect((await call("/2/contact", `${author}:student`)).status).toBe(200);
    expect((await call("/2/contact", `${mod}:mod`)).status).toBe(200);
  });

  it("is a 404 for a missing, deleted or malformed id", async () => {
    await env.DB.prepare("UPDATE kit_posts SET deleted_at = 1 WHERE id = 1").run();
    expect((await call("/1/contact", `${other}:student`)).status).toBe(404);
    expect((await call("/99/contact", `${other}:student`)).status).toBe(404);
    expect((await call("/abc/contact", `${other}:student`)).status).toBe(404);
  });

  it("is rate-limited per user", async () => {
    for (let i = 0; i < limits.contactReveal.limit; i++) {
      expect((await call("/1/contact", `${other}:student`)).status).toBe(200);
    }
    const res = await call("/1/contact", `${other}:student`);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).not.toBeNull();
    expect((await call("/1/contact", `${author}:student`)).status).toBe(200);
  });
});

describe("author delete", () => {
  it("lets only the author delete, as a soft delete with reason author", async () => {
    expect((await call("/1", null, "DELETE")).status).toBe(401);
    expect((await call("/1", `${other}:student`, "DELETE")).status).toBe(404);
    expect((await row(1))?.deleted_at).toBeNull();

    expect((await call("/1", `${author}:student`, "DELETE")).status).toBe(200);
    expect((await row(1))?.deleted_by).toBe(author);
    const audit = await env.DB.prepare("SELECT actor, action, reason FROM audit_log").first();
    expect(audit).toEqual({ actor: String(author), action: "soft_delete", reason: "author" });

    // Gone for everyone, and a second delete is a 404.
    expect((await call("/1/contact", `${other}:student`)).status).toBe(404);
    expect((await call("/1", `${author}:student`, "DELETE")).status).toBe(404);
  });

  it("tells the author nothing, while a mod removal does", async () => {
    await call("/1", `${author}:student`, "DELETE");
    expect(await count("notifications")).toBe(0);
    await softDelete(
      db(),
      { actor: mod, targetType: TYPE, targetId: 2, reason: "spam" },
      { targets },
    );
    expect(await count("notifications")).toBe(1);
  });

  it("cannot be reversed by an admin, but a mod removal can", async () => {
    await call("/1", `${author}:student`, "DELETE");
    await softDelete(
      db(),
      { actor: mod, targetType: TYPE, targetId: 2, reason: "spam" },
      { targets },
    );
    const rows = (
      await env.DB.prepare("SELECT id, target_id FROM audit_log ORDER BY id").all<{
        id: number;
        target_id: string;
      }>()
    ).results;
    const reason = "undo";
    expect(await reverse(db(), { auditId: rows[0].id, actor: admin, reason }, { targets })).toEqual(
      { ok: false, reason: "not_reversible" },
    );
    expect((await row(1))?.deleted_by).toBe(author);
    expect(
      (await reverse(db(), { auditId: rows[1].id, actor: admin, reason }, { targets })).ok,
    ).toBe(true);
  });
});

describe("purge rule", () => {
  const WINDOW = limits.authorDeletePurgeMs;

  it("keeps a post with an open report until the report is closed", async () => {
    await call("/1", `${author}:student`, "DELETE");
    await env.DB.prepare("UPDATE kit_posts SET deleted_at = 1000 WHERE id = 1").run();
    const created = await reportsRepo(db()).create({
      targetType: TYPE,
      targetId: "1",
      reporterId: other,
      reason: "scam",
      createdAt: 1,
    });
    const due = authorDeletedBefore(posts, 1000 + WINDOW + 1);

    expect(await purgeDue(db(), posts, TYPE, due)).toBe(0);
    expect(await row(1)).not.toBeNull();

    if (created.ok) await reportsRepo(db()).resolve(created.id, "resolved", mod, null, 2);
    expect(await purgeDue(db(), posts, TYPE, due)).toBe(1);
    expect(await row(1)).toBeNull();
  });

  it("waits for the window, and never takes a mod removal as an author delete", async () => {
    await softDelete(
      db(),
      { actor: mod, targetType: TYPE, targetId: 1, reason: "spam" },
      { targets, now: 1000 },
    );
    expect(await purgeDue(db(), posts, TYPE, authorDeletedBefore(posts, 9e12))).toBe(0);

    await call("/2", `${author}:student`, "DELETE");
    expect(await purgeDue(db(), posts, TYPE, authorDeletedBefore(posts, 1))).toBe(0);
    expect(await purgeDue(db(), posts, TYPE, authorDeletedBefore(posts, 9e12))).toBe(1);
  });

  it("filters expired posts out of a feed query", async () => {
    const live = await db()
      .select({ id: posts.id })
      .from(posts)
      .where(notExpired(posts.expiresAt, 1e13));
    expect(live).toHaveLength(0);
  });
});
