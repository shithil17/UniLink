import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { courseRoomKey } from "../../../shared/chatRooms";
import { chatNotificationsResult, chatPage, chatSendResult } from "../../../shared/schemas/chat";
import { chatMentionPayload, unreadCount } from "../../../shared/schemas/inbox";
import { currentTerm, type Term } from "../../../shared/terms";
import { fakePushSender } from "../../adapters/push";
import { app } from "../../app";
import { getDb } from "../../db/client";
import { chatMessages, chatRoomNotificationsOff, notifications } from "../../db/schema";
import { limits } from "../../limits";
import { SESSION_COOKIE } from "../../middleware/session";
import { createTestSession, createTestUser } from "../../test/factories";
import { notifyChatMentions } from "./mentions";
import { runCronJobs } from "../../cron";
import { purgeChatRoomSwitches } from "../../cron";

const db = () => getDb(env.DB);
const TERM = currentTerm();
const PAST: Term = { year: TERM.year - 1, season: TERM.season };
const CODE = "CSE327";
const ROOM = courseRoomKey(TERM, CODE);

type Person = { id: number; token: string; username: string };

async function person(over: { suffix?: string; bannedAt?: number; role?: "student" | "mod" } = {}) {
  const user = await createTestUser(db(), {
    role: over.role ?? "student",
    studentSuffix: over.suffix ?? "042",
    email: `p${Math.random().toString(36).slice(2)}@northsouth.edu`,
    ...(over.bannedAt === undefined ? {} : { bannedAt: over.bannedAt }),
  });
  return {
    id: user.id,
    token: await createTestSession(db(), user.id),
    username: user.username,
  } satisfies Person;
}

/** A student who has the course in this term's routine (or another term's). */
async function member(code = CODE, over: { term?: Term } = {}) {
  const p = await person();
  await enrol(p, code, over);
  return p;
}

async function enrol(p: Person, code: string, over: { term?: Term } = {}) {
  const term = over.term ?? TERM;
  await env.DB.prepare(
    `INSERT INTO routine_entries (user_id, term_year, term_season, course_code, section, days, start_minutes, end_minutes, room, faculty_initials, created_at)
     VALUES (?, ?, ?, ?, 1, 'MW', 480, 570, 'NAC501', 'XYZ', ?)`,
  )
    .bind(p.id, term.year, term.season, code, Date.now())
    .run();
}

const call = (method: string, path: string, token: string | null, body?: unknown, e = env) =>
  app.request(
    path,
    {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    e,
  );

const send = (p: Person, body: string, extra: Record<string, unknown> = {}, code = CODE, e = env) =>
  call(
    "POST",
    `/api/chat/messages?course=${code}`,
    p.token,
    { body, clientId: crypto.randomUUID(), ...extra },
    e,
  );

const rowsOf = (p: Person) =>
  db()
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, p.id), eq(notifications.type, "chat_mentioned")))
    .all();

const sw = (p: Person, on: boolean, code = CODE) =>
  call("PUT", `/api/chat/rooms/notifications?course=${code}`, p.token, { on });

/** Registers a push device for the person. */
async function device(p: Person) {
  const endpoint = `https://fcm.googleapis.com/fcm/send/dev-${p.id}-${Math.random()}`;
  const res = await call("POST", "/api/push/subscribe", p.token, {
    endpoint,
    keys: { p256dh: "BPk-test_p256dh", auth: "test_auth" },
  });
  expect(res.status).toBe(200);
  return endpoint;
}

/** Sends through the route, then returns the stored message id. */
async function sendId(p: Person, body: string, extra: Record<string, unknown> = {}) {
  const res = await send(p, body, extra);
  expect(res.status).toBe(201);
  const parsed = chatSendResult.parse(await res.json());
  if (parsed.status !== "published") throw new Error("not published");
  return parsed.message.id;
}

