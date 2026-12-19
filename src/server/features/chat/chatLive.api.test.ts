import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  CHAT_SOCKET_CLOSED_CODE,
  CHAT_SOCKET_REPLACED_CODE,
  CHAT_SOCKET_PING,
  CHAT_SOCKET_PONG,
  chatEvent,
  chatMessage,
  type ChatEvent,
} from "../../../shared/schemas/chat";
import { programRoomKey } from "../../../shared/chatRooms";
import { fakeChatBroadcaster, neverThrowing } from "../../adapters/chatBroadcaster";
import { getDb } from "../../db/client";
import { chatMessages } from "../../db/schema";
import { limits } from "../../limits";
import { SESSION_COOKIE } from "../../middleware/session";
import { app } from "../../app";
import { hashPassword } from "../../password";
import { createTestSession, createTestUser } from "../../test/factories";
import { announceChatMessage, closeChatSockets, recheckSocketSession } from "./service";
import { chatBroadcasterFromEnv } from "../../adapters/chatBroadcaster";

const db = () => getDb(env.DB);
const BS_CSE = "42";
const MS_CSE = "50";
const ORIGIN = "http://localhost";

type Person = { id: number; token: string };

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
  return { id: user.id, token: await createTestSession(db(), user.id) };
}

const request = (
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
  appEnv: object = env,
) =>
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
    appEnv,
  );

const send = (p: Person, body: string, extra: Record<string, unknown> = {}, appEnv: object = env) =>
  request(
    "POST",
    "/api/chat/messages",
    p.token,
    { body, clientId: crypto.randomUUID(), ...extra },
    appEnv,
  );

// ---- sockets --------------------------------------------------------------------------------

type Socket = {
  ws: WebSocket;
  texts: string[];
  events: ChatEvent[];
  closed: { code: number } | null;
};
const open: Socket[] = [];

/** Upgrade request as a browser would make it; `headers` overrides any of them. */
const upgrade = (
  token: string | null,
  program = "",
  headers: Record<string, string | null> = {},
) => {
  const h: Record<string, string> = {
    Upgrade: "websocket",
    Origin: ORIGIN,
    ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}),
  };
  for (const [k, v] of Object.entries(headers)) {
    if (v === null) delete h[k];
    else h[k] = v;
  }
  return app.request(
    `/api/chat/socket${program ? `?program=${program}` : ""}`,
    { headers: h },
    env,
  );
};

async function connect(p: Person, program = ""): Promise<Socket> {
  const res = await upgrade(p.token, program);
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  const sock: Socket = { ws, texts: [], events: [], closed: null };
  ws.addEventListener("message", (e) => {
    const text = String(e.data);
    sock.texts.push(text);
    if (text === CHAT_SOCKET_PONG) return;
    const parsed = chatEvent.safeParse(JSON.parse(text));
    if (parsed.success) sock.events.push(parsed.data);
  });
  ws.addEventListener("close", (e) => {
    sock.closed = { code: e.code };
  });
  open.push(sock);
  return sock;
}

const settle = () => new Promise((r) => setTimeout(r, 50));

afterEach(() => {
  for (const s of open.splice(0)) {
    try {
      s.ws.close(1000);
    } catch {
      // Already closed.
    }
  }
});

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

describe("the upgrade route", () => {
  it("refuses a request that is not an upgrade", async () => {
    const res = await upgrade(ann.token, "", { Upgrade: null });
    expect(res.status).toBe(426);
  });

  it("refuses a foreign or missing Origin", async () => {
    expect((await upgrade(ann.token, "", { Origin: "https://evil.example" })).status).toBe(403);
    expect((await upgrade(ann.token, "", { Origin: null })).status).toBe(403);
    expect((await upgrade(ann.token, "", { Origin: "not a url" })).status).toBe(403);
    // Same host name, other port: a different origin.
    expect((await upgrade(ann.token, "", { Origin: "http://localhost:9999" })).status).toBe(403);
  });

  it("refuses a missing session, a banned user and one that must change their password", async () => {
    expect((await upgrade(null)).status).toBe(401);
    const forced = await person("student", "042", { mustChangePassword: true });
    expect((await upgrade(forced.token)).status).toBe(403);
    const banned = await person("student", "042", { bannedAt: Date.now() });
    expect((await upgrade(banned.token)).status).toBe(401);
  });

  it("needs a room for an admin without a program", async () => {
    const admin = await person("admin", "000");
    expect((await upgrade(admin.token)).status).toBe(400);
    expect((await upgrade(admin.token, MS_CSE)).status).toBe(101);
  });

  it("limits connects per user", async () => {
    for (let i = 0; i < limits.chat.connect.limit; i++) {
      const res = await upgrade(ann.token);
      expect(res.status).toBe(101);
      res.webSocket!.accept();
      res.webSocket!.close(1000);
    }
    expect((await upgrade(ann.token)).status).toBe(429);
  });

  it("closes the oldest socket past the per-user cap", async () => {
    const sockets: Socket[] = [];
    for (let i = 0; i < limits.chat.socketsPerUser + 1; i++) sockets.push(await connect(ann));
    await vi.waitFor(() => expect(sockets[0].closed?.code).toBe(CHAT_SOCKET_REPLACED_CODE));
    expect(sockets[1].closed).toBeNull();
    expect(sockets.at(-1)!.closed).toBeNull();
  });

  it("answers ping with pong", async () => {
    const s = await connect(ann);
    s.ws.send(CHAT_SOCKET_PING);
    await vi.waitFor(() => expect(s.texts).toEqual([CHAT_SOCKET_PONG]));
  });
});

