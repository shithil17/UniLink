import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { programRoomKey } from "../../../shared/chatRooms";
import {
  CHAT_MESSAGE_MAX_LENGTH,
  chatMuted,
  chatPage,
  chatRoomList,
  chatRoomsBrowse,
  chatSendResult,
  type ChatMessage,
} from "../../../shared/schemas/chat";
import { unreadCount } from "../../../shared/schemas/inbox";
import { app } from "../../app";
import { getDb } from "../../db/client";
import { chatMessages, chatMutes } from "../../db/schema";
import { limits } from "../../limits";
import { SESSION_COOKIE } from "../../middleware/session";
import { createTestSession, createTestUser } from "../../test/factories";
import { usersRepo } from "../../repos/users";

const db = () => getDb(env.DB);
const DAY = 24 * 60 * 60 * 1000;
const BS_CSE = "42";
const MS_CSE = "50";

type Person = { id: number; token: string; username: string };

async function person(
  role: "student" | "mod" | "admin" = "student",
  suffix = "042",
  extra: Record<string, unknown> = {},
): Promise<Person> {
  const user = await createTestUser(db(), {
    role,
    studentSuffix: suffix,
    email: `p${Math.random().toString(36).slice(2)}@northsouth.edu`,
    fullName: "Secret Fullname",
    ...extra,
  });
  return { id: user.id, token: await createTestSession(db(), user.id), username: user.username };
}

const call = (method: string, path: string, token: string | null, body?: unknown) =>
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
    env,
  );

const send = (p: Person, body: string, extra: Record<string, unknown> = {}, program = "") =>
  call("POST", `/api/chat/messages${program ? `?program=${program}` : ""}`, p.token, {
    body,
    clientId: crypto.randomUUID(),
    ...extra,
  });

const list = async (p: Person, query = "") => {
  const res = await call("GET", `/api/chat/messages${query}`, p.token);
  return {
    res,
    text: await res.clone().text(),
    page: res.ok ? chatPage.parse(await res.json()) : null,
  };
};
const bodies = (items: ChatMessage[]) => items.map((m) => m.body);

/** Inserts a published message directly, so a test can set its age and room. */
async function seed(
  author: Person,
  body: string,
  opts: { room?: string; createdAt?: number; status?: "published" | "pending_review" } = {},
) {
  const row = await db()
    .insert(chatMessages)
    .values({
      authorId: author.id,
      programCode: opts.room ?? BS_CSE,
      roomKey: programRoomKey(opts.room ?? BS_CSE),
      body,
      clientId: crypto.randomUUID(),
      status: opts.status ?? "published",
      createdAt: opts.createdAt ?? Date.now(),
      expiresAt: (opts.createdAt ?? Date.now()) + limits.chat.messageTtlMs,
    })
    .returning({ id: chatMessages.id })
    .get();
  return row.id;
}

const auditRows = async () =>
  (
    await env.DB.prepare(
      "SELECT actor, action, target_type, reason FROM audit_log ORDER BY id",
    ).all<{
      actor: string;
      action: string;
      target_type: string;
      reason: string;
    }>()
  ).results;

let ann: Person;
let bob: Person;
let msStudent: Person;