describe("mention and reply notifications", () => {
  it("notifies a member with exactly the three payload keys", async () => {
    const [ann, bob] = [await member(), await member()];
    const id = await sendId(ann, `hello @${bob.username}`);
    const rows = await rowsOf(bob);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toEqual({ roomKey: ROOM, messageId: id, reason: "mention" });
    expect(Object.keys(rows[0].payload).sort()).toEqual(["messageId", "reason", "roomKey"]);
    expect(chatMentionPayload.safeParse(rows[0].payload).success).toBe(true);
  });

  it("does not notify a non-member, the sender, or a banned member", async () => {
    const ann = await member();
    const outsider = await person();
    const bob = await member();
    const banned = await person({ bannedAt: Date.now() });
    await enrol(banned, CODE);
    await sendId(
      ann,
      `@${ann.username} @${outsider.username} @${banned.username} @${bob.username}`,
    );
    expect(await rowsOf(ann)).toHaveLength(0);
    expect(await rowsOf(outsider)).toHaveLength(0);
    expect(await rowsOf(banned)).toHaveLength(0);
    expect(await rowsOf(bob)).toHaveLength(1);
  });

  it("does not notify someone who had the course only in a past term, or a mod outside the course", async () => {
    const ann = await member();
    const past = await member(CODE, { term: PAST });
    const mod = await person({ role: "mod" });
    await sendId(ann, `@${past.username} @${mod.username}`);
    expect(await rowsOf(past)).toHaveLength(0);
    expect(await rowsOf(mod)).toHaveLength(0);
    // A mod whose own routine has the course is in the room like anyone.
    await enrol(mod, CODE);
    await sendId(ann, `@${mod.username} again`);
    expect(await rowsOf(mod)).toHaveLength(1);
  });

  it("counts a lab-section entry as being in the room", async () => {
    const ann = await member();
    const lab = await member(`${CODE}L`);
    await sendId(ann, `@${lab.username}`);
    expect(await rowsOf(lab)).toHaveLength(1);
  });

  it("notifies the author of a replied-to message, and a mention in the same message wins once", async () => {
    const [ann, bob, cy] = [await member(), await member(), await member()];
    const first = await sendId(bob, "question");
    await sendId(ann, "plain reply", { replyToId: first });
    expect((await rowsOf(bob)).map((r) => r.payload.reason)).toEqual(["reply"]);

    const second = await sendId(cy, "another question");
    await sendId(ann, `@${cy.username} both`, { replyToId: second });
    const rows = await rowsOf(cy);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload.reason).toBe("mention");
  });

  it("lets an unread row stop another in that room, until it is read; another room does not block", async () => {
    const [ann, bob] = [await member(), await member()];
    await enrol(bob, "CSE115");
    await enrol(ann, "CSE115");
    await sendId(ann, `@${bob.username} one`);
    await sendId(ann, `@${bob.username} two`);
    expect(await rowsOf(bob)).toHaveLength(1);

    // Another room is its own row.
    expect((await send(ann, `@${bob.username} elsewhere`, {}, "CSE115")).status).toBe(201);
    expect(await rowsOf(bob)).toHaveLength(2);

    // Reading the first lets the next through.
    const [first] = await rowsOf(bob);
    expect((await call("POST", `/api/inbox/${first.id}/read`, bob.token)).status).toBe(200);
    await sendId(ann, `@${bob.username} three`);
    expect(await rowsOf(bob)).toHaveLength(3);
  });

  it("sends no push for a skipped row", async () => {
    const [ann, bob] = [await member(), await member()];
    await device(bob);
    const fake = fakePushSender();
    const msg = (id: number) => ({ id, body: `@${bob.username}`, replyToId: null });
    const room = { kind: "course", key: ROOM, code: CODE } as const;
    await notifyChatMentions(db(), fake, room, ann.id, msg(1));
    await notifyChatMentions(db(), fake, room, ann.id, msg(2));
    expect(fake.sent).toHaveLength(1);
    expect(await rowsOf(bob)).toHaveLength(1);
  });

  it("stops the inbox row and the push with the switch off, and restores them when it is back on", async () => {
    const [ann, bob] = [await member(), await member()];
    await device(bob);
    const fake = fakePushSender();
    const room = { kind: "course", key: ROOM, code: CODE } as const;
    const msg = (id: number) => ({ id, body: `@${bob.username}`, replyToId: null });

    expect((await sw(bob, false)).status).toBe(200);
    await notifyChatMentions(db(), fake, room, ann.id, msg(1));
    await sendId(ann, `@${bob.username} via the route`);
    expect(await rowsOf(bob)).toHaveLength(0);
    expect(fake.sent).toHaveLength(0);

    const on = await sw(bob, true);
    expect(chatNotificationsResult.parse(await on.json())).toEqual({ on: true });
    await notifyChatMentions(db(), fake, room, ann.id, msg(2));
    expect(await rowsOf(bob)).toHaveLength(1);
    expect(fake.sent).toHaveLength(1);
  });

  it("sends nothing for a held or a refused message, and nothing when a mod approves the held one", async () => {
    const [ann, bob] = [await member(), await member()];
    const held = await send(ann, `@${bob.username} held`, {}, CODE, {
      ...env,
      SCREEN_FORCE_REVIEW: "1",
    });
    expect(held.status).toBe(202);
    const refused = await send(ann, `@${bob.username} see http://insecure.example/x`);
    expect(refused.status).toBe(422);
    expect(await rowsOf(bob)).toHaveLength(0);

    const mod = await person({ role: "mod" });
    const heldRow = await db()
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(and(eq(chatMessages.authorId, ann.id), eq(chatMessages.status, "pending_review")))
      .get();
    expect(heldRow).toBeDefined();
    const approved = await call(
      "POST",
      `/api/mod/posts/chat_message/${heldRow!.id}/approve`,
      mod.token,
      {},
    );
    expect(approved.status).toBe(200);
    expect(await rowsOf(bob)).toHaveLength(0);
  });

  it("sends nothing more for a retry of the same message", async () => {
    const [ann, bob] = [await member(), await member()];
    const clientId = crypto.randomUUID();
    expect((await send(ann, `@${bob.username}`, { clientId })).status).toBe(201);
    const [row] = await rowsOf(bob);
    // Read it, so only the retry's own rule could add another.
    await call("POST", `/api/inbox/${row.id}/read`, bob.token);
    expect((await send(ann, `@${bob.username}`, { clientId })).status).toBe(201);
    expect(await rowsOf(bob)).toHaveLength(1);
  });

  it("notifies at most the cap, the replied-to author first and then names in text order", async () => {
    const sender = await member();
    const author = await member();
    const people: Person[] = [];
    for (let i = 0; i < limits.chat.mentions.notifyMax + 2; i++) people.push(await member());
    const first = await sendId(author, "the question");
    const body = people.map((p) => `@${p.username}`).join(" ");
    await sendId(sender, body, { replyToId: first });
    expect(await rowsOf(author)).toHaveLength(1);
    const notified = (await Promise.all(people.map(async (p) => (await rowsOf(p)).length))).reduce(
      (a, b) => a + b,
      0,
    );
    expect(notified).toBe(limits.chat.mentions.notifyMax - 1);
    for (const p of people.slice(0, limits.chat.mentions.notifyMax - 1)) {
      expect(await rowsOf(p)).toHaveLength(1);
    }
  });

  it("counts the cap after dropping invalid names, and looks up only a bounded number", async () => {
    const ann = await member();
    const real = await member();
    const nobodies = Array.from({ length: 4 }, (_, i) => `@nobody_${i}x`).join(" ");
    await sendId(ann, `${nobodies} @${real.username}`);
    expect(await rowsOf(real)).toHaveLength(1);

    // A name past the lookup bound is not notified.
    const late = await member();
    const filler = Array.from({ length: limits.chat.mentions.lookupMax }, (_, i) => `@fill_${i}x`);
    await sendId(ann, `${filler.join(" ")} @${late.username}`);
    expect(await rowsOf(late)).toHaveLength(0);
  });

  it("reads names in any letter case, and not inside emails or links", async () => {
    const [ann, bob, cy, dee] = [await member(), await member(), await member(), await member()];
    await sendId(
      ann,
      `hi @${bob.username.toUpperCase()}, mail x@${cy.username}.com or www.nsu.edu/@${dee.username}`,
    );
    expect(await rowsOf(bob)).toHaveLength(1);
    expect(await rowsOf(cy)).toHaveLength(0);
    expect(await rowsOf(dee)).toHaveLength(0);
  });

  it("sends nothing from a program room", async () => {
    const ann = await person();
    const bob = await person();
    const res = await call("POST", "/api/chat/messages", ann.token, {
      body: `@${bob.username}`,
      clientId: crypto.randomUUID(),
    });
    expect(res.status).toBe(201);
    expect(await rowsOf(bob)).toHaveLength(0);
  });

  it("gives the sender the same answer whoever is in the room", async () => {
    const ann = await member();
    const bob = await member();
    const outsider = await person();
    const shape = async (name: string) => {
      const res = await send(ann, `@${name}`);
      const parsed = chatSendResult.parse(await res.json());
      return [res.status, parsed.status === "published" ? Object.keys(parsed.message).sort() : []];
    };
    expect(await shape(bob.username)).toEqual(await shape(outsider.username));
  });

  it("pushes only the generic words, with no name, code or text", async () => {
    const [ann, bob] = [await member(), await member()];
    await device(bob);
    const fake = fakePushSender();
    await notifyChatMentions(db(), fake, { kind: "course", key: ROOM, code: CODE }, ann.id, {
      id: 7,
      body: `@${bob.username} secret text`,
      replyToId: null,
    });
    expect(fake.sent).toHaveLength(1);
    const text = JSON.stringify(fake.sent[0].message);
    for (const leak of [bob.username, ann.username, CODE, "secret", "mention"]) {
      expect(text.toLowerCase()).not.toContain(leak.toLowerCase());
    }
    expect(fake.sent[0].message.url).toBe("/inbox");
  });

  it("does not fail the send when the push breaks", async () => {
    const [ann, bob] = [await member(), await member()];
    await device(bob);
    const broken = fakePushSender(() => {
      throw new Error("push down");
    });
    await expect(
      notifyChatMentions(db(), broken, { kind: "course", key: ROOM, code: CODE }, ann.id, {
        id: 8,
        body: `@${bob.username}`,
        replyToId: null,
      }),
    ).resolves.toBeUndefined();
    expect(await rowsOf(bob)).toHaveLength(1);
  });
});

