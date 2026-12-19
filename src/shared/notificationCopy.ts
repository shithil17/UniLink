import { parseRoomKey } from "./chatRooms";
import { rejectReasonMessage } from "./rejectReasons";
import { reasonCategory } from "./schemas/common";
import { reasonText } from "./schemas/moderation";
import {
  chatMentionPayload,
  removedContentKind,
  type NotificationType,
  type RemovedContentKind,
} from "./schemas/inbox";

// Shared by the inbox screen and web push, so a notification reads the same everywhere.
// The category helper is presentation metadata for the Inbox: resource request/share activity is
// labeled as one product area, while future personal chat messages can receive their own category.

export type NotificationCopy = { title: string; detail: string };

const COPY: Record<NotificationType, NotificationCopy> = {
  post_approved: {
    title: "Your post is live",
    detail: "A moderator approved it, so other students can see it now.",
  },
  post_rejected: {
    title: "Your post wasn't approved",
    detail: "A moderator reviewed it and decided it can't go up.",
  },
  post_hidden: {
    title: "Your post is hidden for now",
    detail:
      "Other students reported it. A moderator will look at it and tell you what they decide.",
  },
  resource_requested: {
    title: "A student is looking for a resource",
    detail: "It matches a course you have taken. Have a look and share a link if you can help.",
  },
  resource_submitted: {
    title: "Someone answered your request",
    detail: "Open your request to see the link or files, then accept or turn it down.",
  },
  resource_accepted: {
    // This event is also used when the requester accepts a file response; the title still says
    // "link", so update the wording if file submissions can be accepted through this action.
    title: "Your link was accepted",
    detail: "The student who asked found it useful.",
  },
  resource_shared: {
    title: "A student shared material with you",
    detail: "Open it to get the link or download the files before they expire.",
  },
  resource_received: {
    title: "What you sent was received",
    detail: "The files were marked received, so they will be deleted soon. Thanks for sharing.",
  },
  lost_found_possible_match: {
    title: "A found post may match your lost item",
    detail: "Someone posted something similar. Check whether it's yours.",
  },
  // The base words are what a push shows on a lock screen: no kind, no reason.
  content_removed: {
    title: "A moderator removed something you posted",
    detail: "Open your inbox to see what and why.",
  },
  // The base words are what a push shows on a lock screen: no course, no reason, no name.
  chat_mentioned: {
    title: "Someone wrote to you in a course chat",
    detail: "Open your inbox to see where.",
  },
  push_test: {
    title: "Test notification",
    detail: "Notifications reach this device. Nothing else to do.",
  },
};

// An approved request is public; an approved link is only ever visible to the student who asked.
const APPROVED: Record<RemovedContentKind, NotificationCopy> = {
  resource_request: COPY.post_approved,
  resource_submission: {
    title: "Your link was approved",
    detail: "A moderator approved it, so the student who asked can see it now.",
  },
  resource_share: {
    title: "Your share was approved",
    detail: "A moderator approved it, so the students you picked can open it now.",
  },
  lost_found: {
    title: "Your lost or found post is live",
    detail: "A moderator approved it, so other students can see it now.",
  },
  chat_message: {
    title: "A moderator approved your chat message",
    detail: "A moderator approved it. It shows in the room until it expires.",
  },
};

const REMOVED_TITLE: Record<RemovedContentKind, string> = {
  resource_request: "A moderator removed your request for materials",
  resource_submission: "A moderator removed a link you sent to a request",
  resource_share: "A moderator removed something you shared",
  lost_found: "A moderator removed your lost or found post",
  chat_message: "A moderator removed your chat message",
};

/**
 * Words for a notification, built here from its type. Free text from a payload is never shown, with
 * one exception: a removal's `reason`, which a moderator wrote and which must parse as a valid mod
 * reason. Otherwise a payload value only picks among fixed words: a rejection's `category` (after it
 * parses as a known category; the sentence comes from `rejectReasonMessage`) and a removal's `kind`.
 */
export function notificationCopy(
  type: NotificationType,
  payload?: Record<string, unknown>,
): NotificationCopy {
  if (type === "post_approved") {
    const kind = removedContentKind.safeParse(payload?.targetType);
    if (kind.success) {
      return APPROVED[kind.data];
    }
  }
  if (type === "post_rejected") {
    const category = reasonCategory.safeParse(payload?.category);
    if (category.success) {
      return { title: COPY[type].title, detail: rejectReasonMessage(category.data) };
    }
  }
  if (type === "content_removed") {
    const kind = removedContentKind.safeParse(payload?.kind);
    const reason = reasonText.safeParse(payload?.reason);
    return {
      title: kind.success ? REMOVED_TITLE[kind.data] : COPY[type].title,
      detail: reason.success ? `Reason: ${reason.data}` : "It was taken down by a moderator.",
    };
  }
  if (type === "chat_mentioned") {
    const parsed = chatMentionPayload.safeParse(payload);
    const room = parsed.success ? parseRoomKey(parsed.data.roomKey) : null;
    if (parsed.success && room?.kind === "course") {
      return {
        title: `Someone ${parsed.data.reason === "reply" ? "replied to" : "mentioned"} you in ${room.code}`,
        detail: "Open the room to read it. Messages there disappear after 7 days.",
      };
    }
  }
  return COPY[type];
}

/** The inbox category a notification belongs to. Personal messages will be their own category later. */
export type NotificationCategory = "resource_sharing" | "account" | "course_chat";

const RESOURCE_TYPES: readonly NotificationType[] = [
  "resource_requested",
  "resource_submitted",
  "resource_accepted",
  "resource_shared",
  "resource_received",
];

/**
 * Resource requests, responses, direct shares, receipts, and moderator decisions on any of them are
 * "Resource sharing". Everything else (a test push, a lost-and-found match) is not labelled.
 */
export function notificationCategory(
  type: NotificationType,
  payload?: Record<string, unknown>,
): NotificationCategory | null {
  if (RESOURCE_TYPES.includes(type)) return "resource_sharing";
  if (type === "chat_mentioned") return "course_chat";
  if (type === "content_removed" && removedContentKind.safeParse(payload?.kind).success) {
    return "resource_sharing";
  }
  if (
    (type === "post_approved" || type === "post_rejected") &&
    removedContentKind.safeParse(payload?.targetType).success
  ) {
    return "resource_sharing";
  }
  return null;
}

/** The label the inbox shows for a category. */
export const CATEGORY_LABEL: Record<NotificationCategory, string> = {
  resource_sharing: "Resource sharing",
  account: "Account",
  course_chat: "Course chat",
};