beforeEach(async () => {
  for (const table of [
    "chat_reactions",
    "chat_messages",
    "chat_mutes",
    "notifications",
    "reports",
    "sessions",
    "users",
    "rate_limits",
    "audit_log",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  ann = await person();
  bob = await person();
  msStudent = await person("student", "050");
});

describe("rooms", () => {
  it("needs a login", async () => {
    expect((await call("GET", "/api/chat/messages", null)).status).toBe(401);
    expect((await call("POST", "/api/chat/messages", null, {})).status).toBe(401);
  });

  it("gives a student their own room even when the request names another", async () => {
    await seed(msStudent, "ms only", { room: MS_CSE });
    await seed(bob, "bs only");

    const { page } = await list(ann, `?program=${MS_CSE}`);
    expect(page?.room.code).toBe(BS_CSE);
    expect(bodies(page!.items)).toEqual(["bs only"]);

    // A send naming another room lands in the sender's own.
    const res = await send(ann, "hello", {}, MS_CSE);
    expect(res.status).toBe(201);
    expect(bodies((await list(msStudent)).page!.items)).toEqual(["ms only"]);
    expect(bodies((await list(bob)).page!.items)).toEqual(["hello", "bs only"]);
  });

  it("keeps BS and MS CSE apart", async () => {
    await send(ann, "from bs");
    await send(msStudent, "from ms");
    const bs = (await list(bob)).page!;
    const ms = (await list(msStudent)).page!;
    expect([bs.room.code, bodies(bs.items)]).toEqual([BS_CSE, ["from bs"]]);
    expect([ms.room.code, bodies(ms.items)]).toEqual([MS_CSE, ["from ms"]]);
    expect(bs.room.name).toMatch(/Computer Science/);
  });

  it("lets a mod open and write in any room, and falls back to their own for an unknown one", async () => {
    const mod = await person("mod");
    await seed(msStudent, "in ms", { room: MS_CSE });
    expect(bodies((await list(mod, `?program=${MS_CSE}`)).page!.items)).toEqual(["in ms"]);
    expect((await list(mod, "?program=99")).page?.room.code).toBe(BS_CSE);

    expect((await send(mod, "welcome", {}, MS_CSE)).status).toBe(201);
    expect(bodies((await list(msStudent)).page!.items)).toEqual(["welcome", "in ms"]);
  });

  it("sends an admin with no program to the picker, and lets them open a named room", async () => {
    const admin = await person("admin", "000");
    const none = await list(admin);
    expect(none.res.status).toBe(400);
    expect(await (await call("GET", "/api/chat/messages", admin.token)).json()).toMatchObject({
      error: "no_room",
    });
    expect((await send(admin, "hi")).status).toBe(400);

    expect((await list(admin, `?program=${BS_CSE}`)).res.status).toBe(200);
    expect((await send(admin, "hi", {}, BS_CSE)).status).toBe(201);
  });

  it("lists every program for mods and admins only", async () => {
    expect((await call("GET", "/api/chat/rooms/browse", ann.token)).status).toBe(403);
    const mod = await person("mod");
    const rooms = chatRoomsBrowse.parse(
      await (await call("GET", "/api/chat/rooms/browse", mod.token)).json(),
    );
    expect(rooms.programs.map((r) => r.programCode)).toContain(BS_CSE);
    expect(rooms.programs.map((r) => r.programCode)).toContain(MS_CSE);
  });

  it("lists a student's own program room, with its newest message", async () => {
    await seed(bob, "latest here");
    const res = chatRoomList.parse(await (await call("GET", "/api/chat/rooms", ann.token)).json());
    expect(res.rooms).toHaveLength(1);
    expect(res.rooms[0]).toMatchObject({
      kind: "program",
      code: BS_CSE,
      latest: { username: bob.username, preview: "latest here" },
    });
  });
});

describe("privacy", () => {
  it("never puts an email, full name, student ID or user id in a response", async () => {
    const user = await usersRepo(db()).findForMods(ann.id);
    await seed(bob, "hi there");
    const first = await send(ann, "reply", { replyToId: await seed(bob, "quoted") });
    const sent = await first.text();
    const { text } = await list(ann);
    const secrets = ["Secret Fullname", "northsouth.edu", "studentKey", "student_key", "email"];
    for (const out of [sent, text]) {
      for (const s of secrets) expect(out).not.toContain(s);
      expect(out).not.toMatch(/authorId|userId|author_id/);
    }
    expect(user).not.toBeNull();
  });
});

describe("sending", () => {
  it("lets a brand-new account send at once, and writes no audit row for a passing message", async () => {
    const fresh = await person("student", "042", { createdAt: Date.now() });
    const res = await send(fresh, "first message");
    expect(res.status).toBe(201);
    const body = chatSendResult.parse(await res.json());
    expect(body).toMatchObject({ status: "published", message: { body: "first message" } });
    expect(await auditRows()).toEqual([]);
  });

  it("keeps inner line breaks and trims the ends", async () => {
    await send(ann, "  line one\nline two \n");
    expect((await list(bob)).page!.items[0]?.body).toBe("line one\nline two");
  });

  it("refuses a banned user (signed out) and a blank message", async () => {
    await usersRepo(db()).ban(bob.id, Date.now(), "spam");
    expect((await send(bob, "hello")).status).toBe(401);
    expect((await send(ann, "   ")).status).toBe(400);
  });

  it("caps a message at the shared length", async () => {
    expect((await send(ann, "x".repeat(CHAT_MESSAGE_MAX_LENGTH))).status).toBe(201);
    expect((await send(ann, "x".repeat(CHAT_MESSAGE_MAX_LENGTH + 1))).status).toBe(400);
  });

  it("caps messages a minute per user", async () => {
    for (let i = 0; i < limits.chat.send.limit; i++) {
      expect((await send(ann, `m${i}`)).status).toBe(201);
    }
    const res = await send(ann, "one too many");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).not.toBeNull();
    expect((await send(bob, "fine")).status).toBe(201);
  });

  it("posts a repeated client id once, and lets two users share one", async () => {
    const clientId = crypto.randomUUID();
    const first = await send(ann, "once", { clientId });
    const again = await send(ann, "once", { clientId });
    expect([first.status, again.status]).toEqual([201, 201]);
    const a = chatSendResult.parse(await first.json());
    const b = chatSendResult.parse(await again.json());
    expect(
      a.status === "published" && b.status === "published" && a.message.id === b.message.id,
    ).toBe(true);
    expect((await list(bob)).page!.items).toHaveLength(1);

    expect((await send(bob, "mine too", { clientId })).status).toBe(201);
    expect((await list(bob)).page!.items).toHaveLength(2);
  });

  it("answers 410 to a retry of a message that was deleted or has expired", async () => {
    const deletedId = crypto.randomUUID();
    const sent = chatSendResult.parse(
      await (await send(ann, "to delete", { clientId: deletedId })).json(),
    );
    if (sent.status !== "published") throw new Error("expected published");
    expect((await call("DELETE", `/api/chat/messages/${sent.message.id}`, ann.token)).status).toBe(
      200,
    );
    const again = await send(ann, "to delete", { clientId: deletedId });
    expect(again.status).toBe(410);
    expect(await again.json()).toMatchObject({ error: "message_gone" });
    expect((await list(bob)).page!.items).toHaveLength(0);

    const oldId = crypto.randomUUID();
    await send(ann, "old", { clientId: oldId });
    await db()
      .update(chatMessages)
      .set({ createdAt: Date.now() - DAY - 1000, expiresAt: Date.now() - 1000 })
      .where(eq(chatMessages.clientId, oldId));
    expect((await send(ann, "old", { clientId: oldId })).status).toBe(410);
  });
});

describe("mutes", () => {
  const mute = (user: Person, expiresAt: number | null, reason = "too loud") =>
    db().insert(chatMutes).values({ userId: user.id, reason, mutedAt: Date.now(), expiresAt });

  it("refuses a muted user with the end and the reason, and still lets them read", async () => {
    const until = Date.now() + DAY;
    await mute(ann, until);
    const res = await send(ann, "hello");
    expect(res.status).toBe(403);
    expect(chatMuted.parse(await res.json())).toMatchObject({ until, reason: "too loud" });
    expect((await list(ann)).page?.muted).toEqual({ until, reason: "too loud" });
    expect((await list(bob)).page?.muted).toBeNull();
  });

  it("holds an indefinite mute but not an expired one", async () => {
    await mute(ann, null);
    await mute(bob, Date.now() - 1000);
    expect((await send(ann, "hello")).status).toBe(403);
    expect((await list(ann)).page?.muted).toEqual({ until: null, reason: "too loud" });
    expect((await send(bob, "hello")).status).toBe(201);
    expect((await list(bob)).page?.muted).toBeNull();
  });
});

describe("screening", () => {
  it("refuses a bad link with the link's own words, stores it as rejected, and logs it", async () => {
    const res = await send(ann, "see http://example.com/x");
    expect(res.status).toBe(422);
    const body = await res.json<{ error: string; message: string }>();
    expect(body.error).toBe("message_refused");
    expect(body.message).toMatch(/https/);
    expect((await send(ann, "see https://bit.ly/abc")).status).toBe(422);
    expect(
      ((await (await send(ann, "see https://bit.ly/abc2")).json()) as { message: string }).message,
    ).toMatch(/shorteners/);

    // Not in the room, for anyone.
    expect((await list(bob)).page!.items).toEqual([]);
    expect((await list(ann)).page!.items).toEqual([]);
    const audit = await auditRows();
    expect(audit.every((a) => a.actor === "automod" && a.target_type === "chat_message")).toBe(
      true,
    );
    expect(audit.length).toBeGreaterThan(0);
  });

  it("words other refusals for a message, not a post", async () => {
    const res = await send(ann, "my id is 2211234042 ok");
    expect(res.status).toBe(422);
    const { message } = await res.json<{ message: string }>();
    expect(message).toContain("message");
    expect(message).not.toMatch(/\bpost\b/i);
  });

  it("counts refusals towards probing: the third starts the cooldown", async () => {
    for (let i = 0; i < limits.probing.rejections; i++) {
      expect((await send(ann, `try http://example.com/${i}`)).status).toBe(422);
    }
    const res = await send(ann, "a clean message");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).not.toBeNull();
    expect(await res.json()).toMatchObject({ error: "cooldown" });
    expect((await send(bob, "unaffected")).status).toBe(201);
  });

  it("answers a retried refused message the same way without counting it again", async () => {
    const clientId = crypto.randomUUID();
    for (let i = 0; i < 5; i++) {
      expect((await send(ann, "go to http://example.com", { clientId })).status).toBe(422);
    }
    // Only the first counted: still below the three that start the cooldown.
    expect((await send(ann, "clean now")).status).toBe(201);
    expect((await auditRows()).length).toBe(1);
  });
});

