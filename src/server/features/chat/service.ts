import type { z } from "zod";
import { chatRefusalMessage } from "../../../shared/rejectReasons";
import {
  CHAT_REACTION_KEYS,
  type ChatMessage,
  type ChatReactionKey,
  type ChatReactResult,
  type ChatSendInput,
  type chatPage,
} from "../../../shared/schemas/chat";
import { NSU_PROGRAM_CODES, programCodeOfSuffix } from "../../../shared/studentId";
import { chatBroadcasterFromEnv, type ChatBroadcaster } from "../../adapters/chatBroadcaster";
import type { Db } from "../../db/client";
import { limits } from "../../limits";
import { rateLimit, type RateLimitResult } from "../../middleware/rateLimit";
import type { SessionUser } from "../../middleware/types";
import { probingCooldown, recordRejection } from "../../moderation/probing";
import { recordScreening } from "../../moderation/record";
import { forceReviewFromEnv, moderationValues, screen } from "../../moderation/screen";
import { pageParams, toPage } from "../../paging";
import { chatRepo, isExpired, type ChatRow, type ReactionSummary } from "../../repos/chat";
import { usersRepo } from "../../repos/users";

/** The audit target type of a chat message. */
export const CHAT_MESSAGE = "chat_message";

type ScreenEnv = { SCREEN_FORCE_REVIEW?: string };

/**
 * The room a request is for, or null when the user has none (an admin without a program must pick
 * one). A student always gets their own program's room and any room they name is ignored; a mod or
 * admin gets the named room when it is a real program, else their own.
 */
export function resolveRoom(
  user: Pick<SessionUser, "role" | "programCode">,
  requested: string | undefined,
): string | null {
  if (
    user.role !== "student" &&
    requested !== undefined &&
    Object.hasOwn(NSU_PROGRAM_CODES, requested)
  ) {
    return requested;
  }
  return user.programCode;
}

export const programName = (code: string) => NSU_PROGRAM_CODES[code] ?? code;

/** A summary's counts in picker order, only those with at least one. */
const countsOf = (summary: ReactionSummary | undefined): ChatReactResult["reactions"] =>
  CHAT_REACTION_KEYS.flatMap((reaction) => {
    const count = summary?.counts.find((c) => c.reaction === reaction)?.count;
    return count ? [{ reaction, count }] : [];
  });

/**
 * Rows as the room shows them, with their reaction counts and reply quotes loaded in two queries
 * however many rows there are. No user id, email, full name or student ID is ever in the view.
 */
export async function toViews(
  db: Db,
  rows: ChatRow[],
  viewerId: number,
  programCode: string,
  now: number,
): Promise<ChatMessage[]> {
  const repo = chatRepo(db);
  const [reactions, quotes] = await Promise.all([
    repo.reactionsFor(
      rows.map((r) => r.id),
      viewerId,
    ),
    repo.quotesFor(
      rows.flatMap((r) => (r.replyToId === null ? [] : [r.replyToId])),
      programCode,
      now,
    ),
  ]);
  return rows.map((r) => {
    const summary = reactions.get(r.id);
    return {
      id: r.id,
      clientId: r.clientId,
      username: r.username,
      body: r.body,
      createdAt: r.createdAt,
      replyTo:
        r.replyToId === null ? null : { id: r.replyToId, message: quotes.get(r.replyToId) ?? null },
      reactions: countsOf(summary),
      myReaction: summary?.mine ?? null,
    };
  });
}

/** One page of a room, newest first, or null when the cursor is not valid. */
export async function listRoom(
  db: Db,
  user: Pick<SessionUser, "id">,
  programCode: string,
  query: { cursor?: string; limit?: number },
  now: number = Date.now(),
): Promise<z.infer<typeof chatPage> | null> {
  const params = pageParams(query, limits.chat.page);
  if (!params) return null;
  const repo = chatRepo(db);
  const rows = await repo.recentPage(programCode, params.size + 1, params.cursor, now);
  const page = toPage(rows, params.size);
  const [items, mute] = await Promise.all([
    toViews(db, page.items, user.id, programCode, now),
    repo.activeMute(user.id, now),
  ]);
  return {
    programCode,
    programName: programName(programCode),
    muted: mute ? { until: mute.expiresAt, reason: mute.reason } : null,
    items,
    nextCursor: page.nextCursor,
  };
}

export type SendOutcome =
  | { kind: "muted"; until: number | null; reason: string }
  | { kind: "cooldown"; retryAfterMs: number }
  | { kind: "rate_limited"; result: RateLimitResult }
  | { kind: "reply_unavailable" }
  // `created` is false for a retry of a message already stored: nothing new to broadcast.
  | { kind: "published"; message: ChatMessage; created: boolean }
  | { kind: "pending_review" }
  | { kind: "refused"; message: string };

/** The refusal text for a body, built from the rules' verdict. Pure: no counting, no audit row. */
async function refusalMessage(body: string, env: ScreenEnv) {
  const outcome = await screen({ texts: [body] }, { forceReview: forceReviewFromEnv(env) });
  return chatRefusalMessage(outcome.category, outcome.flags.find((f) => f.rule === "url")?.link);
}