describe("live delivery", () => {
  it("sends a new message and a removal to every socket in the room, and to no other room", async () => {
    const a = await connect(ann);
    const b = await connect(bob);
    const other = await connect(msStudent);

    const res = await send(ann, "hello room");
    expect(res.status).toBe(201);
    const { message } = (await res.json()) as { message: { id: number } };
    await vi.waitFor(() => {
      expect(a.events).toHaveLength(1);
      expect(b.events).toHaveLength(1);
    });
    expect(a.events[0]).toMatchObject({ type: "message", message: { body: "hello room" } });
    expect(b.events[0]).toEqual(a.events[0]);

    const del = await request("DELETE", `/api/chat/messages/${message.id}`, ann.token);
    expect(del.status).toBe(200);
    await vi.waitFor(() => expect(b.events).toHaveLength(2));
    expect(b.events[1]).toEqual({ type: "removed", id: message.id });
    await settle();
    expect(other.texts).toEqual([]);
  });

  it("puts a student who names another program in their own room", async () => {
    const own = await connect(ann);
    const named = await connect(bob, MS_CSE);
    const other = await connect(msStudent);
    await send(ann, "bs chat");
    await vi.waitFor(() => expect(named.events).toHaveLength(1));
    expect(own.events).toHaveLength(1);
    await settle();
    expect(other.texts).toEqual([]);
  });

  it("lets a mod hold a socket in another program's room", async () => {
    const mod = await person("mod", "042");
    const inMs = await connect(mod, MS_CSE);
    await send(msStudent, "ms hello");
    await vi.waitFor(() => expect(inMs.events).toHaveLength(1));
  });

  it("ignores whatever a client sends", async () => {
    const a = await connect(ann);
    const b = await connect(bob);
    a.ws.send(JSON.stringify({ type: "message", body: "forged" }));
    a.ws.send("hello");
    await settle();
    expect(a.texts).toEqual([]);
    expect(b.texts).toEqual([]);
    expect(a.closed).toBeNull();
  });

  it("does not broadcast a retry of the same client id", async () => {
    const a = await connect(bob);
    const clientId = crypto.randomUUID();
    expect((await send(ann, "once", { clientId })).status).toBe(201);
    expect((await send(ann, "once", { clientId })).status).toBe(201);
    await vi.waitFor(() => expect(a.events).toHaveLength(1));
    await settle();
    expect(a.events).toHaveLength(1);
  });

  it("does not broadcast a refused or a held message", async () => {
    const a = await connect(bob);
    expect((await send(ann, "see http://insecure.example/x")).status).toBe(422);
    await settle();
    expect(a.texts).toEqual([]);
  });

  it("answers 202 for a held message, and neither lists nor broadcasts it", async () => {
    const a = await connect(bob);
    const res = await send(ann, "held for review", {}, { ...env, SCREEN_FORCE_REVIEW: "1" });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ status: "pending_review" });
    await settle();
    expect(a.texts).toEqual([]);
    const page = await request("GET", "/api/chat/messages", bob.token);
    expect(((await page.json()) as { items: unknown[] }).items).toEqual([]);
    const stored = await db().select().from(chatMessages).all();
    expect(stored.map((m) => m.status)).toEqual(["pending_review"]);
  });

  it("carries no user id, email, full name or student ID", async () => {
    const a = await connect(bob);
    await send(ann, "who am i");
    await vi.waitFor(() => expect(a.texts).toHaveLength(1));
    const text = a.texts[0];
    expect(text).not.toMatch(/Secret Fullname|@northsouth|authorId|userId|studentKey|email/i);
    const event = JSON.parse(text);
    expect(chatMessage.parse(event.message).myReaction).toBeNull();
    expect(Object.keys(event.message).sort()).toEqual([
      "attachments",
      "body",
      "clientId",
      "createdAt",
      "expiresAt",
      "id",
      "myReaction",
      "reactions",
      "replyTo",
      "username",
    ]);
  });

  it("still returns the saved message when the broadcast fails", async () => {
    const broken = {
      ...env,
      CHAT_ROOMS: {
        getByName: () => ({
          broadcast: () => Promise.reject(new Error("room down")),
        }),
      },
    };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await send(ann, "saved anyway", {}, broken);
    expect(res.status).toBe(201);
    expect(spy).toHaveBeenCalledWith("chat broadcast failed", "Error");
    spy.mockRestore();
    const stored = await db().select().from(chatMessages).all();
    expect(stored.map((m) => m.body)).toEqual(["saved anyway"]);
  });
});