describe("replies", () => {
  it("quotes the original, and refuses a reply across rooms", async () => {
    const original = await seed(bob, "x".repeat(300));
    const res = await send(ann, "agreed", { replyToId: original });
    expect(res.status).toBe(201);
    const sent = chatSendResult.parse(await res.json());
    const quote = sent.status === "published" ? sent.message.replyTo : null;
    expect(quote?.id).toBe(original);
    expect(quote?.message?.username).toBe(bob.username);
    expect(quote?.message?.body.length).toBeLessThanOrEqual(limits.chat.quoteMax);

    const inMs = await seed(msStudent, "ms message", { room: MS_CSE });
    const cross = await send(ann, "sneaky", { replyToId: inMs });
    expect(cross.status).toBe(400);
    expect(await cross.json()).toMatchObject({ error: "reply_unavailable" });
    expect((await send(ann, "to nothing", { replyToId: 999999 })).status).toBe(400);
  });

  it("reads as unavailable once the original is deleted or expired", async () => {
    const gone = await seed(bob, "will be deleted");
    const old = await seed(bob, "will expire");
    await send(ann, "re gone", { replyToId: gone });
    await send(ann, "re old", { replyToId: old });
    const replies = async () => (await list(ann)).page!.items.filter((m) => m.replyTo !== null);
    expect((await replies()).map((m) => m.replyTo?.message?.body)).toEqual([
      "will expire",
      "will be deleted",
    ]);

    expect((await call("DELETE", `/api/chat/messages/${gone}`, bob.token)).status).toBe(200);
    await env.DB.prepare("UPDATE chat_messages SET created_at = ?, expires_at = ? WHERE id = ?")
      .bind(Date.now() - limits.chat.messageTtlMs - 1000, Date.now() - 1000, old)
      .run();
    const items = await replies();
    expect(items.map((m) => m.replyTo?.message)).toEqual([null, null]);
    expect(items.map((m) => m.replyTo?.id)).toEqual([old, gone]);
  });
});

