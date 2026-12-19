import type { z } from "zod";
import { chatRefusalMessage } from "../../../shared/rejectReasons";
import {
  CHAT_REACTION_KEYS,
  messagePreview,
  type ChatAttachment,
  type ChatMessage,
  type ChatReactionKey,
  type ChatReactResult,
  type ChatSendInput,
  type chatPage,
  type chatRoomList,
  type chatRoomsBrowse,
} from "../../../shared/schemas/chat";
import type { unreadChatFields as chatUnreadFields } from "../../../shared/schemas/inbox";
import {
  courseRoomCode,
  courseRoomKey,
  isTermRoom,
  parseRoomKey,
  programRoomKey,
} from "../../../shared/chatRooms";
import { NSU_PROGRAM_CODES, programCodeOfSuffix } from "../../../shared/studentId";
import { currentTerm } from "../../../shared/terms";
import { chatBroadcasterFromEnv, type ChatBroadcaster } from "../../adapters/chatBroadcaster";
import type { Db } from "../../db/client";
import { limits } from "../../limits";
import { rateLimit, type RateLimitResult } from "../../middleware/rateLimit";
import type { SessionUser } from "../../middleware/types";
import { probingCooldown, recordRejection } from "../../moderation/probing";
import { recordScreening } from "../../moderation/record";
import { forceReviewFromEnv, moderationValues, screen } from "../../moderation/screen";
import { pageParams, toPage } from "../../paging";
import {
  chatRepo,
  isExpired,
  type ChatRow,
  type Quote,
  type ReactionSummary,
} from "../../repos/chat";
import { chatFilesRepo, type ChatFileRow } from "../../repos/chatFiles";
import { chatRoomNotificationsRepo } from "../../repos/chatRoomNotifications";
import { notificationsRepo } from "../../repos/notifications";
import { routineRepo } from "../../repos/routine";
import { sessionsRepo } from "../../repos/sessions";
import { usersRepo } from "../../repos/users";

/** The audit target type of a chat message. */
export const CHAT_MESSAGE = "chat_message";

type ScreenEnv = { SCREEN_FORCE_REVIEW?: string };

/** A room a request is for: its key, kind, code, display name, and the program code stored on a message sent there. */
export type Room = {
  key: string;
  kind: "program" | "course";
  code: string;
  name: string;
  /** Stored on a message: the program for a program room, empty for a course room. */
  programCode: string;
};

const programRoom = (code: string): Room => ({
  key: programRoomKey(code),
  kind: "program",
  code,
  name: programName(code),
  programCode: code,
});

type Who = Pick<SessionUser, "id" | "role" | "programCode">;

const isStaff = (user: Pick<SessionUser, "role">) => user.role !== "student";

/**
 * The one answer to "may this user open this room": the room, or null. A student is in their own
 * program room, and in a course room of the current term while their routine has an entry for it
 * (CSE225 and CSE225L are one room); a mod or admin may open any program room and any well-formed
 * course room of the current term. A past-term room is closed to everyone. Null looks the same whether
 * the room is missing or the user is not in it.
 */
export async function openRoomByKey(
  db: Db,
  user: Who,
  roomKey: string,
  now: number = Date.now(),
): Promise<Room | null> {
  const parsed = parseRoomKey(roomKey);
  if (!parsed) return null;
  if (parsed.kind === "program") {
    if (!Object.hasOwn(NSU_PROGRAM_CODES, parsed.code)) return null;
    return isStaff(user) || user.programCode === parsed.code ? programRoom(parsed.code) : null;
  }
  const term = currentTerm(now);
  if (!isTermRoom(parsed, term) || courseRoomCode(parsed.code) !== parsed.code) return null;
  if (!isStaff(user) && !(await routineRepo(db, user.id).roomCodes(term)).has(parsed.code)) {
    return null;
  }
  return { key: roomKey, kind: "course", code: parsed.code, name: parsed.code, programCode: "" };
}

