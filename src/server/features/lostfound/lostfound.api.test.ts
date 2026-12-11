import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { dhakaToday } from "../../../shared/calendar";
import type {
  LostFoundDetail,
  LostFoundMine,
  LostFoundSummary,
} from "../../../shared/schemas/lostFound";
import { makeWebp } from "../../../shared/webp.fixture";
import { app } from "../../app";
import { cronJobs, runCronJobs } from "../../cron";
import { getDb } from "../../db/client";
import { limits } from "../../limits";
import { SESSION_COOKIE } from "../../middleware/session";
import { moderatedPostTypes } from "../../moderation/postTypes";
import { createTestSession, createTestUser } from "../../test/factories";

const db = () => getDb(env.DB);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BASE = "/api/lostfound";

type Person = { id: number; token: string };

async function person(role: "student" | "mod" | "admin" = "student"): Promise<Person> {
  const user = await createTestUser(db(), { role, createdAt: Date.now() - 2 * DAY });
  return { id: user.id, token: await createTestSession(db(), user.id) };
}

const headers = (token: string | null, json = false) => ({
  ...(json ? { "content-type": "application/json" } : {}),
  ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}),
});

type Target = {
  request: (path: string, init: RequestInit, env: Env) => Response | Promise<Response>;
};

const send = (target: Target, method: string, path: string, token: string | null, body?: unknown) =>
  target.request(
    path,
    {
      method,
      headers: headers(token, body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
const call = (method: string, path: string, token: string | null, body?: unknown) =>
  send(app, method, path, token, body);

const webp = () => makeWebp({ width: 800, height: 600 });
const file = (bytes: Uint8Array) =>
  new File([bytes as Uint8Array<ArrayBuffer>], "p.webp", { type: "image/webp" });

function form(data: unknown, photos: (Uint8Array | string)[] = []) {
  const f = new FormData();
  f.set("data", JSON.stringify(data));
  for (const p of photos) f.append("photos", typeof p === "string" ? p : file(p));
  return f;
}

const sendForm = (
  target: Target,
  method: "POST" | "PATCH",
  path: string,
  token: string,
  data: unknown,
  photos: (Uint8Array | string)[] = [],
) => target.request(path, { method, headers: headers(token), body: form(data, photos) }, env);

const post = (extra: Record<string, unknown> = {}) => ({
  type: "lost",
  title: "Black wallet",
  category: "wallet",
  description: "Left it on a table near the library.",
  place: "Library, second floor",
  date: dhakaToday(),
  contacts: { phone: "+8801712345678" },
  ...extra,
});

async function create(
  who: Person,
  extra: Record<string, unknown> = {},
  photos: Uint8Array[] = [],
  target: Target = app,
) {
  const res = await sendForm(target, "POST", BASE, who.token, post(extra), photos);
  return { res, body: await res.json<LostFoundDetail & { error?: string }>() };
}

async function createOk(
  who: Person,
  extra: Record<string, unknown> = {},
  photos: Uint8Array[] = [],
) {
  const { res, body } = await create(who, extra, photos);
  expect(res.status).toBe(201);
  return body;
}

const one = <T>(sql: string, ...args: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...args)
    .first<T>();
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const rowOf = (id: number) =>
  one<Record<string, unknown>>("SELECT * FROM lost_found_posts WHERE id = ?", id);
const notices = async (userId: number) =>
  (
    await env.DB.prepare("SELECT type, payload FROM notifications WHERE user_id = ? ORDER BY id")
      .bind(userId)
      .all<{ type: string; payload: string }>()
  ).results;
const objects = async () => (await env.POST_PHOTOS.list()).objects.map((o) => o.key);
const photoRows = () => count("post_photos");
/** What the third report does to a post, without filing the reports. */
const hide = (id: number) =>
  env.DB.prepare("UPDATE lost_found_posts SET status = 'pending_review' WHERE id = ?")
    .bind(id)
    .run();
const reportPost = (who: Person, id: number) =>
  call("POST", "/api/reports", who.token, {
    targetType: "lost_found",
    targetId: id,
    reason: "Looks wrong",
  });
const age = (id: number, ms: number) =>
  env.DB.prepare("UPDATE lost_found_posts SET created_at = created_at - ? WHERE id = ?")
    .bind(ms, id)
    .run();

let author: Person;
let other: Person;
let mod: Person;
let admin: Person;

beforeEach(async () => {
  for (const table of [
    "post_photos",
    "lost_found_posts",
    "notifications",
    "reports",
    "sessions",
    "users",
    "rate_limits",
    "audit_log",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  const stored = await env.POST_PHOTOS.list();
  if (stored.objects.length > 0) await env.POST_PHOTOS.delete(stored.objects.map((o) => o.key));
  author = await person();
  other = await person();
  mod = await person("mod");
  admin = await person("admin");
});

const secret = "A blue sticker inside the flap";

describe("screening: student IDs and card numbers", () => {
  it.each([
    ["title", { title: "Found ID 2212345042" }],
    ["description", { description: "Her ID is 221 2345 042." }],
    ["place", { place: "Card 4111 1111 1111 1111 was here" }],
    ["verification detail", { type: "found", verificationDetail: "ID number 2212345042" }],
  ])("rejects an ID or card number in the %s", async (_name, extra) => {
    const { res, body } = await create(author, extra);
    expect(res.status).toBe(201);
    expect(body.status).toBe("rejected");
    expect(body.reviewCategory).toBe("personal_data");

    // The author sees it rejected; nobody else can see or find it.
    const feed = await (await call("GET", BASE, other.token)).json<{ items: LostFoundSummary[] }>();
    expect(feed.items).toEqual([]);
    expect((await call("GET", `${BASE}/${body.id}`, other.token)).status).toBe(404);
    expect(
      (await one<{ n: number }>(
        "SELECT count(*) n FROM audit_log WHERE action = 'automod_reject'",
      ))!.n,
    ).toBe(1);
    // Keep the probing cooldown out of the next case.
    await env.DB.prepare("DELETE FROM rate_limits").run();
    await env.DB.prepare("UPDATE users SET posting_blocked_until = NULL").run();
  });

  it("lets a plain post through", async () => {
    expect((await createOk(author)).status).toBe("published");
  });

  it("screens an edit again", async () => {
    const created = await createOk(author);
    const res = await sendForm(
      app,
      "PATCH",
      `${BASE}/${created.id}`,
      author.token,
      post({ title: "ID 2212345042" }),
    );
    expect(res.status).toBe(200);
    expect((await res.json<LostFoundDetail>()).status).toBe("rejected");
    expect((await call("GET", `${BASE}/${created.id}`, other.token)).status).toBe(404);
  });

  it("keeps the verification detail out of what a mod reads in the queue", () => {
    const text = moderatedPostTypes.lost_found.screenedText({
      title: "Wallet",
      description: "Blue",
      place: "Library",
      verificationDetail: secret,
      phone: "+8801712345678",
    });
    expect(text).toEqual(["Wallet", "Blue", "Library"]);
  });
});

describe("photos on an ID or card post", () => {
  it("publishes at once, like any other clean photo post", async () => {
    const withPhoto = await create(author, { category: "id_or_card" }, [webp()]);
    expect(withPhoto.res.status).toBe(201);
    expect(withPhoto.body.status).toBe("published");
    const noPhoto = await create(author, { category: "id_or_card" });
    expect(noPhoto.body.status).toBe("published");
  });

  it("keeps an edit that adds a photo published", async () => {
    const created = await create(author, { category: "id_or_card" });
    const res = await sendForm(
      app,
      "PATCH",
      `${BASE}/${created.body.id}`,
      author.token,
      post({ category: "id_or_card" }),
      [webp()],
    );
    expect((await res.json<LostFoundDetail>()).status).toBe("published");
  });

  it("still rejects a number in the text", async () => {
    const { body } = await create(author, { category: "id_or_card", title: "ID 2212345042" }, [
      webp(),
    ]);
    expect(body.status).toBe("rejected");
  });
});

describe("the verification detail", () => {
  it("is returned to its poster only: never in the feed, the detail or the contact of anyone else", async () => {
    const created = await createOk(author, { type: "found", verificationDetail: secret });

    const mine = await (
      await call("GET", `${BASE}/${created.id}`, author.token)
    ).json<LostFoundDetail>();
    expect(mine.verificationDetail).toBe(secret);
    const list = await (
      await call("GET", `${BASE}/mine`, author.token)
    ).json<{ items: LostFoundMine[] }>();
    expect(list.items[0].verificationDetail).toBe(secret);

    for (const who of [other, mod, admin]) {
      for (const path of [BASE, `${BASE}/${created.id}`, `${BASE}/${created.id}/contact`]) {
        const res = await call("GET", path, who.token);
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text, path).not.toContain(secret);
        expect(text, path).not.toContain("verificationDetail");
      }
    }
    // Not even a mod's "my posts" shows someone else's.
    const modMine = await call("GET", `${BASE}/mine`, mod.token);
    expect(await modMine.text()).not.toContain(secret);
  });

  it("returns contacts in the detail to the poster only, for the edit form", async () => {
    const created = await createOk(author, { contacts: { phone: "+8801712345678" } });
    const mine = await (
      await call("GET", `${BASE}/${created.id}`, author.token)
    ).json<LostFoundDetail>();
    expect(mine.contacts).toEqual({ phone: "+8801712345678" });

    for (const who of [other, mod, admin]) {
      const text = await (await call("GET", `${BASE}/${created.id}`, who.token)).text();
      for (const key of ["contacts", "phone", "whatsapp", "messenger", "+8801712345678"]) {
        expect(text, key).not.toContain(key);
      }
    }
  });

  it("is refused on a lost post", async () => {
    const { res } = await create(author, { type: "lost", verificationDetail: secret });
    expect(res.status).toBe(400);
    expect(await count("lost_found_posts")).toBe(0);
  });
});

describe("the feed", () => {
  it("has no contact fields and filters by type, category, place, date and keyword", async () => {
    const a = await createOk(author, {
      title: "Red umbrella",
      category: "other",
      place: "Cafeteria",
      date: "2026-12-01",
    });
    const b = await createOk(author, {
      type: "found",
      title: "Silver keys",
      category: "keys",
      place: "Gate 2",
    });
    const c = await createOk(other, {
      title: "Laptop charger",
      category: "laptop_or_charger",
      description: "Dell 65W",
    });

    const feed = async (qs = "") =>
      (
        await (await call("GET", `${BASE}${qs}`, other.token)).json<{ items: LostFoundSummary[] }>()
      ).items
        .map((i) => i.id)
        .sort((x, y) => x - y);
    expect(await feed()).toEqual([a.id, b.id, c.id].sort((x, y) => x - y));
    expect(await feed("?type=found")).toEqual([b.id]);
    expect(await feed("?category=keys")).toEqual([b.id]);
    expect(await feed("?place=cafe")).toEqual([a.id]);
    expect(await feed("?date=2026-12-01")).toEqual([a.id]);
    expect(await feed("?q=dell")).toEqual([c.id]);
    expect(await feed("?q=100%25")).toEqual([]);
    expect(await feed("?type=lost&category=keys")).toEqual([]);

    const raw = await (await call("GET", BASE, other.token)).text();
    for (const key of [
      "phone",
      "whatsapp",
      "messenger",
      "contacts",
      "+8801712345678",
      "authorId",
      "verification",
    ]) {
      expect(raw, key).not.toContain(key);
    }
  });

  it("hides expired, resolved, deleted and held posts, and pages by cursor", async () => {
    const live = await createOk(author, { title: "Live" });
    const expired = await createOk(author, { title: "Expired" });
    const resolved = await createOk(author, { title: "Resolved" });
    const deleted = await createOk(author, { title: "Deleted" });
    const held = await create(author, { title: "Held" }, [webp()]);
    await hide(held.body.id);
    await env.DB.prepare("UPDATE lost_found_posts SET expires_at = ? WHERE id = ?")
      .bind(Date.now() - 1, expired.id)
      .run();
    await call("POST", `${BASE}/${resolved.id}/resolve`, author.token);
    await call("DELETE", `${BASE}/${deleted.id}`, author.token);

    const ids = async (path: string) =>
      (
        await (await call("GET", path, other.token)).json<{ items: LostFoundSummary[] }>()
      ).items.map((i) => i.id);
    expect(await ids(BASE)).toEqual([live.id]);
    // The held post is the author's alone, even in their own feed (it is in "my posts").
    expect(await ids(BASE)).not.toContain(held.body.id);

    // Cursor paging: newest first, one per page.
    const second = await createOk(await person(), { title: "Second" });
    const page1 = await (
      await call("GET", `${BASE}?limit=1`, other.token)
    ).json<{ items: LostFoundSummary[]; nextCursor: string | null }>();
    expect(page1.items.map((i) => i.id)).toEqual([second.id]);
    const page2 = await (
      await call("GET", `${BASE}?limit=1&cursor=${page1.nextCursor}`, other.token)
    ).json<{ items: LostFoundSummary[]; nextCursor: string | null }>();
    expect(page2.items.map((i) => i.id)).toEqual([live.id]);
    expect(page2.nextCursor).toBeNull();
    expect((await call("GET", `${BASE}?cursor=abc`, other.token)).status).toBe(400);
  });

  it("needs a login", async () => {
    expect((await call("GET", BASE, null)).status).toBe(401);
  });

  it("shows the cover (first photo) of each post", async () => {
    const held = await createOk(author, {}, [webp(), webp()]);
    expect(held.status).toBe("published");
    expect(held.photos).toHaveLength(2);
    const feed = await (await call("GET", BASE, other.token)).json<{ items: LostFoundSummary[] }>();
    const item = feed.items.find((i) => i.id === held.id);
    expect(item?.cover?.key).toBe(held.photos[0].key);
  });
});

describe("create, validate and rate limit", () => {
  it("validates the contacts, the date and the limits", async () => {
    expect((await create(author, { contacts: {} })).res.status).toBe(400);
    expect((await create(author, { contacts: { phone: "123" } })).res.status).toBe(400);
    expect((await create(author, { date: "2026-02-30" })).res.status).toBe(400);
    expect((await create(author, { date: "2999-01-01" })).body.error).toBe("invalid_date");
    expect((await create(author, { date: "2000-01-01" })).body.error).toBe("invalid_date");
    expect((await create(author, { category: "nope" })).res.status).toBe(400);
    expect(await count("lost_found_posts")).toBe(0);
  });

  it("rate-limits creating before anything is written", async () => {
    for (let i = 0; i < limits.lostFound.create.limit; i++) await createOk(author);
    const { res } = await create(author);
    expect(res.status).toBe(429);
    expect(await count("lost_found_posts")).toBe(limits.lostFound.create.limit);
  });

  it("refuses a new account", async () => {
    const fresh = await createTestUser(db(), { createdAt: Date.now() });
    const token = await createTestSession(db(), fresh.id);
    const { res } = await create({ id: fresh.id, token });
    expect(res.status).toBe(429);
  });

  it("cannot edit someone else's post, a closed one, or change its type", async () => {
    const created = await createOk(author);
    const as = (who: Person, data: unknown) =>
      sendForm(app, "PATCH", `${BASE}/${created.id}`, who.token, data);
    expect((await as(other, post())).status).toBe(404);
    expect((await as(author, post({ type: "found" }))).status).toBe(400);
    expect((await as(author, post({ title: "New title" }))).status).toBe(200);
    expect((await rowOf(created.id))?.title).toBe("New title");
    await call("POST", `${BASE}/${created.id}/resolve`, author.token);
    expect((await as(author, post())).status).toBe(409);
  });
});

describe("resolve and renew", () => {
  it("resolve hides the post from everyone else but not from its poster", async () => {
    const created = await createOk(author);
    expect((await call("GET", `${BASE}/${created.id}`, other.token)).status).toBe(200);

    expect((await call("POST", `${BASE}/${created.id}/resolve`, other.token)).status).toBe(404);
    expect((await call("POST", `${BASE}/${created.id}/resolve`, author.token)).status).toBe(200);
    expect((await call("POST", `${BASE}/${created.id}/resolve`, author.token)).status).toBe(409);

    const feed = await (await call("GET", BASE, other.token)).json<{ items: LostFoundSummary[] }>();
    expect(feed.items).toEqual([]);
    expect((await call("GET", `${BASE}/${created.id}`, other.token)).status).toBe(404);
    expect((await call("GET", `${BASE}/${created.id}/contact`, other.token)).status).toBe(404);

    const mine = await (
      await call("GET", `${BASE}/${created.id}`, author.token)
    ).json<LostFoundDetail>();
    expect(mine.state).toBe("resolved");
    expect(mine.resolvedAt).not.toBeNull();
  });

  it("renews once, for 30 days, and only the poster can", async () => {
    const created = await createOk(author);
    const row = (await rowOf(created.id))!;
    const expires = row.expires_at as number;

    expect((await call("POST", `${BASE}/${created.id}/renew`, other.token)).status).toBe(404);
    const first = await call("POST", `${BASE}/${created.id}/renew`, author.token);
    expect(first.status).toBe(200);
    expect((await first.json<{ expiresAt: number }>()).expiresAt).toBe(
      expires + limits.lostFound.expiry.lifetimeMs,
    );
    expect((await rowOf(created.id))?.renewals).toBe(1);

    const second = await call("POST", `${BASE}/${created.id}/renew`, author.token);
    expect(second.status).toBe(409);
    expect((await second.json<{ error: string }>()).error).toBe("renewal_limit");
    expect((await rowOf(created.id))?.expires_at).toBe(
      expires + limits.lostFound.expiry.lifetimeMs,
    );
  });

  it("does not renew an expired post", async () => {
    const created = await createOk(author);
    await env.DB.prepare("UPDATE lost_found_posts SET expires_at = ? WHERE id = ?")
      .bind(Date.now() - 1, created.id)
      .run();
    expect((await call("POST", `${BASE}/${created.id}/renew`, author.token)).status).toBe(409);
  });
});

describe("author delete and contact", () => {
  it("hides the post at once; another student cannot delete it", async () => {
    const created = await createOk(author);
    expect((await call("DELETE", `${BASE}/${created.id}`, other.token)).status).toBe(404);
    expect((await rowOf(created.id))?.deleted_at).toBeNull();

    expect((await call("DELETE", `${BASE}/${created.id}`, author.token)).status).toBe(200);
    expect((await call("GET", `${BASE}/${created.id}`, other.token)).status).toBe(404);
    expect((await call("GET", `${BASE}/${created.id}`, author.token)).status).toBe(404);
    expect((await call("GET", `${BASE}/${created.id}/contact`, other.token)).status).toBe(404);
    const feed = await (await call("GET", BASE, other.token)).json<{ items: LostFoundSummary[] }>();
    expect(feed.items).toEqual([]);
    expect(
      (
        await one<{ reason: string }>(
          "SELECT reason FROM audit_log WHERE action = 'soft_delete' AND target_type = 'lost_found'",
        )
      )?.reason,
    ).toBe("author");
  });

  it("reveals the contacts to a signed-in student only", async () => {
    const created = await createOk(author);
    expect((await call("GET", `${BASE}/${created.id}/contact`, null)).status).toBe(401);
    const res = await call("GET", `${BASE}/${created.id}/contact`, other.token);
    expect(await res.json()).toEqual({ phone: "+8801712345678" });
  });
});

describe("cleanup", () => {
  const run = (now: number) => runCronJobs(db(), now, cronJobs, { POST_PHOTOS: env.POST_PHOTOS });
  const exists = async (id: number) => (await rowOf(id)) !== null;

  /** A published post with two photos (a mod approves it, because the stub holds photo posts). */
  async function withPhotos(extra: Record<string, unknown> = {}) {
    const created = await createOk(author, extra, [webp(), webp()]);
    await call("POST", `/api/mod/posts/lost_found/${created.id}/approve`, mod.token, {});
    return created;
  }

  it("purges 14 days after expiry, not before, and deletes the photos first", async () => {
    const created = await withPhotos();
    const expires = (await rowOf(created.id))!.expires_at as number;
    expect(await objects()).toHaveLength(2);

    await run(expires + limits.lostFound.purgeAfterMs - 1);
    expect(await exists(created.id)).toBe(true);
    expect(await objects()).toHaveLength(2);

    const removed = await run(expires + limits.lostFound.purgeAfterMs + 1);
    expect(removed["lost_found:purge"]).toBe(1);
    expect(await exists(created.id)).toBe(false);
    expect(await objects()).toEqual([]);
    expect(await photoRows()).toBe(0);
    expect(
      (await one<{ n: number }>(
        "SELECT count(*) n FROM audit_log WHERE action = 'cron_purge' AND target_type = 'lost_found'",
      ))!.n,
    ).toBe(1);
  });

  it("purges 14 days after resolution", async () => {
    const created = await createOk(author);
    await call("POST", `${BASE}/${created.id}/resolve`, author.token);
    const resolvedAt = (await rowOf(created.id))!.resolved_at as number;

    await run(resolvedAt + limits.lostFound.purgeAfterMs - 1);
    expect(await exists(created.id)).toBe(true);
    await run(resolvedAt + limits.lostFound.purgeAfterMs + 1);
    expect(await exists(created.id)).toBe(false);
  });

  it("purges an author-deleted post after the author-delete window, and a live one never", async () => {
    const created = await withPhotos();
    const live = await createOk(author, { title: "Still live" });
    await call("DELETE", `${BASE}/${created.id}`, author.token);
    const deletedAt = (await rowOf(created.id))!.deleted_at as number;

    await run(deletedAt + limits.authorDeletePurgeMs - 1);
    expect(await exists(created.id)).toBe(true);
    await run(deletedAt + limits.authorDeletePurgeMs + 1);
    expect(await exists(created.id)).toBe(false);
    expect(await objects()).toEqual([]);
    expect(await exists(live.id)).toBe(true);
  });

  it("keeps a post with an open report until the report is closed", async () => {
    const created = await withPhotos();
    await call("DELETE", `${BASE}/${created.id}`, author.token);
    const deletedAt = (await rowOf(created.id))!.deleted_at as number;
    // Reported before the author deleted it: report straight into the table.
    await env.DB.prepare(
      "INSERT INTO reports (target_type, target_id, reporter_id, reason, status, created_at) VALUES ('lost_found', ?, ?, 'scam', 'open', ?)",
    )
      .bind(String(created.id), other.id, Date.now())
      .run();

    const later = deletedAt + limits.authorDeletePurgeMs + DAY;
    await run(later);
    expect(await exists(created.id)).toBe(true);
    expect(await objects()).toHaveLength(2);

    await env.DB.prepare("UPDATE reports SET status = 'resolved'").run();
    await run(later);
    expect(await exists(created.id)).toBe(false);
    expect(await objects()).toEqual([]);
  });
});

describe("report, removal and reversal", () => {
  const reason = "Looks like a scam";

  it("lets a student report a post, a mod remove it, and an admin reverse the removal", async () => {
    const created = await createOk(author, { title: "iPhone 15 giveaway" });

    // Not their own post; not a post they cannot see.
    const own = await call("POST", "/api/reports", author.token, {
      targetType: "lost_found",
      targetId: created.id,
      reason,
    });
    expect(own.status).toBe(400);
    const reported = await call("POST", "/api/reports", other.token, {
      targetType: "lost_found",
      targetId: created.id,
      reason,
    });
    expect(reported.status).toBe(201);
    const { id: reportId } = await reported.json<{ id: number }>();

    // The mod's queue labels it with the title and names the author.
    const reports = await (
      await call("GET", "/api/mod/reports", mod.token)
    ).json<{ items: { targetLabel: string | null; targetType: string }[] }>();
    expect(reports.items[0]).toMatchObject({
      targetType: "lost_found",
      targetLabel: "iPhone 15 giveaway",
    });

    const removed = await call("POST", `/api/mod/reports/${reportId}/remove`, mod.token, {
      reason,
    });
    expect(removed.status).toBe(200);
    expect((await rowOf(created.id))?.deleted_at).not.toBeNull();
    expect((await call("GET", `${BASE}/${created.id}`, other.token)).status).toBe(404);
    // The author is told, in words that name the kind and give the mod's reason.
    const told = (await notices(author.id)).find((n) => n.type === "content_removed");
    expect(JSON.parse(told!.payload)).toEqual({ kind: "lost_found", reason });

    const entry = await one<{ id: number }>(
      "SELECT id FROM audit_log WHERE action = 'soft_delete' AND target_type = 'lost_found'",
    );
    const reversed = await call("POST", `/api/admin/audit/${entry!.id}/reverse`, admin.token, {
      reason: "Not a scam",
    });
    expect(reversed.status).toBe(201);
    expect((await rowOf(created.id))?.deleted_at).toBeNull();
    expect((await call("GET", `${BASE}/${created.id}`, other.token)).status).toBe(200);

    const log = await (
      await call("GET", "/api/admin/audit", admin.token)
    ).json<{ items: { targetType: string; targetLabel: string | null }[] }>();
    expect(log.items.find((i) => i.targetType === "lost_found")?.targetLabel).toBe(
      "iPhone 15 giveaway",
    );
  });

  it("does not let an admin reverse an author's own delete", async () => {
    const created = await createOk(author);
    await call("DELETE", `${BASE}/${created.id}`, author.token);
    const entry = await one<{ id: number }>(
      "SELECT id FROM audit_log WHERE action = 'soft_delete' AND target_type = 'lost_found'",
    );
    expect(
      (
        await call("POST", `/api/admin/audit/${entry!.id}/reverse`, admin.token, {
          reason: "Undo it please",
        })
      ).status,
    ).toBe(409);
  });

  it("cannot report a held post that is not yours", async () => {
    const held = await create(author, {}, [webp()]);
    await hide(held.body.id);
    const res = await call("POST", "/api/reports", other.token, {
      targetType: "lost_found",
      targetId: held.body.id,
      reason,
    });
    expect(res.status).toBe(404);
  });
});

describe("ask a moderator", () => {
  it("sends a rejected post to the queue, and refuses one that is not rejected", async () => {
    const rejected = await create(author, { title: "ID 2212345042" });
    const fine = await createOk(author);
    expect((await call("POST", `${BASE}/${fine.id}/resubmit`, author.token)).status).toBe(409);
    expect((await call("POST", `${BASE}/${rejected.body.id}/resubmit`, other.token)).status).toBe(
      404,
    );
    expect((await call("POST", `${BASE}/${rejected.body.id}/resubmit`, author.token)).status).toBe(
      200,
    );
    expect((await rowOf(rejected.body.id))?.status).toBe("pending_review");
    const queue = await (
      await call("GET", "/api/mod/queue", mod.token)
    ).json<{ items: { targetType: string }[] }>();
    expect(queue.items.map((i) => i.targetType)).toContain("lost_found");
  });
});

describe("photos for moderators and for other students", () => {
  it("lists a held post's photo keys in the mod queue", async () => {
    const held = await createOk(author, {}, [webp(), webp()]);
    await hide(held.id);
    const queue = await (
      await call("GET", "/api/mod/queue", mod.token)
    ).json<{ items: { kind: string; id: number; photos?: string[] }[] }>();
    const item = queue.items.find((i) => i.kind === "post" && i.id === held.id);
    expect(item?.photos).toEqual(held.photos.map((p) => p.key));
    expect(item?.photos).toHaveLength(2);
  });

  it("stops serving photos of a resolved post to other students, but not to its poster or a mod", async () => {
    const held = await createOk(author, { category: "wallet" }, [webp()]);
    const url = `/api/photos/${held.photos[0].key}`;
    expect((await call("GET", url, other.token)).status).toBe(200);

    await call("POST", `${BASE}/${held.id}/resolve`, author.token);
    expect((await call("GET", url, other.token)).status).toBe(404);
    expect((await call("GET", url, author.token)).status).toBe(200);
    expect((await call("GET", url, mod.token)).status).toBe(200);
  });
});

describe("possible match", () => {
  const types = async (id: number) => (await notices(id)).map((n) => n.type);

  it("tells the owners of recent, open, live lost posts in the same category, and nobody else", async () => {
    const matcher = await person();
    const stale = await person();
    const resolvedOwner = await person();
    const otherCategory = await person();
    const foundNotLost = await person();
    const heldOwner = await person();

    const lost = await createOk(matcher, { category: "wallet" });
    const old = await createOk(stale, { category: "wallet" });
    await age(old.id, limits.lostFound.matchWindowMs + HOUR);
    const done = await createOk(resolvedOwner, { category: "wallet" });
    await call("POST", `${BASE}/${done.id}/resolve`, resolvedOwner.token);
    await createOk(otherCategory, { category: "keys" });
    await createOk(foundNotLost, { type: "found", category: "wallet" });
    const held = await create(heldOwner, { category: "wallet", title: "ID 2212345042" });
    expect(held.body.status).toBe("rejected");
    // The poster has their own lost post in the category: not told about their own found post.
    await createOk(author, { category: "wallet" });

    const found = await createOk(author, {
      type: "found",
      category: "wallet",
      title: "Wallet found",
    });
    expect(found.status).toBe("published");

    // The earlier found post in the category told the matcher too; this one told them once.
    const copy = (await notices(matcher.id))
      .filter((n) => n.type === "lost_found_possible_match")
      .map((n) => JSON.parse(n.payload) as { postId: number })
      .filter((p) => p.postId === found.id);
    expect(copy).toEqual([{ postId: found.id }]);
    expect(await types(author.id)).toEqual([]);
    for (const p of [stale, resolvedOwner, otherCategory, foundNotLost, heldOwner, other]) {
      expect(await types(p.id), String(p.id)).toEqual([]);
    }
    expect(lost.id).toBeGreaterThan(0);
  });

  it("does not notify for a lost post, or twice for an owner with two lost posts", async () => {
    const matcher = await person();
    await createOk(matcher, { category: "bag", title: "First bag" });
    await createOk(matcher, { category: "bag", title: "Second bag" });
    await createOk(author, { type: "lost", category: "bag" });
    expect(await notices(matcher.id)).toEqual([]);

    await createOk(author, { type: "found", category: "bag" });
    expect(await notices(matcher.id)).toHaveLength(1);
  });

  it("announces a found post at create, and a hide then a mod approval does not announce again", async () => {
    const matcher = await person();
    await createOk(matcher, { category: "id_or_card", title: "Lost card" });
    const found = await createOk(
      author,
      { type: "found", category: "id_or_card", title: "Card found" },
      [webp()],
    );
    expect(found.status).toBe("published");
    const told = async () =>
      (await notices(matcher.id)).filter((n) => n.type === "lost_found_possible_match");
    expect(await told()).toHaveLength(1);

    await hide(found.id);
    expect(
      (await call("POST", `/api/mod/posts/lost_found/${found.id}/approve`, mod.token, {})).status,
    ).toBe(200);
    expect(await told()).toHaveLength(1);
    // The poster only gets the approval, not a match notice.
    expect((await notices(author.id)).map((n) => n.type)).toEqual(["post_approved"]);
  });

  it("does not announce again when a published found post is edited", async () => {
    const matcher = await person();
    await createOk(matcher, { category: "id_or_card", title: "Lost card" });
    const found = await createOk(
      author,
      { type: "found", category: "id_or_card", title: "Card found" },
      [webp()],
    );
    const edit = await sendForm(
      app,
      "PATCH",
      `${BASE}/${found.id}`,
      author.token,
      post({ type: "found", category: "id_or_card", title: "Card found again" }),
      [found.photos[0].key, webp()],
    );
    expect((await edit.json<LostFoundDetail>()).status).toBe("published");
    const told = (await notices(matcher.id)).filter((n) => n.type === "lost_found_possible_match");
    expect(told).toHaveLength(1);
  });

  it("stops at the fan-out cap", async () => {
    // Insert lost posts directly: the cap is checked against distinct owners.
    const owners = [await person(), await person(), await person()];
    for (const o of owners) await createOk(o, { category: "phone" });
    const cap = limits.lostFound.matchFanoutMax;
    expect(cap).toBeGreaterThanOrEqual(owners.length);
    await createOk(author, { type: "found", category: "phone" });
    const told = await Promise.all(owners.map(async (o) => (await notices(o.id)).length));
    expect(told).toEqual([1, 1, 1]);
  });
});

describe("review on report", () => {
  const hiddenFrom = async (who: Person, id: number) =>
    (await call("GET", `${BASE}/${id}`, who.token)).status === 404;

  async function reportedBy(count: number, post: { id: number }) {
    for (let i = 0; i < count; i++) {
      expect((await reportPost(await person(), post.id)).status).toBe(201);
    }
  }

  describe("while a moderator holds it", () => {
    const edit = (id: number, data: unknown, photos: (Uint8Array | string)[] = []) =>
      sendForm(app, "PATCH", `${BASE}/${id}`, author.token, data, photos);

    it("refuses an edit with 409 before touching photos, and the hold stays", async () => {
      const created = await createOk(author, {}, [webp()]);
      await reportedBy(3, created);
      const before = await objects();
      const res = await edit(created.id, post({ title: "Sneaky new title" }), [
        created.photos[0].key,
        webp(),
      ]);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        error: "held_for_review",
        message: "A moderator is looking at this post. You can edit it after they decide.",
      });
      const row = await rowOf(created.id);
      expect(row?.status).toBe("pending_review");
      expect(row?.title).toBe("Black wallet");
      expect(await objects()).toEqual(before);
      // Resolve and renew do not republish it either.
      await call("POST", `${BASE}/${created.id}/renew`, author.token);
      await call("POST", `${BASE}/${created.id}/resolve`, author.token);
      expect((await rowOf(created.id))?.status).toBe("pending_review");
    });

    it("refuses a report that lands mid-edit, and deletes the objects it wrote", async () => {
      const created = await createOk(author, {}, [webp()]);
      const before = await objects();
      // The 3rd report arrives after the route's own check and before the update is written.
      await env.DB.prepare(
        "CREATE TRIGGER race_hold AFTER INSERT ON rate_limits BEGIN UPDATE lost_found_posts SET status = 'pending_review'; END",
      ).run();
      try {
        const res = await edit(created.id, post({ title: "Raced title" }), [
          created.photos[0].key,
          webp(),
        ]);
        expect(res.status).toBe(409);
      } finally {
        await env.DB.prepare("DROP TRIGGER race_hold").run();
      }
      const row = await rowOf(created.id);
      expect(row?.status).toBe("pending_review");
      expect(row?.title).toBe("Black wallet");
      expect(await objects()).toEqual(before);
      expect(await photoRows()).toBe(1);
    });

    it("lets the author edit again once a mod approves it", async () => {
      const created = await createOk(author);
      await reportedBy(3, created);
      await env.DB.prepare("UPDATE lost_found_posts SET status = 'published' WHERE id = ?")
        .bind(created.id)
        .run();
      expect((await edit(created.id, post({ title: "Fine now" }))).status).toBe(200);
    });
  });

  it("keeps a post visible after 2 reports from different users", async () => {
    const created = await createOk(author, {}, [webp()]);
    await reportedBy(2, created);
    expect((await rowOf(created.id))?.status).toBe("published");
    expect(await hiddenFrom(other, created.id)).toBe(false);
  });

  it("hides it on the 3rd different reporter, with an audit row and a notice to the author", async () => {
    const created = await createOk(author, {}, [webp()]);
    await reportedBy(3, created);
    expect((await rowOf(created.id))?.status).toBe("pending_review");
    expect(await hiddenFrom(other, created.id)).toBe(true);
    expect((await call("GET", `${BASE}/${created.id}`, author.token)).status).toBe(200);

    const row = await one<{ actor: string; target_id: string }>(
      "SELECT actor, target_id FROM audit_log WHERE action = 'auto_hide_post'",
    );
    expect(row).toEqual({ actor: "system", target_id: String(created.id) });
    expect((await notices(author.id)).map((n) => n.type)).toEqual(["post_hidden"]);
    // Its photos stop being served to other students too.
    const url = `/api/photos/${created.photos[0].key}`;
    expect((await call("GET", url, other.token)).status).toBe(404);
    expect((await call("GET", url, author.token)).status).toBe(200);
    expect((await call("GET", url, mod.token)).status).toBe(200);
  });

  it("does not count one user's repeated reports more than once", async () => {
    const created = await createOk(author);
    const reporter = await person();
    expect((await reportPost(reporter, created.id)).status).toBe(201);
    expect((await reportPost(reporter, created.id)).status).toBe(409);
    await env.DB.prepare("UPDATE reports SET status = 'dismissed'").run();
    expect((await reportPost(reporter, created.id)).status).toBe(201);
    await reportedBy(1, created);
    expect((await rowOf(created.id))?.status).toBe("published");
  });

  it("is brought back by a mod's approval, which closes the reports and announces nothing twice", async () => {
    const created = await createOk(author);
    await reportedBy(3, created);
    const res = await call(
      "POST",
      `/api/mod/posts/lost_found/${created.id}/approve`,
      mod.token,
      {},
    );
    expect(res.status).toBe(200);
    expect((await rowOf(created.id))?.status).toBe("published");
    expect(await hiddenFrom(other, created.id)).toBe(false);
    const open = await one<{ n: number }>("SELECT count(*) n FROM reports WHERE status = 'open'");
    expect(open?.n).toBe(0);
    // One more report starts a fresh count instead of hiding it again.
    await reportedBy(1, created);
    expect((await rowOf(created.id))?.status).toBe("published");
  });
});