describe("deleting", () => {
  it("lets only the author delete, as an audited soft delete", async () => {
    const id = await seed(ann, "mine");
    expect((await call("DELETE", `/api/chat/messages/${id}`, null)).status).toBe(401);
    expect((await call("DELETE", `/api/chat/messages/${id}`, bob.token)).status).toBe(404);
    expect((await list(bob)).page!.items).toHaveLength(1);

    expect((await call("DELETE", `/api/chat/messages/${id}`, ann.token)).status).toBe(200);
    expect((await list(bob)).page!.items).toEqual([]);
    const audit = await auditRows();
    expect(audit).toEqual([
      {
        actor: String(ann.id),
        action: "soft_delete",
        target_type: "chat_message",
        reason: "author",
      },
    ]);
    expect((await call("DELETE", `/api/chat/messages/${id}`, ann.token)).status).toBe(404);
  });
});

describe("age and paging", () => {
  it("does not list messages older than 24 hours, and paging stops at them", async () => {
    const stale = Date.now() - limits.chat.messageTtlMs - 1000;
    await seed(ann, "old 1", { createdAt: stale - 2 });
    await seed(ann, "old 2", { createdAt: stale - 1 });
    await seed(ann, "new 1");
    await seed(ann, "new 2");
    await seed(ann, "new 3");

    const first = (await list(bob, "?limit=2")).page!;
    expect(bodies(first.items)).toEqual(["new 3", "new 2"]);
    expect(first.nextCursor).not.toBeNull();
    const second = (await list(bob, `?limit=2&cursor=${first.nextCursor}`)).page!;
    expect(bodies(second.items)).toEqual(["new 1"]);
    expect(second.nextCursor).toBeNull();
  });

  it("pages back through a room by cursor and rejects a bad cursor", async () => {
    for (let i = 1; i <= 3; i++) await seed(ann, `m${i}`);
    const first = (await list(bob, "?limit=2")).page!;
    const second = (await list(bob, `?limit=2&cursor=${first.nextCursor}`)).page!;
    expect(bodies(first.items).concat(bodies(second.items))).toEqual(["m3", "m2", "m1"]);
    expect((await list(bob, "?cursor=abc")).res.status).toBe(400);
  });

  it("keeps a held message out of the room, even for its author", async () => {
    await seed(ann, "held", { status: "pending_review" });
    expect((await list(ann)).page!.items).toEqual([]);
    expect((await list(bob)).page!.items).toEqual([]);
  });

  it("shows reaction counts and the viewer's own", async () => {
    const id = await seed(ann, "react to me");
    await env.DB.prepare(
      "INSERT INTO chat_reactions (message_id, user_id, reaction, created_at) VALUES (?, ?, 'like', 1), (?, ?, 'love', 1), (?, ?, 'like', 1)",
    )
      .bind(id, ann.id, id, bob.id, id, msStudent.id)
      .run();
    const mine = (await list(ann)).page!.items[0]!;
    expect(mine.reactions).toEqual([
      { reaction: "like", count: 2 },
      { reaction: "love", count: 1 },
    ]);
    expect(mine.myReaction).toBe("like");
    expect((await list(bob)).page!.items[0]?.myReaction).toBe("love");
  });
});

describe("unread latest id", () => {
  const latest = async (p: Person) =>
    unreadCount.parse(await (await call("GET", "/api/inbox/unread-count", p.token)).json())
      .chatLatestId;

  it("is the newest message someone else wrote in the user's own room", async () => {
    expect(await latest(ann)).toBeNull();
    const mine = await seed(ann, "mine");
    expect(await latest(ann)).toBeNull();
    expect(await latest(bob)).toBe(mine);

    const theirs = await seed(bob, "theirs");
    await seed(ann, "mine again");
    expect(await latest(ann)).toBe(theirs);
    await seed(msStudent, "other room", { room: MS_CSE });
    expect(await latest(ann)).toBe(theirs);
  });

  it("is null when the message is older than 24 hours, and for a user with no room", async () => {
    await seed(bob, "old", { createdAt: Date.now() - limits.chat.messageTtlMs - 1000 });
    expect(await latest(ann)).toBeNull();
    const admin = await person("admin", "000");
    expect(await latest(admin)).toBeNull();
  });
});