/**
 * The room a request is for. `course` names a course room of the current term (normalised, then
 * checked by `openRoomByKey`). Without it the request is for a program room: a student always gets
 * their own and any room they name is ignored; a mod or admin gets the named room when it is a real
 * program, else their own. `no_room` is a user with no program room (an admin without a program must
 * pick one); `not_found` is a course room the user may not open, or one that does not exist.
 */
export async function resolveRoom(
  db: Db,
  user: Who,
  requested: { program?: string; course?: string },
  now: number = Date.now(),
): Promise<Room | "no_room" | "not_found"> {
  if (requested.course !== undefined) {
    const code = courseRoomCode(requested.course);
    if (code === null) return "not_found";
    return (
      (await openRoomByKey(db, user, courseRoomKey(currentTerm(now), code), now)) ?? "not_found"
    );
  }
  if (
    isStaff(user) &&
    requested.program !== undefined &&
    Object.hasOwn(NSU_PROGRAM_CODES, requested.program)
  ) {
    return programRoom(requested.program);
  }
  return user.programCode === null ? "no_room" : programRoom(user.programCode);
}

export const programName = (code: string) => NSU_PROGRAM_CODES[code] ?? code;

/** A summary's counts in picker order, only those with at least one. */
const countsOf = (summary: ReactionSummary | undefined): ChatReactResult["reactions"] =>
  CHAT_REACTION_KEYS.flatMap((reaction) => {
    const count = summary?.counts.find((c) => c.reaction === reaction)?.count;
    return count ? [{ reaction, count }] : [];
  });

/** A quote as the room shows it: a message with no text reads "Photo", "Voice note" or its file name. */
const quoteView = (q: Quote | undefined, attachments: ChatAttachment[] = []) =>
  q ? { ...q, body: messagePreview(q.body, attachments) } : null;

/**
 * Rows as the room shows them, with their reaction counts, reply quotes and attachments loaded in
 * three queries however many rows there are (the attachments of quoted messages come with them, so a
 * quote of a photo reads "Photo"). No user id, email, full name or student ID is ever in the view.
 */
export async function toViews(
  db: Db,
  rows: ChatRow[],
  viewerId: number,
  roomKey: string,
  now: number,
): Promise<ChatMessage[]> {
  const repo = chatRepo(db);
  const quoted = rows.flatMap((r) => (r.replyToId === null ? [] : [r.replyToId]));
  const [reactions, quotes, attachments] = await Promise.all([
    repo.reactionsFor(
      rows.map((r) => r.id),
      viewerId,
    ),
    repo.quotesFor(quoted, roomKey, now),
    chatFilesRepo(db).attachmentsFor([...rows.map((r) => r.id), ...quoted]),
  ]);
  return rows.map((r) => {
    const summary = reactions.get(r.id);
    return {
      id: r.id,
      clientId: r.clientId,
      username: r.username,
      body: r.body,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      replyTo:
        r.replyToId === null
          ? null
          : {
              id: r.replyToId,
              message: quoteView(quotes.get(r.replyToId), attachments.get(r.replyToId)),
            },
      reactions: countsOf(summary),
      myReaction: summary?.mine ?? null,
      attachments: attachments.get(r.id) ?? [],
    };
  });
}

/** Whether the user's routine has this course room this term: the only people with a notifications switch. */
const hasCourse = async (db: Db, userId: number, room: Pick<Room, "kind" | "code">, now: number) =>
  room.kind === "course" &&
  (await routineRepo(db, userId).roomCodes(currentTerm(now))).has(room.code);

/** The switch state a room page reports: undefined for a program room or someone not in the course. */
async function notificationsOffOf(
  db: Db,
  userId: number,
  room: Room,
  now: number,
): Promise<boolean | undefined> {
  if (!(await hasCourse(db, userId, room, now))) return undefined;
  return chatRoomNotificationsRepo(db).isOff(userId, room.key);
}