/** What a stored message means for its sender, for a retry that finds it already saved. */
async function outcomeOfRow(
  db: Db,
  env: ScreenEnv,
  user: Pick<SessionUser, "id">,
  programCode: string,
  row: ChatRow,
  now: number,
): Promise<SendOutcome> {
  if (row.status === "published") {
    const [message] = await toViews(db, [row], user.id, programCode, now);
    return { kind: "published", message, created: false };
  }
  if (row.status === "pending_review") return { kind: "pending_review" };
  // Refused: say it again without counting another rejection. The rules are pure, so re-running them
  // only rebuilds the words (which link problem it was).
  return { kind: "refused", message: await refusalMessage(row.body, env) };
}

/**
 * The chat send sequence: mute, probing cooldown, rate limit, a retry of an already-stored client id,
 * the reply target, the screen, the insert. It does not use `submitPost()`: chat has no new-account
 * wait, and a message that passes writes no audit row (one per line would flood the log and the D1
 * write allowance). Held and refused messages are logged, and a refusal counts towards probing.
 * A broadcast belongs after a `published` outcome with `created: true`.
 *
 * ceiling: chat skips `canPost()`'s 24-hour wait, so signup is the only gate: it does not verify the
 * email or the student ID, and an unused, well-formed ID is enough to get in, held back only by the
 * per-IP signup limit. Revisit if throwaway accounts show up, or when email verification ships.
 */
export async function sendMessage(
  db: Db,
  env: ScreenEnv,
  user: Pick<SessionUser, "id">,
  programCode: string,
  input: ChatSendInput,
  now: number = Date.now(),
): Promise<SendOutcome> {
  const repo = chatRepo(db);

  const mute = await repo.activeMute(user.id, now);
  if (mute) return { kind: "muted", until: mute.expiresAt, reason: mute.reason };

  const cooldown = await probingCooldown(db, user, now);
  if (!cooldown.ok) return { kind: "cooldown", retryAfterMs: cooldown.retryAfterMs };

  const hit = await rateLimit(
    db,
    `chat:send:${user.id}`,
    limits.chat.send.limit,
    limits.chat.send.windowMs,
    now,
  );
  if (!hit.allowed) return { kind: "rate_limited", result: hit };

  const earlier = await repo.findByClientId(user.id, input.clientId);
  if (earlier) return outcomeOfRow(db, env, user, programCode, earlier, now);

  if (
    input.replyToId !== undefined &&
    !(await repo.isVisibleInRoom(input.replyToId, programCode, now))
  ) {
    return { kind: "reply_unavailable" };
  }

  const outcome = await screen({ texts: [input.body] }, { forceReview: forceReviewFromEnv(env) });
  const { row, created } = await repo.insert(
    {
      authorId: user.id,
      programCode,
      body: input.body,
      replyToId: input.replyToId ?? null,
      clientId: input.clientId,
    },
    moderationValues(outcome),
    now,
  );
  // Lost a race with a retry of the same client id: that one already logged it.
  if (!created) return outcomeOfRow(db, env, user, programCode, row, now);

  if (outcome.verdict !== "approve") {
    await recordScreening(db, outcome, { type: CHAT_MESSAGE, id: row.id }, now);
  }
  if (outcome.verdict === "reject") {
    await recordRejection(db, user.id, now);
    return {
      kind: "refused",
      message: chatRefusalMessage(
        outcome.category,
        outcome.flags.find((f) => f.rule === "url")?.link,
      ),
    };
  }
  if (outcome.verdict === "review") return { kind: "pending_review" };
  const [message] = await toViews(db, [row], user.id, programCode, now);
  return { kind: "published", message, created: true };
}

/**
 * Tells a room about a message that was just saved and published. The event is the same for every
 * viewer, so `myReaction` is null whoever sent it: each client keeps its own reaction and upserts the
 * rest by id. The broadcaster never throws (see `neverThrowing`), so the save always stands.
 */
export function announceNewMessage(
  broadcaster: ChatBroadcaster,
  programCode: string,
  message: ChatMessage,
): Promise<void> {
  return broadcaster.broadcast(programCode, {
    type: "message",
    message: { ...message, myReaction: null },
  });
}

/**
 * Reads the message as it is now and tells its room: `message` with the full view when students can
 * see it (published, not deleted, not expired), else `removed`. Call it after anything that hides,
 * restores, approves or reverses a message (a restored message that has expired is announced as
 * removed, never as a message).
 */
export async function announceChatMessage(
  db: Db,
  broadcaster: ChatBroadcaster,
  id: number,
  now: number = Date.now(),
): Promise<void> {
  // The change that called this already stands, so a failed read is logged, never thrown.
  try {
    const state = await chatRepo(db).stateOf(id);
    if (!state) return;
    const { row, programCode, deleted } = state;
    if (row.status !== "published" || deleted || isExpired(row.createdAt, now)) {
      await broadcaster.broadcast(programCode, { type: "removed", id });
      return;
    }
    // Viewer 0 matches no user, so no reaction is marked as mine.
    const [message] = await toViews(db, [row], 0, programCode, now);
    await announceNewMessage(broadcaster, programCode, message);
  } catch (err) {
    console.error("chat announce failed", err instanceof Error ? err.name : "unknown");
  }
}

