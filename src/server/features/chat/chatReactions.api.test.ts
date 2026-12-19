import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  chatMuted,
  chatReactResult,
  type ChatEvent,
  type ChatReactionKey,
} from "../../../shared/schemas/chat";
import { programRoomKey } from "../../../shared/chatRooms";
import { app } from "../../app";
import { getDb } from "../../db/client";
import { chatMessages, chatMutes } from "../../db/schema";
import { limits } from "../../limits";
import { SESSION_COOKIE } from "../../middleware/session";
import { announceReactions } from "./service";
import { createTestSession, createTestUser } from "../../test/factories";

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

/** A room that records what it is told, by program, in place of the Durable Object. */
function fakeRooms(failing = false) {
  const sent: { room: string; event: ChatEvent }[] = [];
  const appEnv = {
    ...env,
    CHAT_ROOMS: {
      getByName: (room: string) => ({
        broadcast: async (event: ChatEvent) => {
          sent.push({ room, event });
          if (failing) throw new Error("room down");
        },
      }),
    },
  };
  return { sent, appEnv };
}

const put = (
  p: Person,
  id: number | string,
  reaction: ChatReactionKey | null,
  appEnv: object = env,
) =>
  app.request(
    `/api/chat/messages/${id}/reaction`,
    {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: `${SESSION_COOKIE}=${p.token}` },
      body: JSON.stringify({ reaction }),
    },
    appEnv,
  );

async function seed(
  author: Person,
  opts: {
    room?: string;
    createdAt?: number;
    status?: "published" | "pending_review";
    deletedAt?: number;
  } = {},
) {
  const row = await db()
    .insert(chatMessages)
    .values({
      authorId: author.id,
      programCode: opts.room ?? BS_CSE,
      roomKey: programRoomKey(opts.room ?? BS_CSE),
      body: "hello",
      clientId: crypto.randomUUID(),
      status: opts.status ?? "published",
      createdAt: opts.createdAt ?? Date.now(),
      expiresAt: (opts.createdAt ?? Date.now()) + limits.chat.messageTtlMs,
      deletedAt: opts.deletedAt ?? null,
    })
    .returning({ id: chatMessages.id })
    .get();
  return row.id;
}

const rows = async () =>
  (
    await env.DB.prepare("SELECT user_id, reaction FROM chat_reactions ORDER BY user_id").all<{
      user_id: number;
      reaction: string;
    }>()
  ).results;

let ann: Person;
let bob: Person;
let msg: number;