describe("the notifications switch", () => {
  it("answers 404 to someone not in the course, and to a mod without it", async () => {
    const outsider = await person();
    const mod = await person({ role: "mod" });
    expect((await sw(outsider, false)).status).toBe(404);
    expect((await sw(mod, false)).status).toBe(404);
    expect((await call("POST", `/api/chat/rooms/read?course=${CODE}`, outsider.token)).status).toBe(
      404,
    );
  });

  it("is idempotent and keeps one off row", async () => {
    const bob = await member();
    await sw(bob, false);
    await sw(bob, false);
    const rows = await db()
      .select()
      .from(chatRoomNotificationsOff)
      .where(eq(chatRoomNotificationsOff.userId, bob.id));
    expect(rows).toHaveLength(1);
    expect((await sw(bob, true)).status).toBe(200);
    expect((await sw(bob, true)).status).toBe(200);
  });

  it("is reported on the first page of the room, for members only", async () => {
    const bob = await member();
    const mod = await person({ role: "mod" });
    const page = async (p: Person) =>
      chatPage.parse(
        await (await call("GET", `/api/chat/messages?course=${CODE}`, p.token)).json(),
      );
    expect((await page(bob)).room.notificationsOff).toBe(false);
    await sw(bob, false);
    expect((await page(bob)).room.notificationsOff).toBe(true);
    expect((await page(mod)).room.notificationsOff).toBeUndefined();
  });

  it("purges old switches by age", async () => {
    const bob = await member();
    await db()
      .insert(chatRoomNotificationsOff)
      .values({ userId: bob.id, roomKey: courseRoomKey(PAST, "CSE115"), createdAt: 1 });
    await sw(bob, false);
    const removed = await runCronJobs(db(), Date.now(), [purgeChatRoomSwitches], env);
    expect(removed["chat_room_notifications_off:old"]).toBe(1);
    expect(
      await db()
        .select()
        .from(chatRoomNotificationsOff)
        .where(eq(chatRoomNotificationsOff.userId, bob.id)),
    ).toHaveLength(1);
  });
});

