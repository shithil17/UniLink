import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { cronJobs, runCronJobs } from "../../cron";
import { getDb } from "../../db/client";
import { chatMessages, chatMutes, chatReactions } from "../../db/schema";
import { limits } from "../../limits";
import { isExpired, purgeBatchQuery } from "../../repos/chat";
import { createTestUser } from "../../test/factories";

const db = () => getDb(env.DB);
const HOUR = 60 * 60 * 1000;
const TTL = limits.chat.messageTtlMs;
const NOW = 10 * 24 * HOUR;
const OLD = NOW - TTL - HOUR;

type Status = "published" | "pending_review" | "rejected";
let author: { id: number };
let other: { id: number };

async function seed(
  opts: { status?: Status; createdAt?: number; deleted?: boolean; replyToId?: number } = {},
): Promise<number> {
  const row = await db()
    .insert(chatMessages)
    .values({
      authorId: author.id,
      programCode: "42",
      body: "hello",
      clientId: crypto.randomUUID(),
      status: opts.status ?? "published",
      createdAt: opts.createdAt ?? OLD,
      deletedAt: opts.deleted ? OLD : null,
      replyToId: opts.replyToId ?? null,
    })
    .returning({ id: chatMessages.id })
    .get();
  return row.id;
}

const openReport = (id: number) =>
  env.DB.prepare(
    "INSERT INTO reports (target_type, target_id, reporter_id, reason, status, created_at) VALUES ('chat_message', ?, ?, 'rude', 'open', ?)",
  )
    .bind(String(id), other.id, OLD)
    .run();

