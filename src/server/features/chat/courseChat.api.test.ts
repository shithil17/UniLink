import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { courseRoomKey, programRoomKey } from "../../../shared/chatRooms";
import { CHAT_SOCKET_CLOSED_CODE } from "../../../shared/schemas/chat";
import {
  chatPage,
  chatRoomList,
  chatRoomsBrowse,
  chatSendResult,
  type ChatMessage,
} from "../../../shared/schemas/chat";
import { unreadCount } from "../../../shared/schemas/inbox";
import { currentTerm, type Term } from "../../../shared/terms";
import { fakeChatBroadcaster } from "../../adapters/chatBroadcaster";
import { app } from "../../app";
import { getDb } from "../../db/client";
import { chatMessages } from "../../db/schema";
import { limits } from "../../limits";
import { SESSION_COOKIE } from "../../middleware/session";
import { chatRepo } from "../../repos/chat";
import { createTestSession, createTestUser } from "../../test/factories";
import {
  closeChatSockets,
  closeLostCourseRooms,
  openRoomByKey,
  recheckSocketSession,
} from "./service";

const db = () => getDb(env.DB);
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const BS_CSE = "42";
const MS_CSE = "50";
const TERM = currentTerm();
const PAST: Term = { year: TERM.year - 1, season: TERM.season };

type Person = { id: number; token: string; username: string; role: "student" | "mod" | "admin" };