describe("closing sockets", () => {
  const closedWithCode = (s: Socket) =>
    vi.waitFor(() => expect(s.closed?.code).toBe(CHAT_SOCKET_CLOSED_CODE));

  it("closes on a ban, and leaves another user's socket open", async () => {
    const mod = await person("mod");
    const a = await connect(ann);
    const b = await connect(bob);
    const res = await request("POST", `/api/mod/users/${ann.id}/ban`, mod.token, {
      reason: "testing the ban",
    });
    expect(res.status).toBe(200);
    await closedWithCode(a);
    await settle();
    expect(b.closed).toBeNull();
  });

  it("closes on a key release and on a password reset", async () => {
    const mod = await person("mod");
    const a = await connect(ann);
    const b = await connect(bob);
    expect(
      (
        await request("POST", `/api/mod/users/${ann.id}/reset-password`, mod.token, {
          reason: "testing the reset",
        })
      ).status,
    ).toBe(200);
    await closedWithCode(a);
    const holder = (await env.DB.prepare("SELECT student_key FROM users WHERE id = ?")
      .bind(bob.id)
      .first<{ student_key: string }>())!;
    expect(
      (
        await request("POST", "/api/mod/id-conflict/release", mod.token, {
          userId: bob.id,
          reason: "testing the release",
          key: holder.student_key,
        })
      ).status,
    ).toBe(200);
    await closedWithCode(b);
  });

  it("closes on logout", async () => {
    const a = await connect(ann);
    const b = await connect(bob);
    expect((await request("POST", "/api/auth/logout", ann.token, {})).status).toBe(200);
    await closedWithCode(a);
    await settle();
    expect(b.closed).toBeNull();
  });

  it("closes on a password change", async () => {
    const password = await hashPassword("old password 1");
    const carol = await person("student", "042", {
      passwordHash: password.hash,
      passwordSalt: password.salt,
      passwordAlgo: password.algo,
      passwordIterations: password.iterations,
    });
    const s = await connect(carol);
    const res = await request("POST", "/api/auth/change-password", carol.token, {
      currentPassword: "old password 1",
      newPassword: "new password 2",
    });
    expect(res.status).toBe(200);
    await closedWithCode(s);
  });

  it("closes a mod's socket in another program's room on a role change", async () => {
    const admin = await person("admin", "000");
    const mod = await person("mod", "042");
    const inMs = await connect(mod, MS_CSE);
    const res = await request("POST", `/api/admin/users/${mod.id}/role`, admin.token, {
      role: "student",
      reason: "testing the demotion",
    });
    expect(res.status).toBe(200);
    await closedWithCode(inMs);
  });

  it("closes on a reversal of an unban", async () => {
    const admin = await person("admin", "000");
    const mod = await person("mod");
    const a = await connect(ann);
    await request("POST", `/api/mod/users/${ann.id}/ban`, mod.token, { reason: "first ban here" });
    await closedWithCode(a);
    await request("POST", `/api/mod/users/${ann.id}/unban`, mod.token, {
      reason: "lifting it now",
    });
    const unban = (await env.DB.prepare("SELECT id FROM audit_log WHERE action = 'unban'").first<{
      id: number;
    }>())!;
    const again = await connect(
      await (async () => ({ id: ann.id, token: await createTestSession(db(), ann.id) }))(),
    );
    const res = await request("POST", `/api/admin/audit/${unban.id}/reverse`, admin.token, {
      reason: "banning again",
    });
    expect(res.status).toBe(201);
    await closedWithCode(again);
  });
});