const exists = async (id: number) =>
  (await env.DB.prepare("SELECT 1 x FROM chat_messages WHERE id = ?").bind(id).first()) !== null;
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) n FROM ${table}`).first<{ n: number }>())!.n;
const run = (now = NOW) => runCronJobs(db(), now, cronJobs, { POST_PHOTOS: env.POST_PHOTOS });
const purgeAudit = async (target: string) =>
  (
    await env.DB.prepare(
      "SELECT actor, target_id, reason FROM audit_log WHERE action = 'cron_purge' AND target_type = ?",
    )
      .bind(target)
      .all<{ actor: string; target_id: string; reason: string }>()
  ).results;

beforeEach(async () => {
  for (const table of [
    "chat_reactions",
    "chat_messages",
    "chat_mutes",
    "reports",
    "users",
    "audit_log",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  author = await createTestUser(db(), { studentSuffix: "042" });
  other = await createTestUser(db(), { studentSuffix: "042" });
});

describe("chat message purge", () => {
  it("deletes old messages of every status and keeps fresh ones", async () => {
    const gone = [
      await seed(),
      await seed({ status: "rejected" }),
      await seed({ deleted: true }),
      await seed({ status: "pending_review", deleted: true }),
    ];
    const fresh = [await seed({ createdAt: NOW - TTL + HOUR }), await seed({ createdAt: NOW })];
    const removed = await run();
    expect(removed["chat_messages:purge"]).toBe(gone.length);
    for (const id of gone) expect(await exists(id)).toBe(false);
    for (const id of fresh) expect(await exists(id)).toBe(true);
  });

  it("treats exactly 24 hours like isExpired()", async () => {
    const exact = await seed({ createdAt: NOW - TTL });
    const justUnder = await seed({ createdAt: NOW - TTL + 1 });
    expect(isExpired(NOW - TTL, NOW)).toBe(true);
    expect(isExpired(NOW - TTL + 1, NOW)).toBe(false);
    await run();
    expect(await exists(exact)).toBe(false);
    expect(await exists(justUnder)).toBe(true);
  });

  it("keeps a message with an open report, and purges it once the report is closed", async () => {
    const id = await seed();
    await openReport(id);
    await run();
    expect(await exists(id)).toBe(true);
    await env.DB.prepare("UPDATE reports SET status = 'dismissed'").run();
    await run();
    expect(await exists(id)).toBe(false);
  });

  it("keeps a message waiting in the mod queue, and purges it after a decision", async () => {
    const approved = await seed({ status: "pending_review" });
    const rejected = await seed({ status: "pending_review" });
    expect((await run())["chat_messages:purge"]).toBe(0);
    expect(await exists(approved)).toBe(true);
    await env.DB.prepare("UPDATE chat_messages SET status = 'published' WHERE id = ?")
      .bind(approved)
      .run();
    await env.DB.prepare("UPDATE chat_messages SET status = 'rejected' WHERE id = ?")
      .bind(rejected)
      .run();
    await run();
    expect(await exists(approved)).toBe(false);
    expect(await exists(rejected)).toBe(false);
  });

  it("deletes the reactions with their message and leaves a kept message's alone", async () => {
    const old = await seed();
    const fresh = await seed({ createdAt: NOW });
    for (const id of [old, fresh]) {
      await db().insert(chatReactions).values({
        messageId: id,
        userId: other.id,
        reaction: "like",
        createdAt: NOW,
      });
    }
    await run();
    const left = await db().select().from(chatReactions).all();
    expect(left.map((r) => r.messageId)).toEqual([fresh]);
  });

  it("lets a kept reply survive its purged original", async () => {
    const original = await seed();
    const reply = await seed({ createdAt: NOW, replyToId: original });
    await run();
    expect(await exists(original)).toBe(false);
    expect(await exists(reply)).toBe(true);
  });

  it("works through more rows than one batch, and finishes a capped run the next night", async () => {
    const { batchRows, maxBatches } = limits.chat.purge;
    const total = batchRows * maxBatches + 7;
    const values = Array.from({ length: total }, () => ({
      authorId: author.id,
      programCode: "42",
      body: "x",
      clientId: crypto.randomUUID(),
      status: "published" as const,
      createdAt: OLD,
    }));
    // Chunked to stay inside D1's bound-parameter cap.
    const perInsert = Math.floor(limits.d1MaxBoundParams / 6);
    for (let i = 0; i < values.length; i += perInsert) {
      await db()
        .insert(chatMessages)
        .values(values.slice(i, i + perInsert));
    }
    expect((await run())["chat_messages:purge"]).toBe(batchRows * maxBatches);
    expect(await count("chat_messages")).toBe(7);
    expect((await run())["chat_messages:purge"]).toBe(7);
    expect(await count("chat_messages")).toBe(0);
  });

  it("writes one audit row with the count, and none when there is nothing to purge", async () => {
    await seed();
    await seed();
    await seed({ createdAt: NOW });
    await run();
    expect(await purgeAudit("chat_message")).toEqual([
      { actor: "system", target_id: "chat_messages:purge", reason: "removed 2 rows" },
    ]);
    await run();
    expect(await purgeAudit("chat_message")).toHaveLength(1);
  });

  it("walks the created_at index, not the table", async () => {
    const query = purgeBatchQuery(db(), NOW, limits.chat.purge.batchRows).toSQL();
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
      .bind(...query.params)
      .all<{ detail: string }>();
    expect(plan.results.map((r) => r.detail).join("\n")).toContain("chat_messages_created_idx");
  });
});

describe("chat mute purge", () => {
  it("deletes expired mutes only, never indefinite or running ones, with its own audit row", async () => {
    const third = await createTestUser(db(), { studentSuffix: "042" });
    const mute = (userId: number, expiresAt: number | null) =>
      db()
        .insert(chatMutes)
        .values({ userId, mutedBy: null, reason: "spam", mutedAt: 1, expiresAt });
    await mute(author.id, NOW - 1);
    await mute(other.id, null);
    await mute(third.id, NOW + HOUR);
    const removed = await run();
    expect(removed["chat_mutes:expired"]).toBe(1);
    const left = await db().select().from(chatMutes).all();
    expect(left.map((m) => m.userId).sort((a, b) => a - b)).toEqual(
      [other.id, third.id].sort((a, b) => a - b),
    );
    expect(await purgeAudit("chat_mute")).toEqual([
      { actor: "system", target_id: "chat_mutes:expired", reason: "removed 1 rows" },
    ]);
    await run();
    expect(await purgeAudit("chat_mute")).toHaveLength(1);
  });

  it("treats a mute ending exactly now as over", async () => {
    await db()
      .insert(chatMutes)
      .values({ userId: author.id, mutedBy: null, reason: "x", mutedAt: 1, expiresAt: NOW });
    await run();
    expect(await count("chat_mutes")).toBe(0);
  });
});
