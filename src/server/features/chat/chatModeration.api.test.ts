import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  CHAT_MUTE_LENGTHS,
  CHAT_SOCKET_CLOSED_CODE,
  chatEvent,
  chatMuted,
  chatPage,
  type ChatEvent,
  type ChatMuteLength,
} from "../../../shared/schemas/chat";
import { programRoomKey } from "../../../shared/chatRooms";
import { app } from "../../app";
import { getDb } from "../../db/client";
import { chatMessages, chatMutes } from "../../db/schema";
import { limits } from "../../limits";
import { SESSION_COOKIE } from "../../middleware/session";
import { createTestSession, createTestUser } from "../../test/factories";

const db = () => getDb(env.DB);
const HOUR = 60 * 60 * 1000;
const BS_CSE = "42";

type Person = { id: number; token: string; username: string };

async function person(role: "student" | "mod" | "admin" = "student", suffix = "042") {
  const user = await createTestUser(db(), {
    role,
    studentSuffix: suffix,
    email: `p${Math.random().toString(36).slice(2)}@northsouth.edu`,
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

async function seed(
  author: Person,
  body: string,
  opts: { createdAt?: number; status?: "published" | "pending_review" } = {},
) {
  const row = await db()
    .insert(chatMessages)
    .values({
      authorId: author.id,
      programCode: BS_CSE,
      roomKey: programRoomKey(BS_CSE),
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

type Socket = { events: ChatEvent[]; closed: { code: number } | null };
async function connect(p: Person): Promise<Socket> {
  const res = await app.request(
    "/api/chat/socket",
    {
      headers: {
        Upgrade: "websocket",
        Origin: "http://localhost",
        cookie: `${SESSION_COOKIE}=${p.token}`,
      },
    },
    env,
  );
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  const sock: Socket = { events: [], closed: null };
  ws.addEventListener("message", (e) => {
    const parsed = chatEvent.safeParse(JSON.parse(String(e.data)));
    if (parsed.success) sock.events.push(parsed.data);
  });
  ws.addEventListener("close", (e) => {
    sock.closed = { code: e.code };
  });
  return sock;
}

const report = (p: Person, id: number) =>
  call("POST", "/api/reports", p.token, {
    targetType: "chat_message",
    targetId: id,
    reason: "not okay",
  });

const auditRows = async () =>
  (
    await env.DB.prepare(
      "SELECT actor, action, target_id, before, reason FROM audit_log ORDER BY id",
    ).all<{
      actor: string;
      action: string;
      target_id: string;
      before: string | null;
      reason: string;
    }>()
  ).results;

const muteOf = (id: number) =>
  env.DB.prepare("SELECT expires_at, reason, muted_by FROM chat_mutes WHERE user_id = ?")
    .bind(id)
    .first<{ expires_at: number | null; reason: string; muted_by: number }>();

let ann: Person;
let mod: Person;
let admin: Person;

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
  mod = await person("mod");
  admin = await person("admin", "000");
});

describe("reports and removals reach the room", () => {
  it("hides a message after three different reporters and broadcasts it removed", async () => {
    const author = await person();
    const id = await seed(author, "reported text");
    const watcher = await connect(ann);
    const [r1, r2, r3] = [await person(), await person(), await person()];
    expect((await report(r1, id)).status).toBe(201);
    expect((await report(r2, id)).status).toBe(201);
    await new Promise((r) => setTimeout(r, 30));
    expect(watcher.events).toEqual([]);
    expect((await report(r3, id)).status).toBe(201);
    await vi.waitFor(() => expect(watcher.events).toEqual([{ type: "removed", id }]));
    const page = chatPage.parse(await (await call("GET", "/api/chat/messages", ann.token)).json());
    expect(page.items).toEqual([]);
  });

  it("announces the message when a mod approves a held one, and removed when it is over a day old", async () => {
    const author = await person();
    const fresh = await seed(author, "fresh held", { status: "pending_review" });
    const old = await seed(author, "old held", {
      status: "pending_review",
      createdAt: Date.now() - limits.chat.messageTtlMs - HOUR,
    });
    const watcher = await connect(ann);
    expect(
      (await call("POST", `/api/mod/posts/chat_message/${fresh}/approve`, mod.token, {})).status,
    ).toBe(200);
    expect(
      (await call("POST", `/api/mod/posts/chat_message/${old}/approve`, mod.token, {})).status,
    ).toBe(200);
    await vi.waitFor(() => expect(watcher.events).toHaveLength(2));
    expect(watcher.events[0]).toMatchObject({ type: "message", message: { id: fresh } });
    expect(watcher.events[1]).toEqual({ type: "removed", id: old });
  });

  it("announces a rejected held message as removed", async () => {
    const id = await seed(await person(), "bad", { status: "pending_review" });
    const watcher = await connect(ann);
    const res = await call("POST", `/api/mod/posts/chat_message/${id}/reject`, mod.token, {
      reason: "not for chat",
      category: "off_topic",
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(watcher.events).toEqual([{ type: "removed", id }]));
  });

  it("broadcasts a mod removal from a report, and an admin reversal brings it back, unless it expired", async () => {
    const author = await person();
    const fresh = await seed(author, "reported fresh");
    const old = await seed(author, "reported old");
    await report(ann, fresh);
    await report(ann, old);
    const watcher = await connect(ann);
    const reports = (await (
      await call("GET", "/api/mod/reports?status=open", mod.token)
    ).json()) as {
      items: { id: number; targetId: string }[];
    };
    for (const r of reports.items) {
      const res = await call("POST", `/api/mod/reports/${r.id}/remove`, mod.token, {
        reason: "rude",
      });
      expect(res.status).toBe(200);
    }
    await vi.waitFor(() => expect(watcher.events).toHaveLength(2));
    expect(watcher.events.every((e) => e.type === "removed")).toBe(true);

    await db()
      .update(chatMessages)
      .set({
        createdAt: Date.now() - limits.chat.messageTtlMs - HOUR,
        expiresAt: Date.now() - HOUR,
      })
      .where(eq(chatMessages.id, old));
    const log = await auditRows();
    const removals = (
      await env.DB.prepare("SELECT id, target_id FROM audit_log WHERE action = 'soft_delete'").all<{
        id: number;
        target_id: string;
      }>()
    ).results;
    expect(log.filter((l) => l.action === "soft_delete")).toHaveLength(2);
    for (const row of removals) {
      const res = await call("POST", `/api/admin/audit/${row.id}/reverse`, admin.token, {
        reason: "mistake",
      });
      expect(res.status).toBe(201);
    }
    await vi.waitFor(() => expect(watcher.events).toHaveLength(4));
    const after = watcher.events.slice(2);
    expect(after).toContainEqual(expect.objectContaining({ type: "message" }));
    expect(after).toContainEqual({ type: "removed", id: old });
    expect(after.find((e) => e.type === "message")).toMatchObject({ message: { id: fresh } });
  });

  it("lets a mod remove a message straight from the room, broadcast and audited, and not a student", async () => {
    const id = await seed(await person(), "remove me");
    const watcher = await connect(ann);
    const path = `/api/mod/chat/messages/${id}/remove`;
    expect((await call("POST", path, ann.token, { reason: "rude" })).status).toBe(403);
    expect((await call("POST", path, mod.token, { reason: "rude" })).status).toBe(200);
    await vi.waitFor(() => expect(watcher.events).toEqual([{ type: "removed", id }]));
    expect((await call("POST", path, mod.token, { reason: "rude" })).status).toBe(409);
    expect((await auditRows()).map((r) => r.action)).toEqual(["soft_delete"]);
  });

  it("has no way for a student to ask a moderator about a refused chat message", async () => {
    const res = await call("POST", "/api/lostfound/1/appeal", ann.token, {});
    expect(res.status).not.toBe(200);
  });
});

describe("mute and unmute", () => {
  const mute = (by: Person, target: Person, length: ChatMuteLength, reason = "too loud") =>
    call("POST", `/api/mod/users/${target.id}/mute`, by.token, { length, reason });

  it.each(Object.entries(CHAT_MUTE_LENGTHS))(
    "mutes for %s and logs the length",
    async (key, def) => {
      const before = Date.now();
      expect((await mute(mod, ann, key as ChatMuteLength)).status).toBe(200);
      const row = await muteOf(ann.id);
      if (def.ms === null) expect(row?.expires_at).toBeNull();
      else expect(row!.expires_at).toBeGreaterThanOrEqual(before + def.ms);
      expect(row).toMatchObject({ reason: "too loud", muted_by: mod.id });
      const [entry] = await auditRows();
      expect(entry).toMatchObject({
        actor: String(mod.id),
        action: "mute",
        target_id: String(ann.id),
        reason: `${def.label}: too loud`,
      });
    },
  );

  it("refuses a student, an unknown length, a missing reason and a mute on an admin or another mod", async () => {
    expect((await mute(ann, mod, "1h")).status).toBe(403);
    expect((await mute(mod, ann, "2h" as ChatMuteLength)).status).toBe(400);
    expect((await mute(mod, ann, "1h", "")).status).toBe(400);
    expect((await mute(mod, admin, "1h")).status).toBe(403);
    expect((await mute(mod, await person("mod"), "1h")).status).toBe(403);
    expect((await mute(mod, mod, "1h")).status).toBe(403);
    expect((await mute(admin, await person("mod"), "1h")).status).toBe(200);
    expect(await muteOf(ann.id)).toBeNull();
  });

  it("replaces a mute with one row and keeps the old one in the audit snapshot", async () => {
    await mute(mod, ann, "1d", "first");
    await mute(mod, ann, "1h", "second");
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_mutes").first<{
      n: number;
    }>();
    expect(count?.n).toBe(1);
    expect(await muteOf(ann.id)).toMatchObject({ reason: "second" });
    const rows = await auditRows();
    expect(JSON.parse(rows[1].before!)).toMatchObject({ muteReason: "first" });
  });

  it("stops a muted user sending and reacting, but not reading or reporting, and shows them until and why", async () => {
    const author = await person();
    const id = await seed(author, "hello");
    await mute(mod, ann, "6h", "spam");
    const send = await call("POST", "/api/chat/messages", ann.token, {
      body: "hi",
      clientId: crypto.randomUUID(),
    });
    expect(send.status).toBe(403);
    expect(chatMuted.parse(await send.json())).toMatchObject({ reason: "spam" });
    expect(
      (await call("PUT", `/api/chat/messages/${id}/reaction`, ann.token, { reaction: "like" }))
        .status,
    ).toBe(403);
    const page = chatPage.parse(await (await call("GET", "/api/chat/messages", ann.token)).json());
    expect(page.muted).toMatchObject({ reason: "spam" });
    expect(page.muted?.until).toBeGreaterThan(Date.now());
    expect((await report(ann, id)).status).toBe(201);
  });

  it("closes the user's sockets with 4001 on mute and on unmute", async () => {
    const s = await connect(ann);
    await mute(mod, ann, "1h");
    await vi.waitFor(() => expect(s.closed?.code).toBe(CHAT_SOCKET_CLOSED_CODE));
    const again = await connect(ann);
    const res = await call("POST", `/api/mod/users/${ann.id}/unmute`, mod.token, {
      reason: "ok now",
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(again.closed?.code).toBe(CHAT_SOCKET_CLOSED_CODE));
    expect(await muteOf(ann.id)).toBeNull();
    const rows = await auditRows();
    expect(rows.map((r) => r.action)).toEqual(["mute", "unmute"]);
  });

  it("unmutes, and answers 409 for someone not muted or whose mute has expired", async () => {
    const unmute = (target: Person) =>
      call("POST", `/api/mod/users/${target.id}/unmute`, mod.token, { reason: "fine" });
    expect((await unmute(ann)).status).toBe(409);
    await db()
      .insert(chatMutes)
      .values({
        userId: ann.id,
        mutedBy: mod.id,
        reason: "old",
        mutedAt: Date.now() - 2 * HOUR,
        expiresAt: Date.now() - HOUR,
      });
    expect((await unmute(ann)).status).toBe(409);
    expect(
      (await call("POST", `/api/mod/users/${ann.id}/unmute`, ann.token, { reason: "x" })).status,
    ).toBe(403);
  });

  it("lets an expired mute send again", async () => {
    await db()
      .insert(chatMutes)
      .values({
        userId: ann.id,
        mutedBy: mod.id,
        reason: "old",
        mutedAt: Date.now() - 2 * HOUR,
        expiresAt: Date.now() - HOUR,
      });
    const res = await call("POST", "/api/chat/messages", ann.token, {
      body: "back",
      clientId: crypto.randomUUID(),
    });
    expect(res.status).toBe(201);
  });

  it("shows the current mute in the mod user list and on a message's author, never to students", async () => {
    const id = await seed(ann, "my message");
    await mute(mod, ann, "1d", "spam");
    const users = (await (
      await call("GET", `/api/mod/users?q=${ann.username}`, mod.token)
    ).json()) as {
      items: { username: string; mute: { until: number | null; reason: string } | null }[];
    };
    expect(users.items.find((u) => u.username === ann.username)?.mute).toMatchObject({
      reason: "spam",
    });
    const author = (await (
      await call("GET", `/api/mod/chat/messages/${id}/author`, mod.token)
    ).json()) as { id: number; username: string; mute: unknown };
    expect(author).toMatchObject({ id: ann.id, username: ann.username });
    expect(author.mute).toMatchObject({ reason: "spam" });
    expect((await call("GET", `/api/mod/chat/messages/${id}/author`, ann.token)).status).toBe(403);
    expect((await call("GET", "/api/mod/chat/messages/99999/author", mod.token)).status).toBe(404);
  });

  it("keeps the room browser to mods and admins", async () => {
    expect((await call("GET", "/api/chat/rooms/browse", ann.token)).status).toBe(403);
    expect((await call("GET", "/api/chat/rooms/browse", mod.token)).status).toBe(200);
  });
});
