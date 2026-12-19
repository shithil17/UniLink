import { describe, expect, it } from "vite-plus/test";
import { notificationType } from "../../shared/schemas/inbox";
import {
  badgeLabel,
  CATEGORY_LABEL,
  INBOX_BADGE_MAX,
  NOTIFICATION_HUE,
  notificationCategory,
  notificationCopy,
  notificationHue,
  notificationTarget,
  timeAgo,
} from "./inbox";

// Shared inbox tests ensure each resource event has copy, a category, visual treatment, and a safe
// destination. This lets request and direct-share notifications coexist with future message events.
describe("badgeLabel", () => {
  it("is empty at zero, the count up to the cap, then capped", () => {
    expect(badgeLabel(0)).toBe("");
    expect(badgeLabel(1)).toBe("1");
    expect(badgeLabel(INBOX_BADGE_MAX)).toBe(String(INBOX_BADGE_MAX));
    expect(badgeLabel(INBOX_BADGE_MAX + 1)).toBe(`${INBOX_BADGE_MAX}+`);
  });
});

describe("notificationCopy", () => {
  it("has words for every notification type", () => {
    for (const type of notificationType.options) {
      const copy = notificationCopy(type);
      expect(copy.title.length).toBeGreaterThan(0);
      expect(copy.detail.length).toBeGreaterThan(0);
    }
  });
});

describe("notificationCopy for a removal", () => {
  it("names the kind and shows the moderator's reason", () => {
    const link = notificationCopy("content_removed", {
      kind: "resource_submission",
      reason: "Not course material",
    });
    expect(link.title).toBe("A moderator removed a link you sent to a request");
    expect(link.detail).toBe("Reason: Not course material");
    expect(
      notificationCopy("content_removed", { kind: "resource_request", reason: "Spam request" })
        .title,
    ).toBe("A moderator removed your request for materials");
  });

  it("falls back to fixed words for a payload that does not parse", () => {
    const copy = notificationCopy("content_removed", { kind: "nope", reason: "x" });
    expect(copy.title).toBe("A moderator removed something you posted");
    expect(copy.detail).toBe("It was taken down by a moderator.");
  });
});

describe("notificationCopy for a moderator's decision", () => {
  it("does not promise a chat message is visible: it may have expired", () => {
    const copy = notificationCopy("post_approved", { targetType: "chat_message" });
    expect(copy.title).toBe("A moderator approved your chat message");
    expect(copy.title).not.toMatch(/live/);
    expect(copy.detail).toBe("A moderator approved it. It shows in the room until it expires.");
  });

  it("tells the author of a link only the requester can see it, a request that others can", () => {
    const link = notificationCopy("post_approved", { targetType: "resource_submission" });
    expect(link.detail).toMatch(/student who asked can see/);
    expect(link.title).toBe("Your link was approved");
    expect(link.title).not.toMatch(/live/);
    expect(notificationCopy("post_approved", { targetType: "resource_request" }).title).toBe(
      "Your post is live",
    );
    expect(notificationCopy("post_approved", { targetType: "resource_request" }).detail).toMatch(
      /other students can see/,
    );
  });

  it("does not promise an edit-and-resend flow", () => {
    expect(notificationCopy("post_rejected").detail).not.toMatch(/edit|send it again/i);
  });
});

describe("notificationHue", () => {
  it("has no entry for a kind that does not exist", () => {
    expect(Object.keys(NOTIFICATION_HUE).sort()).toEqual([...notificationType.options].sort());
  });

  it("tints good news mint, bad news rose, a request sky, a link lilac, a match butter", () => {
    expect(notificationHue("post_approved")).toBe("mint");
    expect(notificationHue("resource_accepted")).toBe("mint");
    expect(notificationHue("post_rejected")).toBe("rose");
    expect(notificationHue("resource_requested")).toBe("sky");
    expect(notificationHue("resource_submitted")).toBe("lilac");
    expect(notificationHue("lost_found_possible_match")).toBe("butter");
    expect(notificationHue("push_test")).toBe("sky");
  });
});