/**
 * The one hook every moderation path calls after it hides, restores, approves, rejects or removes
 * something: when it is a chat message, its room is told how it stands now. A no-op for any other
 * type, so a call site needs no check of its own. Never throws.
 */
export async function announceModeratedChange(
  env: Pick<Env, "CHAT_ROOMS">,
  db: Db,
  targetType: string,
  id: number,
): Promise<void> {
  if (targetType !== CHAT_MESSAGE) return;
  await announceChatMessage(db, chatBroadcasterFromEnv(env), id);
}

/**
 * Closes a user's chat sockets in every room they could have open: a student's own program, or every
 * program when `allRooms` is set (they are a mod or admin, or were one: pass it on a role change).
 * Never throws, so the ban, logout or password change that called it is never undone by it.
 *
 * ceiling: a mod or admin means one Durable Object call per NSU program (about 38), run in parallel.
 * That is rare (bans and role changes are few) and each call is a no-op in an empty room. Revisit if
 * the program list grows a lot or these actions become frequent.
 */
export async function closeChatSockets(
  broadcaster: ChatBroadcaster,
  who: { id: number; role: SessionUser["role"]; programCode: string | null },
  allRooms = false,
): Promise<void> {
  const codes =
    allRooms || who.role !== "student"
      ? Object.keys(NSU_PROGRAM_CODES)
      : who.programCode
        ? [who.programCode]
        : [];
  if (codes.length > 0) await broadcaster.closeUser(who.id, codes);
}

/** `closeChatSockets` for a user known only by id (the target of a mod action). A missing user is skipped. */
export async function closeChatSocketsOfUser(
  broadcaster: ChatBroadcaster,
  db: Db,
  userId: number,
  allRooms = false,
): Promise<void> {
  try {
    const user = await usersRepo(db).findById(userId);
    if (!user) return;
    await closeChatSockets(
      broadcaster,
      { id: user.id, role: user.role, programCode: programCodeOfSuffix(user.studentSuffix) },
      allRooms,
    );
  } catch (err) {
    console.error("chat close failed", err instanceof Error ? err.name : "unknown");
  }
}

export type ReactOutcome =
  | { kind: "muted"; until: number | null; reason: string }
  | { kind: "cooldown"; retryAfterMs: number }
  | { kind: "rate_limited"; result: RateLimitResult }
  | { kind: "not_found" }
  | { kind: "done"; result: ChatReactResult; changed: boolean; programCode: string };

/**
 * Sets (or clears, with null) the caller's one reaction on a message. Mute, probing cooldown and the
 * reaction rate limit come first, as for a send; then the message must be one the caller can open:
 * published, not deleted, not expired, in their own room unless they are a mod or admin. Anything
 * else is `not_found`, with no hint that it exists in another room. Writes no audit row. The caller
 * broadcasts only when `changed`, to `programCode` (the message's room, not the mod's own).
 */
export async function reactToMessage(
  db: Db,
  user: Pick<SessionUser, "id" | "role" | "programCode">,
  messageId: number,
  reaction: ChatReactionKey | null,
  now: number = Date.now(),
): Promise<ReactOutcome> {
  const repo = chatRepo(db);

  const mute = await repo.activeMute(user.id, now);
  if (mute) return { kind: "muted", until: mute.expiresAt, reason: mute.reason };

  const cooldown = await probingCooldown(db, user, now);
  if (!cooldown.ok) return { kind: "cooldown", retryAfterMs: cooldown.retryAfterMs };

  const hit = await rateLimit(
    db,
    `chat:react:${user.id}`,
    limits.chat.react.limit,
    limits.chat.react.windowMs,
    now,
  );
  if (!hit.allowed) return { kind: "rate_limited", result: hit };

  const isStaff = user.role !== "student";
  if (!isStaff && user.programCode === null) return { kind: "not_found" };
  const target = await repo.reactable(messageId, isStaff ? null : user.programCode, now);
  if (!target) return { kind: "not_found" };

  const written = await repo.setReaction(messageId, user.id, reaction, now);
  if (written === "gone") return { kind: "not_found" };

  const summary = (await repo.reactionsFor([messageId], user.id)).get(messageId);
  return {
    kind: "done",
    result: { reactions: countsOf(summary), myReaction: summary?.mine ?? null },
    changed: written === "changed",
    programCode: target.programCode,
  };
}

/** Tells a room a message's fresh reaction counts: counts only, never who reacted. */
export function announceReactions(
  broadcaster: ChatBroadcaster,
  programCode: string,
  id: number,
  reactions: ChatReactResult["reactions"],
): Promise<void> {
  return broadcaster.broadcast(programCode, { type: "reactions", id, reactions });
}