describe("reading a room's mention", () => {
  it("lists rooms with an unread row, and reading the room clears it and lets the next through", async () => {
    const [ann, bob] = [await member(), await member()];
    await sendId(ann, `@${bob.username}`);
    const unread = async () =>
      unreadCount.parse(await (await call("GET", "/api/inbox/unread-count", bob.token)).json());
    expect((await unread()).mentionRooms).toEqual([CODE]);

    const res = await call("POST", `/api/chat/rooms/read?course=${CODE}`, bob.token);
    expect(await res.json()).toEqual({ updated: 1 });
    expect((await unread()).mentionRooms).toEqual([]);
    expect((await unread()).count).toBe(0);
    await sendId(ann, `@${bob.username} again`);
    expect(await rowsOf(bob)).toHaveLength(2);
  });
});

describe("query plans", () => {
  const plan = async (query: string, ...binds: unknown[]) =>
    (
      (await env.DB.prepare(`EXPLAIN QUERY PLAN ${query}`)
        .bind(...binds)
        .all()) as { results: { detail: string }[] }
    ).results
      .map((r) => r.detail)
      .join("\n");

  it("looks usernames up on the unique index, routine entries on the user and term index", async () => {
    expect(
      await plan("select id from users where username in (?, ?) and banned_at is null", "a", "b"),
    ).toMatch(/USING (COVERING )?INDEX/);
    expect(
      await plan(
        "select user_id from routine_entries where user_id in (?, ?) and term_year = ? and term_season = ? and course_code in (?, ?)",
        1,
        2,
        2026,
        "fall",
        "A",
        "B",
      ),
    ).toContain("routine_entries_user_term_idx");
    expect(
      await plan(
        "select json_extract(payload, '$.roomKey') from notifications indexed by notifications_chat_unread_uq where user_id = ? and type = 'chat_mentioned' and read_at is null",
        1,
      ),
    ).toContain("notifications_chat_unread_uq");
  });
});
