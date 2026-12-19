import { courseRoomKey } from "../../../shared/chatRooms";
import { mentionedUsernames } from "../../../shared/mentions";
import type { ChatMentionPayload } from "../../../shared/schemas/inbox";
import { currentTerm } from "../../../shared/terms";
import type { PushSender } from "../../adapters/push";
import type { Db } from "../../db/client";
import { limits } from "../../limits";
import { notify } from "../../notify";
import { chatRepo } from "../../repos/chat";
import { chatRoomNotificationsRepo } from "../../repos/chatRoomNotifications";
import { routineMembersAmong } from "../../repos/routine";
import { usersRepo } from "../../repos/users";
import type { Room } from "./service";

/** What the notifier needs of a message that was just published. */
export type PublishedMessage = { id: number; body: string; replyToId: number | null };

/**
 * Who a newly published course room message notifies, and why. In order: the author of the message
 * replied to, then the `@names` in text order, so the cap keeps the most direct addressee first.
 * Dropped before the cap: the sender, names that are not accounts, banned accounts, anyone whose
 * routine for the term lacks the course (staff included), and anyone with the room switched off.
 * "mention" wins over "reply" for a person who is both. Room membership comes only from the routine,
 * and nothing here tells the sender who was or was not in the room.
 *
 * Reads: one username lookup (at most `lookupMax` names, on the unique index), one routine read and
 * one switch read (both over at most `lookupMax + 1` ids), and the replied-to author.
 */
export async function chatMentionTargets(
  db: Db,
  room: Pick<Room, "kind" | "key" | "code">,
  senderId: number,
  message: PublishedMessage,
  now: number = Date.now(),
): Promise<{ userId: number; reason: ChatMentionPayload["reason"] }[]> {
  const term = currentTerm(now);
  // Course rooms of the current term only: an old room's key never matches, so nothing is sent for it.
  if (room.kind !== "course" || room.key !== courseRoomKey(term, room.code)) return [];
  const names = mentionedUsernames(message.body).slice(0, limits.chat.mentions.lookupMax);
  const [named, replyAuthor] = await Promise.all([
    usersRepo(db).activeByUsernames(names),
    message.replyToId === null
      ? undefined
      : chatRepo(db)
          .authorIdsByIds([message.replyToId])
          .then((m) => m.get(message.replyToId!)),
  ]);
  const idOf = new Map(named.map((u) => [u.username, u.id]));
  const mentioned = names.flatMap((n) => {
    const id = idOf.get(n);
    return id === undefined ? [] : [id];
  });
  // A replied-to author who is banned or gone is dropped here like a banned name.
  const replyId =
    replyAuthor !== undefined && (await usersRepo(db).activeAmong([replyAuthor])).has(replyAuthor)
      ? replyAuthor
      : undefined;

  const ordered = [...new Set([...(replyId === undefined ? [] : [replyId]), ...mentioned])].filter(
    (id) => id !== senderId,
  );
  if (ordered.length === 0) return [];
  const [members, off] = await Promise.all([
    routineMembersAmong(db, term, room.code, ordered),
    chatRoomNotificationsRepo(db).offAmong(ordered, room.key),
  ]);
  const mentionedSet = new Set(mentioned);
  return ordered
    .filter((id) => members.has(id) && !off.has(id))
    .slice(0, limits.chat.mentions.notifyMax)
    .map((userId) => ({ userId, reason: mentionedSet.has(userId) ? "mention" : "reply" }));
}

/**
 * Notifies the people a newly published course room message mentions or replies to, through
 * `notify()` (an inbox row each, then a generic push). Call it only for a message that was just
 * published by a send, never for a retry, a held or refused message, or an approval. Never throws:
 * the message is already saved and a failure here must not undo or delay it (the route runs this after
 * the response). The payload is `{ roomKey, messageId, reason }` and nothing else.
 */
export async function notifyChatMentions(
  db: Db,
  push: PushSender | null,
  room: Pick<Room, "kind" | "key" | "code">,
  senderId: number,
  message: PublishedMessage,
  now: number = Date.now(),
): Promise<void> {
  try {
    const targets = await chatMentionTargets(db, room, senderId, message, now);
    for (const reason of ["mention", "reply"] as const) {
      const ids = targets.filter((t) => t.reason === reason).map((t) => t.userId);
      const payload: ChatMentionPayload = { roomKey: room.key, messageId: message.id, reason };
      await notify(db, ids, "chat_mentioned", payload, { now, push });
    }
  } catch (err) {
    console.error("chat mention notify failed", err instanceof Error ? err.name : "unknown");
  }
}