describe("a socket accepted just after a logout or ban", () => {
  const sessionOf = async (p: Person) =>
    (await env.DB.prepare("SELECT id FROM sessions WHERE user_id = ?").bind(p.id).first<{
      id: number;
    }>())!.id;

  it("is closed by the re-check once its session is gone, and left alone while it is valid", async () => {
    const a = await connect(ann);
    const sessionId = await sessionOf(ann);
    const me = { id: ann.id, role: "student" as const, sessionId, programCode: BS_CSE };
    await recheckSocketSession(db(), chatBroadcasterFromEnv(env), me, {
      key: programRoomKey(BS_CSE),
    });
    await settle();
    expect(a.closed).toBeNull();

    // The logout landed after the session check and before the accept: its close found no socket.
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
    await recheckSocketSession(db(), chatBroadcasterFromEnv(env), me, {
      key: programRoomKey(BS_CSE),
    });
    await vi.waitFor(() => expect(a.closed?.code).toBe(CHAT_SOCKET_CLOSED_CODE));
  });

  it("is closed when the user was banned or lost the role it connected with", async () => {
    const fake = fakeChatBroadcaster();
    const sessionId = await sessionOf(ann);
    const me = { id: ann.id, role: "student" as const, sessionId, programCode: BS_CSE };
    await env.DB.prepare("UPDATE users SET banned_at = ? WHERE id = ?")
      .bind(Date.now(), ann.id)
      .run();
    await recheckSocketSession(db(), fake, me, { key: programRoomKey(BS_CSE) });
    expect(fake.closed).toEqual([{ userId: ann.id, roomKeys: [programRoomKey(BS_CSE)] }]);

    const mod = await person("mod");
    const modMe = {
      id: mod.id,
      role: "mod" as const,
      sessionId: await sessionOf(mod),
      programCode: null,
    };
    await env.DB.prepare("UPDATE users SET role = 'student' WHERE id = ?").bind(mod.id).run();
    await recheckSocketSession(db(), fake, modMe, { key: programRoomKey(MS_CSE) });
    expect(fake.closed.at(-1)).toEqual({ userId: mod.id, roomKeys: [programRoomKey(MS_CSE)] });
  });
});

describe("closeChatSockets", () => {
  it("covers a student's own room, or every program for a mod or on request", async () => {
    const fake = fakeChatBroadcaster();
    await closeChatSockets(fake, db(), { id: 1, role: "student", programCode: BS_CSE });
    await closeChatSockets(fake, db(), { id: 2, role: "mod", programCode: BS_CSE });
    await closeChatSockets(fake, db(), { id: 3, role: "student", programCode: BS_CSE }, true);
    await closeChatSockets(fake, db(), { id: 4, role: "student", programCode: null });
    expect(fake.closed[0].roomKeys).toEqual([programRoomKey(BS_CSE)]);
    expect(fake.closed[1].roomKeys.length).toBeGreaterThan(30);
    expect(fake.closed[2].roomKeys).toEqual(fake.closed[1].roomKeys);
    expect(fake.closed).toHaveLength(3);
  });
});

describe("announceChatMessage and the broadcaster guarantee", () => {
  const seed = async (opts: {
    status?: "published" | "pending_review";
    createdAt?: number;
    deletedAt?: number | null;
  }) =>
    (
      await db()
        .insert(chatMessages)
        .values({
          authorId: ann.id,
          programCode: BS_CSE,
          roomKey: programRoomKey(BS_CSE),
          body: "announce me",
          clientId: crypto.randomUUID(),
          status: opts.status ?? "published",
          createdAt: opts.createdAt ?? Date.now(),
          expiresAt: (opts.createdAt ?? Date.now()) + limits.chat.messageTtlMs,
          deletedAt: opts.deletedAt ?? null,
        })
        .returning({ id: chatMessages.id })
        .get()
    ).id;

  it("announces a visible message in full, and anything else as removed", async () => {
    const fake = fakeChatBroadcaster();
    const live = await seed({});
    const hidden = await seed({ status: "pending_review" });
    const deleted = await seed({ deletedAt: Date.now() });
    const expired = await seed({ createdAt: Date.now() - limits.chat.messageTtlMs - 1000 });
    for (const id of [live, hidden, deleted, expired]) await announceChatMessage(db(), fake, id);
    await announceChatMessage(db(), fake, 999_999);

    expect(fake.broadcasts.map((b) => b.roomKey)).toEqual(Array(4).fill(programRoomKey(BS_CSE)));
    expect(fake.broadcasts[0].event).toMatchObject({
      type: "message",
      message: { id: live, body: "announce me", myReaction: null },
    });
    expect(fake.broadcasts.slice(1).map((b) => b.event)).toEqual([
      { type: "removed", id: hidden },
      { type: "removed", id: deleted },
      { type: "removed", id: expired },
    ]);
  });

  it("logs a failing broadcaster and never throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeChatBroadcaster({ failing: true });
    const safe = neverThrowing(fake);
    await expect(safe.broadcast(BS_CSE, { type: "removed", id: 1 })).resolves.toBeUndefined();
    await expect(safe.closeUser(1, [BS_CSE])).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(2);
    // The error's name only, never its message.
    expect(spy.mock.calls.flat().join(" ")).not.toContain("refused");
    spy.mockRestore();
  });
});
