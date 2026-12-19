import { z } from "zod";
import { id, instant, page } from "./common";

// The inbox is a list of typed events, not a chat transcript. Resource notifications point back to
// request/share records using minimal IDs, while the resource APIs enforce who may read the details.
// Every notification type. A payload never carries another user's identity.
export const notificationType = z.enum([
  "post_approved",
  "post_rejected",
  // Reports hid the user's post until a moderator looks at it. The payload is `{ targetType, targetId }`.
  "post_hidden",
  "resource_requested",
  "resource_submitted",
  "resource_accepted",
  // A student shared a link or files directly with the user. The payload is `{ shareId }` only.
  "resource_shared",
  // A recipient marked files the user sent as received: `{ requestId }` for a response to a request,
  // `{ shareId }` once every recipient of a direct share has them.
  "resource_received",
  "lost_found_possible_match",
  // A moderator removed something the user posted. The payload is `{ kind, reason }` only.
  "content_removed",
  // Someone mentioned the user, or replied to them, in a course chat room. The payload is
  // `{ roomKey, messageId, reason }` only (`chatMentionPayload`): never a name or the message text.
  "chat_mentioned",
  // An admin checking that web push reaches their own devices.
  "push_test",
]);

export type NotificationType = z.infer<typeof notificationType>;

/** What a `chat_mentioned` row holds, exactly. */
export const chatMentionReason = z.enum(["mention", "reply"]);
export const chatMentionPayload = z.object({
  roomKey: z.string(),
  messageId: z.number().int().positive(),
  reason: chatMentionReason,
});
export type ChatMentionPayload = z.infer<typeof chatMentionPayload>;

/**
 * The content a moderator can remove, by the audit target type `softDelete()` writes. A test keeps
 * this in step with `softDeleteTargets`.
 */
export const removedContentKind = z.enum([
  "resource_request",
  "resource_submission",
  "resource_share",
  "lost_found",
  "chat_message",
]);

export type RemovedContentKind = z.infer<typeof removedContentKind>;

export const notification = z.object({
  id,
  type: notificationType,
  payload: z.record(z.string(), z.unknown()),
  readAt: instant.nullable(),
  createdAt: instant,
});

export type Notification = z.infer<typeof notification>;

export const notificationPage = page(notification);

/** The chat part of the unread answer, so the server builds it in one place. */
export const unreadChatFields = z.object({
  /** The newest visible chat message in the user's own program room that someone else wrote; null without a room or a message. */
  chatLatestId: z.number().int().positive().nullable(),
  /** The same for each of the user's current-term course rooms; rooms with no such message are left out. */
  courseChats: z.array(z.object({ code: z.string(), latestId: z.number().int().positive() })),
  /** Current-term course rooms where the user has an unread mention or reply row, so opening one can read it. Absent from an older answer. */
  mentionRooms: z.array(z.string()).optional(),
});

export const unreadCount = unreadChatFields.extend({
  count: z.number().int().nonnegative(),
});

/** The answer to "mark all read": how many notifications that changed. */
export const readAllResult = z.object({ updated: z.number().int().nonnegative() });