export type NotificationsOutcome =
  | { kind: "rate_limited"; result: RateLimitResult }
  | { kind: "not_found" }
  | { kind: "done"; on: boolean };

/**
 * Turns mention and reply notifications on or off for one course room, as the caller. Idempotent. Only
 * someone whose routine has the course has a switch; anyone else (a mod browsing the room, a past
 * taker) gets `not_found`, the same as a room that does not exist.
 */
export async function setRoomNotifications(
  db: Db,
  user: Pick<SessionUser, "id">,
  room: Room,
  on: boolean,
  now: number = Date.now(),
): Promise<NotificationsOutcome> {
  if (!(await hasCourse(db, user.id, room, now))) return { kind: "not_found" };
  const hit = await rateLimit(
    db,
    `chat:notify-switch:${user.id}`,
    limits.chat.mentions.switchRate.limit,
    limits.chat.mentions.switchRate.windowMs,
    now,
  );
  if (!hit.allowed) return { kind: "rate_limited", result: hit };
  await chatRoomNotificationsRepo(db).setOff(user.id, room.key, !on, now);
  return { kind: "done", on };
}

/**
 * Reads the caller's unread mention and reply rows for a course room they are in, so opening the
 * room (and seeing the message) lets the next mention there notify again. `not_found` for anyone
 * without the course. Rate limited.
 */
export async function readRoomMentions(
  db: Db,
  user: Pick<SessionUser, "id">,
  room: Room,
  now: number = Date.now(),
): Promise<
  | { kind: "rate_limited"; result: RateLimitResult }
  | { kind: "not_found" }
  | { kind: "done"; updated: number }
> {
  if (!(await hasCourse(db, user.id, room, now))) return { kind: "not_found" };
  const hit = await rateLimit(
    db,
    `chat:mentions-read:${user.id}`,
    limits.chat.mentions.readRate.limit,
    limits.chat.mentions.readRate.windowMs,
    now,
  );
  if (!hit.allowed) return { kind: "rate_limited", result: hit };
  return {
    kind: "done",
    updated: await notificationsRepo(db).markChatRoomRead(user.id, room.key, now),
  };
}