async function person(role: Person["role"] = "student", suffix = "042"): Promise<Person> {
  const user = await createTestUser(db(), {
    role,
    studentSuffix: suffix,
    email: `p${Math.random().toString(36).slice(2)}@northsouth.edu`,
    fullName: "Secret Fullname",
  });
  return {
    id: user.id,
    token: await createTestSession(db(), user.id),
    username: user.username,
    role,
  };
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

/** Puts a course in a person's routine directly (the routine route also needs a curriculum). */
async function enrol(p: Person, code: string, over: { term?: Term; section?: number } = {}) {
  const term = over.term ?? TERM;
  const row = await env.DB.prepare(
    `INSERT INTO routine_entries (user_id, term_year, term_season, course_code, section, days, start_minutes, end_minutes, room, faculty_initials, created_at)
     VALUES (?, ?, ?, ?, ?, 'MW', 480, 570, 'NAC501', 'XYZ', ?) RETURNING id`,
  )
    .bind(p.id, term.year, term.season, code, over.section ?? 3, Date.now())
    .first<{ id: number }>();
  return row!.id;
}

const course = (code: string) => `?course=${code}`;

const list = async (p: Person, code: string) => {
  const res = await call("GET", `/api/chat/messages${course(code)}`, p.token);
  return { res, page: res.ok ? chatPage.parse(await res.json()) : null };
};
const bodies = (items: ChatMessage[]) => items.map((m) => m.body);

const send = (p: Person, code: string, body: string, extra: Record<string, unknown> = {}) =>
  call("POST", `/api/chat/messages${course(code)}`, p.token, {
    body,
    clientId: crypto.randomUUID(),
    ...extra,
  });

const react = (p: Person, id: number) =>
  call("PUT", `/api/chat/messages/${id}/reaction`, p.token, { reaction: "like" });
const report = (p: Person, id: number) =>
  call("POST", "/api/reports", p.token, {
    targetType: "chat_message",
    targetId: id,
    reason: "not okay",
  });

/** Inserts a message straight into a room, so a test can set its age. */
async function seed(
  author: Person,
  roomKey: string,
  body: string,
  opts: { createdAt?: number; status?: "published" | "pending_review"; replyToId?: number } = {},
) {
  const createdAt = opts.createdAt ?? Date.now();
  const isCourse = roomKey.startsWith("course:");
  const row = await db()
    .insert(chatMessages)
    .values({
      authorId: author.id,
      programCode: isCourse ? "" : roomKey.slice("program:".length),
      roomKey,
      body,
      clientId: crypto.randomUUID(),
      status: opts.status ?? "published",
      createdAt,
      expiresAt: createdAt + (isCourse ? limits.chat.courseTtlMs : limits.chat.messageTtlMs),
      replyToId: opts.replyToId ?? null,
    })
    .returning({ id: chatMessages.id })
    .get();
  return row.id;
}
const key = (code: string, term: Term = TERM) => courseRoomKey(term, code);

const upgrade = (p: Person, query: string) =>
  app.request(
    `/api/chat/socket${query}`,
    {
      headers: {
        Upgrade: "websocket",
        Origin: "http://localhost",
        cookie: `${SESSION_COOKIE}=${p.token}`,
      },
    },
    env,
  );

const open: WebSocket[] = [];
async function connect(p: Person, code: string) {
  const res = await upgrade(p, course(code));
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  const sock = { ws, closed: null as { code: number } | null };
  ws.addEventListener("close", (e) => {
    sock.closed = { code: e.code };
  });
  open.push(ws);
  return sock;
}
const settle = () => new Promise((r) => setTimeout(r, 80));

afterEach(() => {
  for (const ws of open.splice(0)) {
    try {
      ws.close(1000);
    } catch {
      // Already closed.
    }
  }
});

let ann: Person;
let bob: Person;
let carol: Person;

beforeEach(async () => {
  for (const table of [
    "chat_reactions",
    "chat_messages",
    "chat_mutes",
    "routine_entries",
    "student_courses",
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
  carol = await person("student", "050");
});

describe("who is in a course room", () => {
  it("shares one room between sections, a lab and other programs", async () => {
    await enrol(ann, "CSE225", { section: 1 });
    await enrol(ann, "CSE225", { section: 2 });
    await enrol(bob, "CSE225L");
    await enrol(carol, "cse 225");

    expect((await send(ann, "CSE225", "hello class")).status).toBe(201);
    for (const p of [ann, bob, carol]) {
      const { page } = await list(p, "CSE225L");
      expect(bodies(page!.items)).toEqual(["hello class"]);
      expect(page!.room).toEqual({
        kind: "course",
        code: "CSE225",
        name: "CSE225",
        notificationsOff: false,
      });
    }
  });

  it("answers 404, the same body, for a non-member, a past term and a code with no room", async () => {
    const id = await seed(ann, key("CSE225"), "secret chat");
    const stranger = await person();
    const past = await person();
    await enrol(ann, "CSE225");
    await enrol(past, "CSE225", { term: PAST });
    await enrol(past, "ELECT1");

    const seen: string[] = [];
    for (const who of [stranger, past]) {
      for (const code of ["CSE225", "ELECT1", "OPEN-ELECT", "NOPE"]) {
        const l = await call("GET", `/api/chat/messages${course(code)}`, who.token);
        const s = await send(who, code, "let me in");
        expect([l.status, s.status]).toEqual([404, 404]);
        seen.push(await l.text(), await s.text());
      }
      const sock = await upgrade(who, course("CSE225"));
      expect(sock.status).toBe(404);
      expect((await react(who, id)).status).toBe(404);
      expect((await report(who, id)).status).toBe(404);
    }
    expect(new Set(seen).size).toBe(1);
    expect(await chatRepo(db()).reactable(id, Date.now())).not.toBeNull();
  });

  it("keeps a student out of a course room another student's message is in, but lets staff in", async () => {
    const id = await seed(ann, key("CSE225"), "hi");
    const mod = await person("mod");
    const admin = await person("admin", "000");
    expect((await list(mod, "CSE225")).res.status).toBe(200);
    expect((await list(admin, "CSE225")).res.status).toBe(200);
    expect((await react(mod, id)).status).toBe(200);
    expect((await report(mod, id)).status).toBe(201);
    // Any well-formed code of this term opens, an elective placeholder never does.
    expect((await list(mod, "CSE999")).res.status).toBe(200);
    expect((await list(mod, "ELECT1")).res.status).toBe(404);
  });

  it("lets a member react to and report a message in the room", async () => {
    await enrol(ann, "CSE225");
    await enrol(bob, "CSE225");
    const id = await seed(bob, key("CSE225"), "hi");
    expect((await react(ann, id)).status).toBe(200);
    expect((await report(ann, id)).status).toBe(201);
  });

  it("closes a past-term room to everyone, staff included", async () => {
    const mod = await person("mod");
    await seed(ann, key("CSE225", PAST), "old term");
    const past = key("CSE225", PAST);
    expect(
      await openRoomByKey(db(), { id: mod.id, role: "mod", programCode: BS_CSE }, past),
    ).toBeNull();
    const id = await seed(ann, past, "still stored");
    expect((await react(mod, id)).status).toBe(404);
  });

  it("applies the room check to a program message too", async () => {
    const id = await seed(ann, programRoomKey(MS_CSE), "ms only");
    expect((await react(ann, id)).status).toBe(404);
    expect((await report(ann, id)).status).toBe(404);
    expect((await react(carol, id)).status).toBe(200);
  });
});

describe("leaving a room", () => {
  it("ends access and closes the socket when the last entry goes, and keeps the messages", async () => {
    const a = await enrol(ann, "CSE225", { section: 1 });
    const b = await enrol(ann, "CSE225L");
    await enrol(bob, "CSE225");
    await send(ann, "CSE225", "mine");
    const sock = await connect(ann, "CSE225");
    const other = await connect(bob, "CSE225");

    // One of two entries for the same room: still in.
    expect((await call("DELETE", `/api/routine/${a}`, ann.token)).status).toBe(200);
    await settle();
    expect(sock.closed).toBeNull();
    expect((await list(ann, "CSE225")).res.status).toBe(200);

    expect((await call("DELETE", `/api/routine/${b}`, ann.token)).status).toBe(200);
    await settle();
    expect(sock.closed?.code).toBe(CHAT_SOCKET_CLOSED_CODE);
    expect(other.closed).toBeNull();
    expect((await list(ann, "CSE225")).res.status).toBe(404);
    // The message stays, under her username, for the room.
    expect(bodies((await list(bob, "CSE225")).page!.items)).toEqual(["mine"]);

    // Adding the course again restores access.
    await enrol(ann, "CSE225");
    expect(bodies((await list(ann, "CSE225")).page!.items)).toEqual(["mine"]);
  });

  it("closes on clearing the term, and ignores entries of another term", async () => {
    await enrol(ann, "CSE225");
    const old = await enrol(ann, "CSE225", { term: PAST });
    const sock = await connect(ann, "CSE225");
    expect((await call("DELETE", `/api/routine/${old}`, ann.token)).status).toBe(200);
    await settle();
    expect(sock.closed).toBeNull();
    expect((await call("DELETE", "/api/routine", ann.token)).status).toBe(200);
    await settle();
    expect(sock.closed?.code).toBe(CHAT_SOCKET_CLOSED_CODE);
  });

  it("closes when a course is changed to another room, but not to its own lab", async () => {
    const id = await enrol(ann, "CSE225");
    await env.DB.prepare(
      "INSERT INTO student_courses (user_id, code, title, credits, category, created_at) VALUES (?, 'CSE225L', 'Lab', 1, 'x', 1), (?, 'CSE327', 'Other', 3, 'x', 1)",
    )
      .bind(ann.id, ann.id)
      .run();
    const sock = await connect(ann, "CSE225");
    expect(
      (await call("PATCH", `/api/routine/${id}`, ann.token, { courseCode: "CSE225L" })).status,
    ).toBe(200);
    await settle();
    expect(sock.closed).toBeNull();
    expect(
      (await call("PATCH", `/api/routine/${id}`, ann.token, { courseCode: "CSE327" })).status,
    ).toBe(200);
    await settle();
    expect(sock.closed?.code).toBe(CHAT_SOCKET_CLOSED_CODE);
  });

  it("leaves a mod's sockets alone when their own entry goes", async () => {
    const mod = await person("mod");
    const fake = fakeChatBroadcaster();
    await closeLostCourseRooms(fake, db(), mod, new Set(["CSE225"]));
    expect(fake.closed).toEqual([]);
    await closeLostCourseRooms(fake, db(), ann, new Set(["CSE225"]));
    expect(fake.closed).toEqual([{ userId: ann.id, roomKeys: [key("CSE225")] }]);
  });

  it("re-checks membership after an upgrade, for an entry removed in the meantime", async () => {
    const fake = fakeChatBroadcaster();
    const entry = await enrol(ann, "CSE225");
    const sessionId = (await env.DB.prepare("SELECT id FROM sessions WHERE user_id = ?")
      .bind(ann.id)
      .first<{ id: number }>())!.id;
    const me = { id: ann.id, role: "student" as const, sessionId, programCode: BS_CSE };
    await recheckSocketSession(db(), fake, me, { key: key("CSE225") });
    expect(fake.closed).toEqual([]);
    await env.DB.prepare("DELETE FROM routine_entries WHERE id = ?").bind(entry).run();
    await recheckSocketSession(db(), fake, me, { key: key("CSE225") });
    expect(fake.closed).toEqual([{ userId: ann.id, roomKeys: [key("CSE225")] }]);
  });

  it("closes a student's course rooms on a ban or logout, and every stored room for staff", async () => {
    const mod = await person("mod");
    await enrol(ann, "CSE225");
    await enrol(ann, "CSE225L");
    await seed(bob, key("CSE327"), "somewhere else");
    await seed(bob, key("CSE115", PAST), "last term");
    const fake = fakeChatBroadcaster();
    await closeChatSockets(fake, db(), { id: ann.id, role: "student", programCode: BS_CSE });
    expect(fake.closed[0].roomKeys.toSorted()).toEqual(
      [key("CSE225"), programRoomKey(BS_CSE)].toSorted(),
    );
    await closeChatSockets(fake, db(), { id: mod.id, role: "mod", programCode: BS_CSE });
    expect(fake.closed[1].roomKeys).toContain(key("CSE327"));
    expect(fake.closed[1].roomKeys).not.toContain(key("CSE115", PAST));
    expect(fake.closed[1].roomKeys).toContain(programRoomKey(MS_CSE));
  });
});

describe("no member information", () => {
  it("shows no section, faculty, time, room or member count in any chat response, mods included", async () => {
    await enrol(ann, "CSE225", { section: 7 });
    await enrol(bob, "CSE225", { section: 8 });
    await seed(bob, key("CSE225"), "visible");
    const mod = await person("mod");
    const texts: string[] = [];
    for (const p of [ann, mod]) {
      texts.push(
        await (await call("GET", `/api/chat/messages${course("CSE225")}`, p.token)).text(),
      );
      texts.push(await (await call("GET", "/api/chat/rooms", p.token)).text());
      texts.push(await (await call("GET", "/api/inbox/unread-count", p.token)).text());
    }
    texts.push(await (await call("GET", "/api/chat/rooms/browse", mod.token)).text());
    const all = texts.join("\n");
    expect(all).not.toMatch(
      /XYZ|NAC501|section|faculty|members?|count":[2-9]|"days"|startMinutes/i,
    );
    expect(all).not.toMatch(/Secret Fullname|northsouth|email|studentKey/i);
  });
});

describe("expiry", () => {
  it("lasts 7 days in a course room and 24 hours in a program room, in reads and the purge", async () => {
    await enrol(ann, "CSE225");
    const now = Date.now();
    // Within a room ids rise with time, so the oldest is seeded first.
    const courseWeek = await seed(ann, key("CSE225"), "course 8d", { createdAt: now - 8 * DAY });
    const courseDay = await seed(ann, key("CSE225"), "course 25h", { createdAt: now - 25 * HOUR });
    const programDay = await seed(ann, programRoomKey(BS_CSE), "program 25h", {
      createdAt: now - 25 * HOUR,
    });
    const courseNew = await seed(ann, key("CSE225"), "course new");
    const programNew = await seed(ann, programRoomKey(BS_CSE), "program new");

    // Reads cut at the first expired row, per room.
    expect(bodies((await list(ann, "CSE225")).page!.items)).toEqual(["course new", "course 25h"]);
    const programPage = chatPage.parse(
      await (await call("GET", "/api/chat/messages", ann.token)).json(),
    );
    expect(bodies(programPage.items)).toEqual(["program new"]);
    // The view carries each message's own end.
    const view = (await list(ann, "CSE225")).page!.items.find((m) => m.body === "course 25h")!;
    expect(view.expiresAt).toBe(now - 25 * HOUR + limits.chat.courseTtlMs);

    expect(await chatRepo(db()).purgeDue(now)).toBe(2);
    const left = (await db().select({ id: chatMessages.id }).from(chatMessages).all()).map(
      (r) => r.id,
    );
    expect(left.toSorted((a, b) => a - b)).toEqual(
      [courseDay, courseNew, programNew].toSorted((a, b) => a - b),
    );
    expect(left).not.toContain(courseWeek);
    expect(left).not.toContain(programDay);
  });

  it("keeps a held message and an open report past the end, as in a program room", async () => {
    const now = Date.now();
    const held = await seed(ann, key("CSE225"), "held", {
      createdAt: now - 8 * DAY,
      status: "pending_review",
    });
    const reported = await seed(ann, key("CSE225"), "reported", { createdAt: now - 8 * DAY });
    await env.DB.prepare(
      "INSERT INTO reports (target_type, target_id, reporter_id, reason, status, created_at) VALUES ('chat_message', ?, ?, 'x', 'open', 1)",
    )
      .bind(String(reported), bob.id)
      .run();
    expect(await chatRepo(db()).purgeDue(now)).toBe(0);
    expect(held).toBeGreaterThan(0);
  });
});

describe("rooms stay apart", () => {
  it("never shows a message of one room in another, by list, retry, reply or quote", async () => {
    await enrol(ann, "CSE225");
    await enrol(ann, "CSE327");
    const first = await send(ann, "CSE225", "in 225");
    const sent = chatSendResult.parse(await first.json());
    if (sent.status !== "published") throw new Error("expected published");
    expect(bodies((await list(ann, "CSE327")).page!.items)).toEqual([]);
    const programPage = chatPage.parse(
      await (await call("GET", "/api/chat/messages", ann.token)).json(),
    );
    expect(programPage.items).toEqual([]);

    // The same client id sent to another room is not the same message.
    const retry = await send(ann, "CSE327", "in 225", { clientId: sent.message.clientId });
    expect(retry.status).toBe(410);
    expect(bodies((await list(ann, "CSE327")).page!.items)).toEqual([]);
    // From the same room it is still an ordinary retry.
    expect((await send(ann, "CSE225", "in 225", { clientId: sent.message.clientId })).status).toBe(
      201,
    );

    // A reply to a message of another room is refused.
    const reply = await send(ann, "CSE327", "reply", { replyToId: sent.message.id });
    expect(reply.status).toBe(400);
    expect(await reply.json()).toMatchObject({ error: "reply_unavailable" });

    // A stored reply whose original is in another room reads "unavailable".
    await seed(ann, key("CSE327"), "stray reply", { replyToId: sent.message.id });
    const stray = (await list(ann, "CSE327")).page!.items[0];
    expect(stray.replyTo).toEqual({ id: sent.message.id, message: null });

    // And a student in 327 only cannot react to the 225 message.
    const only327 = await person();
    await enrol(only327, "CSE327");
    expect((await react(only327, sent.message.id)).status).toBe(404);
  });
});

describe("room lists", () => {
  it("lists a student's own rooms: program first, then courses by latest message", async () => {
    await enrol(ann, "CSE115");
    await enrol(ann, "CSE225");
    await enrol(ann, "CSE327");
    await enrol(ann, "ELECT1");
    await enrol(ann, "CSE499A");
    await seed(bob, programRoomKey(BS_CSE), "program hello");
    await seed(bob, key("CSE225"), "older");
    await seed(bob, key("CSE327"), "newer one");
    await seed(bob, key("CSE499A"), "no longer shown", { createdAt: Date.now() - 8 * DAY });
    await seed(bob, key("CSE115", PAST), "last term");

    const res = chatRoomList.parse(await (await call("GET", "/api/chat/rooms", ann.token)).json());
    expect(res.rooms.map((r) => `${r.kind}:${r.code}`)).toEqual([
      "program:42",
      "course:CSE327",
      "course:CSE225",
      "course:CSE115",
      "course:CSE499A",
    ]);
    expect(res.rooms[1].latest).toMatchObject({ username: bob.username, preview: "newer one" });
    expect(res.rooms[3].latest).toBeNull();
    expect(res.rooms[0].name).toMatch(/Computer Science/);
    expect(res.rooms[1].name).toBe("CSE327");
  });

  it("gives mods a browser of programs and current-term course rooms with a recent message", async () => {
    const mod = await person("mod");
    await seed(ann, key("CSE225"), "a");
    await seed(ann, key("CSE327"), "b", { createdAt: Date.now() - DAY });
    await seed(ann, key("CSE115"), "old", { createdAt: Date.now() - 8 * DAY });
    await seed(ann, key("CSE499"), "held", { status: "pending_review" });
    await seed(ann, key("CSE225", PAST), "last term");
    const res = chatRoomsBrowse.parse(
      await (await call("GET", "/api/chat/rooms/browse", mod.token)).json(),
    );
    expect(res.courses.map((c) => c.code)).toEqual(["CSE225", "CSE327"]);
    expect(res.programs.length).toBeGreaterThan(30);
    expect((await call("GET", "/api/chat/rooms/browse", ann.token)).status).toBe(403);
  });
});

describe("unread count per course", () => {
  const unread = async (p: Person) =>
    unreadCount.parse(await (await call("GET", "/api/inbox/unread-count", p.token)).json());

  it("gives the newest message by someone else in each of the user's current-term rooms", async () => {
    await enrol(ann, "CSE225");
    await enrol(ann, "CSE327");
    await enrol(ann, "CSE115");
    const mine = await seed(ann, key("CSE225"), "mine, newest");
    const theirs = await seed(bob, key("CSE225"), "theirs");
    await seed(ann, key("CSE225"), "mine again");
    const other = await seed(bob, key("CSE327"), "other room");
    await seed(bob, key("CSE327"), "held", { status: "pending_review" });
    await seed(bob, key("CSE999"), "not my room");
    const programMsg = await seed(bob, programRoomKey(BS_CSE), "program");

    const res = await unread(ann);
    expect(res.chatLatestId).toBe(programMsg);
    expect(res.courseChats).toEqual([
      { code: "CSE225", latestId: theirs },
      { code: "CSE327", latestId: other },
    ]);
    expect(mine).toBeLessThan(theirs);
    expect((await unread(bob)).courseChats).toEqual([]);
  });
});
