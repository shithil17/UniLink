import { z } from "zod";
import { parseRoomKey } from "../../shared/chatRooms";
import {
  chatMentionPayload,
  removedContentKind,
  type NotificationType,
  type RemovedContentKind,
} from "../../shared/schemas/inbox";
import type { Hue } from "./courseHue";

// Inbox presentation is derived from the shared notification contract. Keeping labels, icon colors,
// and destinations here means the general inbox screen can safely route resource events without
// needing special-case logic inside each notification row.
// ceiling: the nav badge reads "9+" past this count so it never outgrows the tab. Revisit if
// students ask for exact counts.
export const INBOX_BADGE_MAX = 9;

// ceiling: the unread count refreshes on window focus and on this interval while the app is open.
// Each poll is one indexed count on the server. Revisit if D1 reads climb or students want it live.
export const INBOX_POLL_MS = 60_000;

/** The badge text: the count, or "9+" past the cap. Empty at zero (the badge is hidden). */
export function badgeLabel(count: number): string {
  if (count <= 0) return "";
  return count > INBOX_BADGE_MAX ? `${INBOX_BADGE_MAX}+` : String(count);
}

// The words for each notification type live in shared code so web push uses the same text.
export {
  CATEGORY_LABEL,
  notificationCategory,
  notificationCopy,
  type NotificationCategory,
  type NotificationCopy,
} from "../../shared/notificationCopy";

/**
 * The course hue that tints each notification kind's icon: good news (live, accepted) is mint, bad
 * news rose, a request sky, a submitted link lilac, a possible lost-and-found match butter. The
 * admin's test push has no meaning of its own and takes the neutral default, sky. A `Record` over
 * every kind, so a new kind without a hue fails the type check.
 */
export const NOTIFICATION_HUE: Record<NotificationType, Hue> = {
  post_approved: "mint",
  post_rejected: "rose",
  post_hidden: "butter",
  resource_requested: "sky",
  resource_submitted: "lilac",
  resource_accepted: "mint",
  resource_shared: "lilac",
  resource_received: "mint",
  lost_found_possible_match: "butter",
  content_removed: "rose",
  chat_mentioned: "lilac",
  push_test: "sky",
};

/** The hue for a notification kind's icon tint. */
export function notificationHue(type: NotificationType): Hue {
  return NOTIFICATION_HUE[type];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "Asia/Dhaka",
});

/** "Just now", "5 min ago", "3 h ago", "2 d ago", then a day and month (Asia/Dhaka). */
export function timeAgo(at: number, now: number): string {
  const diff = Math.max(0, now - at);
  if (diff < MINUTE) return "Just now";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} h ago`;
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)} d ago`;
  return dateFormat.format(at);
}

const requestPayload = z.object({ requestId: z.number().int().positive() });
const sharePayload = z.object({ shareId: z.number().int().positive() });
const postIdPayload = z.object({ postId: z.number().int().positive() });
const decisionPayload = z.object({ targetId: z.number().int().positive() });

/** Where tapping a notification goes: a route and its params, ready for the router's `navigate`. */
export type NotificationTarget =
  | { to: "/resources"; search?: { tab: "help" | "shared" } }
  | { to: "/resources/$requestId"; params: { requestId: string } }
  | { to: "/resources/shares/$shareId"; params: { shareId: string } }
  | { to: "/lostfound/mine" }
  | { to: "/lostfound/$postId"; params: { postId: string } }
  | { to: "/chat" }
  | { to: "/chat/course/$code"; params: { code: string }; search: { message: number } };

const lostFoundPost = (postId: number): NotificationTarget => ({
  to: "/lostfound/$postId",
  params: { postId: String(postId) },
});

/**
 * Requests are on the default "mine" tab of Materials; links and files a student sent to a request
 * are on "help"; direct shares are on "shared".
 */
const resourcesFor = (kind: RemovedContentKind): NotificationTarget =>
  kind === "resource_submission"
    ? { to: "/resources", search: { tab: "help" } }
    : kind === "resource_share"
      ? { to: "/resources", search: { tab: "shared" } }
      : { to: "/resources" };

/**
 * The screen a notification opens, or null when it has none (it is only marked read). A request
 * that matches you opens its submit screen. A link sent to your request opens your requests, where
 * the link is. Removed content, and a decision on a held request or link, opens the Materials screen (the Help tab for a link). An accepted link has no screen: the request is closed to everyone but its owner by
 * then, so there is nothing left to open. Anything with a payload that does not parse goes nowhere
 * rather than to a broken page.
 */
export function notificationTarget(
  type: NotificationType,
  payload: Record<string, unknown> | undefined,
): NotificationTarget | null {
  if (type === "resource_submitted") return { to: "/resources" };
  // A mention or reply opens its room at that message. A room of a finished term, or one the person
  // left, shows its normal "not open to you" state there.
  if (type === "chat_mentioned") {
    const parsed = chatMentionPayload.safeParse(payload);
    const room = parsed.success ? parseRoomKey(parsed.data.roomKey) : null;
    if (parsed.success && room?.kind === "course") {
      return {
        to: "/chat/course/$code",
        params: { code: room.code },
        search: { message: parsed.data.messageId },
      };
    }
    return null;
  }
  // Removed content is gone for its author too, so this opens the Materials screen, not the item.
  if (type === "content_removed") {
    const kind = removedContentKind.safeParse(payload?.kind);
    // A removed chat message is gone; the room it was in is the screen that makes sense.
    if (kind.success && kind.data === "chat_message") return { to: "/chat" };
    // A removed post is gone, so the author's own list is the screen that makes sense.
    if (kind.success && kind.data === "lost_found") return { to: "/lostfound/mine" };
    if (kind.success) return resourcesFor(kind.data);
  }
  // A moderator's decision on a held post opens where that post lives. The id is never used as a
  // request id: a link's id is a submission id.
  if (type === "post_approved" || type === "post_rejected" || type === "post_hidden") {
    const kind = removedContentKind.safeParse(payload?.targetType);
    if (kind.success && kind.data === "chat_message") return { to: "/chat" };
    if (kind.success && kind.data === "lost_found") {
      // The author can open their own post whatever its status, so the decision opens the post itself.
      const post = decisionPayload.safeParse(payload);
      return post.success ? lostFoundPost(post.data.targetId) : { to: "/lostfound/mine" };
    }
    if (kind.success) return resourcesFor(kind.data);
  }
  // A found post that may match yours: opens that post. The payload names the post, never its author.
  if (type === "lost_found_possible_match") {
    const parsed = postIdPayload.safeParse(payload);
    if (parsed.success) return lostFoundPost(parsed.data.postId);
  }
  if (type === "resource_requested") {
    const parsed = requestPayload.safeParse(payload);
    if (parsed.success) {
      return { to: "/resources/$requestId", params: { requestId: String(parsed.data.requestId) } };
    }
  }
  // A direct share opens its own screen, which checks the reader is a recipient (or says it is gone).
  if (type === "resource_shared" || type === "resource_received") {
    const parsed = sharePayload.safeParse(payload);
    if (parsed.success) {
      return { to: "/resources/shares/$shareId", params: { shareId: String(parsed.data.shareId) } };
    }
  }
  // Files a helper sent were received: their sent items are on the Help tab.
  if (type === "resource_received" && requestPayload.safeParse(payload).success) {
    return { to: "/resources", search: { tab: "help" } };
  }
  return null;
}