describe("timeAgo", () => {
  const now = Date.UTC(2026, 9, 20, 12);
  it("steps through minutes, hours and days", () => {
    expect(timeAgo(now - 5_000, now)).toBe("Just now");
    expect(timeAgo(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe("3 h ago");
    expect(timeAgo(now - 2 * 86_400_000, now)).toBe("2 d ago");
  });
  it("falls back to a date after a week", () => {
    expect(timeAgo(Date.UTC(2026, 9, 1, 12), now)).toBe("1 Oct");
  });
});

describe("notificationTarget", () => {
  it("opens the submit screen for a request that matches you", () => {
    expect(notificationTarget("resource_requested", { requestId: 7 })).toEqual({
      to: "/resources/$requestId",
      params: { requestId: "7" },
    });
  });

  it("opens my requests for a link sent to my request", () => {
    expect(notificationTarget("resource_submitted", { requestId: 7 })).toEqual({
      to: "/resources",
    });
  });

  it("opens the Materials screen for removed content, and nowhere for an unknown kind", () => {
    expect(notificationTarget("content_removed", { kind: "resource_submission" })).toEqual({
      to: "/resources",
      search: { tab: "help" },
    });
    expect(notificationTarget("content_removed", { kind: "resource_request" })).toEqual({
      to: "/resources",
    });
    expect(notificationTarget("content_removed", { kind: "nope" })).toBeNull();
    expect(notificationTarget("content_removed", undefined)).toBeNull();
  });

  it("opens Materials for a moderator's decision, the Help tab for a link and never a request page", () => {
    for (const type of ["post_approved", "post_rejected"] as const) {
      expect(notificationTarget(type, { targetType: "resource_request", targetId: 9 })).toEqual({
        to: "/resources",
      });
      expect(notificationTarget(type, { targetType: "resource_submission", targetId: 9 })).toEqual({
        to: "/resources",
        search: { tab: "help" },
      });
      expect(notificationTarget(type, { targetType: "nope", targetId: 9 })).toBeNull();
      expect(notificationTarget(type, {})).toBeNull();
    }
  });

  it("opens the chat for a removed or decided chat message", () => {
    expect(notificationTarget("content_removed", { kind: "chat_message" })).toEqual({
      to: "/chat",
    });
    for (const type of ["post_approved", "post_rejected", "post_hidden"] as const) {
      expect(notificationTarget(type, { targetType: "chat_message", targetId: 9 })).toEqual({
        to: "/chat",
      });
    }
  });

  it("opens lost and found for its removals, decisions and possible matches", () => {
    expect(notificationTarget("content_removed", { kind: "lost_found" })).toEqual({
      to: "/lostfound/mine",
    });
    for (const type of ["post_approved", "post_rejected"] as const) {
      expect(notificationTarget(type, { targetType: "lost_found", targetId: 9 })).toEqual({
        to: "/lostfound/$postId",
        params: { postId: "9" },
      });
      expect(notificationTarget(type, { targetType: "lost_found" })).toEqual({
        to: "/lostfound/mine",
      });
    }
    expect(notificationTarget("lost_found_possible_match", { postId: 4 })).toEqual({
      to: "/lostfound/$postId",
      params: { postId: "4" },
    });
    expect(notificationTarget("lost_found_possible_match", {})).toBeNull();
    expect(notificationTarget("lost_found_possible_match", { postId: "4" })).toBeNull();
  });

  it("goes nowhere for an accepted link, where the request is closed to everyone else", () => {
    expect(notificationTarget("resource_accepted", { requestId: 7 })).toBeNull();
  });

  it("goes nowhere when the request id is missing or not a positive whole number", () => {
    expect(notificationTarget("resource_requested", {})).toBeNull();
    expect(notificationTarget("resource_requested", { requestId: "7" })).toBeNull();
    expect(notificationTarget("resource_requested", { requestId: -1 })).toBeNull();
    expect(notificationTarget("resource_requested", undefined)).toBeNull();
  });

  it("has no screen for the kinds that are only read", () => {
    expect(notificationTarget("push_test", {})).toBeNull();
  });
});

describe("resource sharing in the inbox", () => {
  it("labels requests, responses, shares, receipts and their moderation as Resource sharing", () => {
    for (const type of [
      "resource_requested",
      "resource_submitted",
      "resource_accepted",
      "resource_shared",
      "resource_received",
    ] as const) {
      expect(notificationCategory(type, {})).toBe("resource_sharing");
    }
    expect(notificationCategory("content_removed", { kind: "resource_share" })).toBe(
      "resource_sharing",
    );
    expect(notificationCategory("post_approved", { targetType: "resource_share" })).toBe(
      "resource_sharing",
    );
    expect(notificationCategory("push_test", {})).toBeNull();
    expect(notificationCategory("post_approved", { targetType: "something_else" })).toBeNull();
    expect(CATEGORY_LABEL.resource_sharing).toBe("Resource sharing");
  });

  it("opens a share from its notification, and falls back safely on a bad payload", () => {
    expect(notificationTarget("resource_shared", { shareId: 7 })).toEqual({
      to: "/resources/shares/$shareId",
      params: { shareId: "7" },
    });
    expect(notificationTarget("resource_received", { shareId: 7 })).toEqual({
      to: "/resources/shares/$shareId",
      params: { shareId: "7" },
    });
    expect(notificationTarget("resource_received", { requestId: 3 })).toEqual({
      to: "/resources",
      search: { tab: "help" },
    });
    expect(notificationTarget("content_removed", { kind: "resource_share" })).toEqual({
      to: "/resources",
      search: { tab: "shared" },
    });
    for (const bad of [{}, { shareId: "7" }, { shareId: -1 }, { shareId: 1.5 }]) {
      expect(notificationTarget("resource_shared", bad)).toBeNull();
    }
  });
});

describe("course chat mentions in the inbox", () => {
  const ROOM = "course:2026-fall:CSE327";
  const payload = (reason: string) => ({ roomKey: ROOM, messageId: 12, reason });

  it("says who and where without a name, from the room's code", () => {
    expect(notificationCopy("chat_mentioned", payload("mention")).title).toBe(
      "Someone mentioned you in CSE327",
    );
    expect(notificationCopy("chat_mentioned", payload("reply")).title).toBe(
      "Someone replied to you in CSE327",
    );
  });

  it("falls back to generic words for a payload it cannot read", () => {
    for (const bad of [undefined, {}, { roomKey: "x", messageId: 1, reason: "mention" }]) {
      const copy = notificationCopy("chat_mentioned", bad);
      expect(copy.title).not.toMatch(/CSE|course:/);
      expect(notificationTarget("chat_mentioned", bad)).toBeNull();
    }
    expect(
      notificationTarget("chat_mentioned", { ...payload("mention"), roomKey: "program:42" }),
    ).toBeNull();
  });

  it("opens the room at the message, and is a Course chat row", () => {
    expect(notificationTarget("chat_mentioned", payload("mention"))).toEqual({
      to: "/chat/course/$code",
      params: { code: "CSE327" },
      search: { message: 12 },
    });
    expect(notificationCategory("chat_mentioned", payload("reply"))).toBe("course_chat");
    expect(CATEGORY_LABEL.course_chat).toBe("Course chat");
  });

  it("keeps the push words free of the course and the reason", () => {
    const base = JSON.stringify(notificationCopy("chat_mentioned"));
    expect(base).not.toMatch(/CSE|mention|repl/i);
  });
});