beforeEach(async () => {
  for (const table of [
    "chat_reactions",
    "chat_messages",
    "chat_mutes",
    "sessions",
    "users",
    "rate_limits",
    "audit_log",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  ann = await person();
  bob = await person();
  msg = await seed(bob);
});

describe("PUT /api/chat/messages/:id/reaction", () => {
  it("keeps one reaction per user: set, swap, then remove", async () => {
    const { sent, appEnv } = fakeRooms();
    let res = await put(ann, msg, "like", appEnv);
    expect(res.status).toBe(200);
    expect(chatReactResult.parse(await res.json())).toEqual({
      reactions: [{ reaction: "like", count: 1 }],
      myReaction: "like",
    });

    res = await put(ann, msg, "love", appEnv);
    expect(chatReactResult.parse(await res.json())).toEqual({
      reactions: [{ reaction: "love", count: 1 }],
      myReaction: "love",
    });
    expect(await rows()).toEqual([{ user_id: ann.id, reaction: "love" }]);

    res = await put(ann, msg, null, appEnv);
    expect(chatReactResult.parse(await res.json())).toEqual({ reactions: [], myReaction: null });
    expect(await rows()).toEqual([]);
    expect(sent.map((s) => s.event)).toEqual([
      { type: "reactions", id: msg, reactions: [{ reaction: "like", count: 1 }] },
      { type: "reactions", id: msg, reactions: [{ reaction: "love", count: 1 }] },
      { type: "reactions", id: msg, reactions: [] },
    ]);
  });

  it("counts several people and keeps each one's own", async () => {
    await put(ann, msg, "like");
    const res = await put(bob, msg, "like");
    expect(chatReactResult.parse(await res.json())).toEqual({
      reactions: [{ reaction: "like", count: 2 }],
      myReaction: "like",
    });
  });

  it("a repeat writes nothing and broadcasts nothing", async () => {
    const { sent, appEnv } = fakeRooms();
    await put(ann, msg, "like", appEnv);
    const before = await env.DB.prepare("SELECT created_at FROM chat_reactions").first<{
      created_at: number;
    }>();
    await new Promise((r) => setTimeout(r, 5));
    const again = await put(ann, msg, "like", appEnv);
    expect(chatReactResult.parse(await again.json()).myReaction).toBe("like");
    // Clearing a reaction that is not there is also a no-op.
    expect((await put(bob, msg, null, appEnv)).status).toBe(200);
    expect(sent).toHaveLength(1);
    const after = await env.DB.prepare("SELECT created_at FROM chat_reactions").first<{
      created_at: number;
    }>();
    expect(after).toEqual(before);
  });

  it("broadcasts counts only to the message's room, even for a mod in another room", async () => {
    const mod = await person("mod", "050");
    const { sent, appEnv } = fakeRooms();
    const res = await put(mod, msg, "wow", appEnv);
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].room).toBe(programRoomKey(BS_CSE));
    const text = JSON.stringify(sent[0].event) + (await res.text());
    expect(text).not.toMatch(
      new RegExp(`${mod.username}|${ann.username}|Secret|userId|@northsouth`),
    );
  });

  it("broadcasts the counts as they are when it sends, not as they were when the reaction was saved", async () => {
    expect((await put(ann, msg, "like")).status).toBe(200);
    // Another reaction lands after ann's write and before her broadcast goes out.
    expect((await put(bob, msg, "like")).status).toBe(200);
    const sent: ChatEvent[] = [];
    await announceReactions(
      db(),
      { broadcast: async (_room, event) => void sent.push(event), closeUser: async () => {} },
      BS_CSE,
      msg,
    );
    expect(sent).toEqual([
      { type: "reactions", id: msg, reactions: [{ reaction: "like", count: 2 }] },
    ]);
  });

  it("answers 404 for another program's message, like a missing one", async () => {
    const ms = await person("student", "050");
    const other = await put(ms, msg, "like");
    const missing = await put(ms, 999999, "like");
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual(await missing.json());
    expect(await rows()).toEqual([]);
  });

  it("lets a mod react in any room", async () => {
    const mod = await person("mod", "050");
    const inMs = await seed(await person("student", "050"), { room: MS_CSE });
    expect((await put(mod, msg, "like")).status).toBe(200);
    expect((await put(mod, inMs, "like")).status).toBe(200);
  });

  it("answers 404 for hidden, deleted, expired and held messages", async () => {
    const deleted = await seed(bob, { deletedAt: Date.now() });
    const expired = await seed(bob, { createdAt: Date.now() - DAY - 1000 });
    const held = await seed(bob, { status: "pending_review" });
    for (const id of [deleted, expired, held, "abc"]) {
      expect((await put(ann, id, "like")).status).toBe(404);
    }
    expect(await rows()).toEqual([]);
  });

  it("is refused for a muted user, with the end and the reason", async () => {
    const until = Date.now() + DAY;
    await db()
      .insert(chatMutes)
      .values({ userId: ann.id, reason: "too loud", mutedAt: 1, expiresAt: until });
    const res = await put(ann, msg, "like");
    expect(res.status).toBe(403);
    expect(chatMuted.parse(await res.json())).toMatchObject({ until, reason: "too loud" });
    expect(await rows()).toEqual([]);
  });

  it("is refused during the probing cooldown and for a banned user", async () => {
    const probing = await person("student", "042", { postingBlockedUntil: Date.now() + DAY });
    const res = await put(probing, msg, "like");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).not.toBeNull();
    const banned = await person("student", "042", { bannedAt: Date.now() });
    expect((await put(banned, msg, "like")).status).toBe(401);
    expect(await rows()).toEqual([]);
  });

  it("has its own rate limit that sends do not share", async () => {
    for (let i = 0; i < limits.chat.react.limit; i++) {
      expect((await put(ann, msg, i % 2 ? "like" : "love")).status).toBe(200);
    }
    expect((await put(ann, msg, "wow")).status).toBe(429);
  });

  it("rejects a key outside the fixed set", async () => {
    const res = await put(ann, msg, "fire" as ChatReactionKey);
    expect(res.status).toBe(400);
  });

  it("still answers 200 and saves the reaction when the broadcast fails", async () => {
    const { appEnv } = fakeRooms(true);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await put(ann, msg, "like", appEnv);
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledWith("chat broadcast failed", "Error");
    spy.mockRestore();
    expect(await rows()).toEqual([{ user_id: ann.id, reaction: "like" }]);
  });

  it("writes no audit row and shows the reaction in the list with the viewer's own", async () => {
    await put(ann, msg, "haha");
    expect(
      (await env.DB.prepare("SELECT count(*) AS n FROM audit_log").first<{ n: number }>())?.n,
    ).toBe(0);
    const res = await app.request(
      "/api/chat/messages",
      { headers: { cookie: `${SESSION_COOKIE}=${ann.token}` } },
      env,
    );
    const page = await res.json<{
      items: { reactions: unknown; myReaction: string | null }[];
    }>();
    expect(page.items[0]).toMatchObject({
      reactions: [{ reaction: "haha", count: 1 }],
      myReaction: "haha",
    });
  });
});