/** One page of a room, newest first, or null when the cursor is not valid. */
export async function listRoom(
  db: Db,
  user: Pick<SessionUser, "id">,
  room: Room,
  query: { cursor?: string; limit?: number },
  now: number = Date.now(),
): Promise<z.infer<typeof chatPage> | null> {
  const params = pageParams(query, limits.chat.page);
  if (!params) return null;
  const repo = chatRepo(db);
  const rows = await repo.recentPage(room.key, params.size + 1, params.cursor, now);
  const page = toPage(rows, params.size);
  const [items, mute, notificationsOff] = await Promise.all([
    toViews(db, page.items, user.id, room.key, now),
    repo.activeMute(user.id, now),
    // Only the first page carries the switch: it is what a room reads when it opens or resyncs.
    params.cursor === null ? notificationsOffOf(db, user.id, room, now) : undefined,
  ]);
  return {
    room: {
      kind: room.kind,
      code: room.code,
      name: room.name,
      ...(notificationsOff === undefined ? {} : { notificationsOff }),
    },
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
  // The files can't go with this message: wrong room or shape, or one is missing, used or expired.
  | { kind: "files_refused"; message: string }
  // `created` is false for a retry of a message already stored: nothing new to broadcast.
  | { kind: "published"; message: ChatMessage; created: boolean }
  | { kind: "pending_review" }
  // A retry of a message that was saved, then deleted or expired: it must not come back.
  | { kind: "gone" }
  | { kind: "refused"; message: string };

/** The refusal text for a body and its file names, built from the rules' verdict. Pure: no counting, no audit row. */
async function refusalMessage(
  texts: string[],
  env: ScreenEnv,
  stored: ChatRow["moderationCategory"],
) {
  const outcome = await screen({ texts }, { forceReview: forceReviewFromEnv(env) });
  // A refused message keeps none of its files, so a file name that caused the refusal is no longer
  // here to screen again: the category saved with the message still says why.
  const category = outcome.verdict === "reject" ? outcome.category : (stored ?? outcome.category);
  return chatRefusalMessage(category, outcome.flags.find((f) => f.rule === "url")?.link);
}

/** What a stored message means for its sender, for a retry that finds it already saved. */
async function outcomeOfRow(
  db: Db,
  env: ScreenEnv,
  user: Pick<SessionUser, "id">,
  roomKey: string,
  row: ChatRow,
  now: number,
): Promise<SendOutcome> {
  // A client id that belongs to another room is not a retry of this send: never hand that message back.
  if (row.roomKey !== roomKey) return { kind: "gone" };
  if (row.status === "published") {
    if (row.deletedAt !== null || isExpired(row.expiresAt, now)) return { kind: "gone" };
    const [message] = await toViews(db, [row], user.id, roomKey, now);
    return { kind: "published", message, created: false };
  }
  if (row.status === "pending_review") return { kind: "pending_review" };
  // Refused: say it again without counting another rejection. The rules are pure, so re-running them
  // only rebuilds the words (which link problem it was).
  const names = (await chatFilesRepo(db).attachmentsFor([row.id])).get(row.id) ?? [];
  return {
    kind: "refused",
    message: await refusalMessage(
      [row.body, ...names.map((a) => a.name)].filter((t) => t !== ""),
      env,
      row.moderationCategory,
    ),
  };
}

const FILES_UNAVAILABLE = "One of the files isn't ready or has expired. Add it again.";

/**
 * The files a send carries, or the refusal. Course rooms only. Each must be the sender's own stored,
 * unattached, unexpired upload for this room, and a voice note goes alone with no text. The save
 * checks eligibility again inside its batch; this read gives the names to screen and a clear reason.
 */
async function sendableFiles(
  db: Db,
  user: Pick<SessionUser, "id">,
  room: Room,
  input: ChatSendInput,
  now: number,
): Promise<ChatFileRow[] | Extract<SendOutcome, { kind: "files_refused" }>> {
  if (input.fileIds.length === 0) return [];
  const refuse = (message: string) => ({ kind: "files_refused", message }) as const;
  if (room.kind !== "course") return refuse("Files can only be sent in course rooms.");
  const files = await chatFilesRepo(db).findSendable(input.fileIds, user.id, room.key, now);
  if (files.length !== input.fileIds.length) return refuse(FILES_UNAVAILABLE);
  if (files.some((f) => f.kind === "voice") && (files.length > 1 || input.body !== "")) {
    return refuse("A voice note is sent on its own, with no text or other files.");
  }
  return files;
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
  room: Room,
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
  if (earlier) return outcomeOfRow(db, env, user, room.key, earlier, now);

  if (
    input.replyToId !== undefined &&
    !(await repo.isVisibleInRoom(input.replyToId, room.key, now))
  ) {
    return { kind: "reply_unavailable" };
  }

  const files = await sendableFiles(db, user, room, input, now);
  if (!Array.isArray(files)) return files;

  // File names are text people read, so they are screened with the body. Photos are not: nothing
  // here reads pixels.
  const outcome = await screen(
    { texts: [input.body, ...files.map((f) => f.name)].filter((t) => t !== "") },
    { forceReview: forceReviewFromEnv(env) },
  );
  const values = {
    authorId: user.id,
    programCode: room.programCode,
    roomKey: room.key,
    body: input.body,
    replyToId: input.replyToId ?? null,
    clientId: input.clientId,
  };
  // A refused message keeps no files: they stay free, so fixing the text means sending again, not
  // uploading again. Held and published messages take theirs.
  const saved =
    files.length === 0 || outcome.verdict === "reject"
      ? await repo.insert(values, moderationValues(outcome), now)
      : await chatFilesRepo(db).insertWithFiles(
          values,
          moderationValues(outcome),
          files.map((f) => f.id),
          now,
        );
  // The files were taken by another send between the check and the save: nothing was saved.
  if (!saved) return { kind: "files_refused", message: FILES_UNAVAILABLE };
  const { row, created } = saved;
  // Lost a race with a retry of the same client id: that one already logged it.
  if (!created) return outcomeOfRow(db, env, user, room.key, row, now);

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
  const [message] = await toViews(db, [row], user.id, room.key, now);
  return { kind: "published", message, created: true };
}

/**
 * Tells a room about a message that was just saved and published. The event is the same for every
 * viewer, so `myReaction` is null whoever sent it: each client keeps its own reaction and upserts the
 * rest by id. The broadcaster never throws (see `neverThrowing`), so the save always stands.
 */
export function announceNewMessage(
  broadcaster: ChatBroadcaster,
  roomKey: string,
  message: ChatMessage,
): Promise<void> {
  return broadcaster.broadcast(roomKey, {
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
    const { row, deleted } = state;
    if (row.status !== "published" || deleted || isExpired(row.expiresAt, now)) {
      await broadcaster.broadcast(row.roomKey, { type: "removed", id });
      return;
    }
    // Viewer 0 matches no user, so no reaction is marked as mine.
    const [message] = await toViews(db, [row], 0, row.roomKey, now);
    await announceNewMessage(broadcaster, row.roomKey, message);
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
 * Closes a user's chat sockets in every room they could have open: a student's own program room and
 * the course rooms their routine has for the current term; for a mod or admin (or with `allRooms`,
 * when they were one: pass it on a role change) every program room and every current-term course
 * room that has stored messages as well. Never throws, so the ban, logout or password change that
 * called it is never undone by it.
 *
 * ceiling: a mod or admin means one Durable Object call per NSU program (about 38) plus one per course
 * room, run in parallel. That is rare (bans and role changes are few) and each call is a no-op in an
 * empty room. A staff member's socket in a course room that has had no message in 7 days is missed
 * (the room has no stored message to find) and ends when they leave the screen. Revisit if the program
 * list grows a lot, these actions become frequent, or sockets must end at once everywhere.
 */
export async function closeChatSockets(
  broadcaster: ChatBroadcaster,
  db: Db,
  who: { id: number; role: SessionUser["role"]; programCode: string | null },
  allRooms = false,
): Promise<void> {
  try {
    const staffLike = allRooms || who.role !== "student";
    const keys: string[] = staffLike
      ? Object.keys(NSU_PROGRAM_CODES).map(programRoomKey)
      : who.programCode
        ? [programRoomKey(who.programCode)]
        : [];
    const term = currentTerm();
    for (const code of await routineRepo(db, who.id).roomCodes(term)) {
      keys.push(courseRoomKey(term, code));
    }
    if (staffLike) keys.push(...(await chatRepo(db).courseRoomKeysWithMessages(term)));
    if (keys.length > 0) await broadcaster.closeUser(who.id, [...new Set(keys)]);
  } catch (err) {
    console.error("chat close failed", err instanceof Error ? err.name : "unknown");
  }
}

/**
 * After a routine write: closes the student's sockets in the current-term course rooms they had in
 * `before` (from `routineRepo.roomCodes`) and no longer have. One of two entries for CSE225 and
 * CSE225L going keeps the room, and a change to another term loses nothing. Mods and admins keep
 * access to every room, so nothing is closed for them. Never throws: the routine write stands.
 */
export async function closeLostCourseRooms(
  broadcaster: ChatBroadcaster,
  db: Db,
  user: Pick<SessionUser, "id" | "role">,
  before: ReadonlySet<string>,
  now: number = Date.now(),
): Promise<void> {
  if (isStaff(user) || before.size === 0) return;
  try {
    const term = currentTerm(now);
    const after = await routineRepo(db, user.id).roomCodes(term);
    const lost = [...before].filter((code) => !after.has(code));
    if (lost.length > 0) {
      await broadcaster.closeUser(
        user.id,
        lost.map((code) => courseRoomKey(term, code)),
      );
    }
  } catch (err) {
    console.error("chat close failed", err instanceof Error ? err.name : "unknown");
  }
}

/**
 * Run after a socket upgrade was accepted: a ban, logout or role change that landed between the
 * session check and the accept ran its `closeUser` before this socket existed, so it would survive.
 * Looks the session up again (one cheap indexed read) and, when it is gone, expired, banned, the
 * role changed or the user is no longer in the room, closes this user's sockets in this room. Never throws.
 */
export async function recheckSocketSession(
  db: Db,
  broadcaster: ChatBroadcaster,
  me: Pick<SessionUser, "id" | "role" | "sessionId" | "programCode">,
  room: Pick<Room, "key">,
  now: number = Date.now(),
): Promise<void> {
  try {
    const current = await sessionsRepo(db).userOfSession(me.sessionId);
    const ok =
      current !== null &&
      current.expiresAt > now &&
      current.bannedAt === null &&
      current.role === me.role &&
      // A routine entry removed while the upgrade was in flight ran its close before this socket existed.
      (await openRoomByKey(db, me, room.key, now)) !== null;
    if (!ok) await broadcaster.closeUser(me.id, [room.key]);
  } catch (err) {
    console.error("chat recheck failed", err instanceof Error ? err.name : "unknown");
  }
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
      db,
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
  | { kind: "done"; result: ChatReactResult; changed: boolean; roomKey: string };

/**
 * Sets (or clears, with null) the caller's one reaction on a message. Mute, probing cooldown and the
 * reaction rate limit come first, as for a send; then the message must be one the caller can open:
 * published, not deleted, not expired, in a room they may open (see `openRoomByKey`). Anything
 * else is `not_found`, with no hint that it exists in another room. Writes no audit row. The caller
 * broadcasts only when `changed`, to `roomKey` (the message's room, not the mod's own).
 */
export async function reactToMessage(
  db: Db,
  user: Who,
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

  const target = await repo.reactable(messageId, now);
  // Access is judged against the message's own room, so a message elsewhere looks like a missing one.
  if (!target || !(await openRoomByKey(db, user, target.roomKey, now))) {
    return { kind: "not_found" };
  }

  const written = await repo.setReaction(messageId, user.id, reaction, now);
  if (written === "gone") return { kind: "not_found" };

  const summary = (await repo.reactionsFor([messageId], user.id)).get(messageId);
  return {
    kind: "done",
    result: { reactions: countsOf(summary), myReaction: summary?.mine ?? null },
    changed: written === "changed",
    roomKey: target.roomKey,
  };
}

/**
 * Tells a room a message's reaction counts, read now, after the write and right before the broadcast,
 * so a slower request never sends counts older than a faster one's. Counts only, never who reacted.
 *
 * ceiling: two reactions landing at the same moment can still broadcast in the opposite order of
 * their reads (the read and the send are two steps with no lock between them), so a room may briefly
 * show the older counts. They heal on the next reaction or the next resync, and the reactor's own
 * response is exact. Revisit if rooms visibly disagree for long.
 */
export async function announceReactions(
  db: Db,
  broadcaster: ChatBroadcaster,
  roomKey: string,
  id: number,
): Promise<void> {
  const summary = (await chatRepo(db).reactionsFor([id], 0)).get(id);
  await broadcaster.broadcast(roomKey, {
    type: "reactions",
    id,
    reactions: countsOf(summary),
  });
}

/**
 * The caller's own rooms for the chat list: the program room first (when they have one), then their
 * current-term course rooms by latest message, newest first, rooms without a message last in code
 * order. Each carries its newest visible message for the preview, never a section, faculty, time, or
 * any member list or count.
 */
export async function listOwnRooms(
  db: Db,
  user: Who,
  now: number = Date.now(),
): Promise<z.infer<typeof chatRoomList>["rooms"]> {
  const term = currentTerm(now);
  const courseCodes = [...(await routineRepo(db, user.id).roomCodes(term))];
  const rooms: Room[] = [
    ...(user.programCode ? [programRoom(user.programCode)] : []),
    ...courseCodes.map((code): Room => ({
      key: courseRoomKey(term, code),
      kind: "course",
      code,
      name: code,
      programCode: "",
    })),
  ];
  const latest = await chatRepo(db).latestInRooms(
    rooms.map((r) => r.key),
    now,
  );
  const attachments = await chatFilesRepo(db).attachmentsFor([...latest.values()].map((m) => m.id));
  const items = rooms.map((r) => {
    const m = latest.get(r.key);
    return {
      kind: r.kind,
      code: r.code,
      name: r.name,
      latest: m
        ? {
            id: m.id,
            username: m.username,
            preview: messagePreview(m.body, attachments.get(m.id) ?? []),
            createdAt: m.createdAt,
            expiresAt: m.expiresAt,
          }
        : null,
    };
  });
  const program = items.filter((i) => i.kind === "program");
  const courses = items
    .filter((i) => i.kind === "course")
    .sort((a, b) =>
      a.latest && b.latest
        ? b.latest.id - a.latest.id
        : a.latest
          ? -1
          : b.latest
            ? 1
            : a.code.localeCompare(b.code),
    );
  return [...program, ...courses];
}

/** What a mod or admin may browse: every program, and the current-term course rooms with a recent message. */
export async function browseRooms(
  db: Db,
  now: number = Date.now(),
): Promise<z.infer<typeof chatRoomsBrowse>> {
  const recent = await chatRepo(db).recentCourseRooms(currentTerm(now), now);
  return {
    programs: Object.entries(NSU_PROGRAM_CODES).map(([programCode, name]) => ({
      programCode,
      programName: name,
    })),
    courses: recent.flatMap((r) => {
      const parsed = parseRoomKey(r.roomKey);
      return parsed?.kind === "course" ? [{ code: parsed.code, latestAt: r.latestAt }] : [];
    }),
  };
}

/**
 * The unread dots' inputs: the newest visible message by someone else in the user's own program
 * room, and in each of their current-term course rooms (rooms with none are left out). One batch.
 */
export async function chatUnread(
  db: Db,
  user: Pick<SessionUser, "id" | "programCode">,
  now: number = Date.now(),
): Promise<z.infer<typeof chatUnreadFields>> {
  const term = currentTerm(now);
  const codes = [...(await routineRepo(db, user.id).roomCodes(term))].sort();
  const programKey = user.programCode ? programRoomKey(user.programCode) : null;
  const [latest, mentionKeys] = await Promise.all([
    chatRepo(db).latestInRooms(
      [...(programKey ? [programKey] : []), ...codes.map((c) => courseRoomKey(term, c))],
      now,
      user.id,
    ),
    notificationsRepo(db).unreadChatRoomKeys(user.id),
  ]);
  const roomCodes = new Set(codes);
  return {
    mentionRooms: mentionKeys.flatMap((k) => {
      const room = parseRoomKey(k);
      return room?.kind === "course" && isTermRoom(room, term) && roomCodes.has(room.code)
        ? [room.code]
        : [];
    }),
    chatLatestId: programKey ? (latest.get(programKey)?.id ?? null) : null,
    courseChats: codes.flatMap((code) => {
      const m = latest.get(courseRoomKey(term, code));
      return m ? [{ code, latestId: m.id }] : [];
    }),
  };
}
