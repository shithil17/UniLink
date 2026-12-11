import { describe, expect, it, vi } from "vite-plus/test";
import type { Role } from "../../shared/modPolicy";
import type { ChatMessage } from "../../shared/schemas/chat";
import { buildMessageActions } from "./chatActions";

const message: ChatMessage = {
  id: 1,
  clientId: "00000000-0000-4000-8000-000000000001",
  username: "ann",
  body: "hi",
  createdAt: 1,
  replyTo: null,
  reactions: [],
  myReaction: null,
};

const ids = (
  viewerRole: Role,
  over: Partial<Parameters<typeof buildMessageActions>[1]> = {},
): string[] =>
  buildMessageActions(message, {
    mine: false,
    viewerRole,
    onReply: vi.fn(),
    onCopy: vi.fn(),
    onDelete: vi.fn(),
    onReport: vi.fn(),
    onRemove: vi.fn(),
    onMute: vi.fn(),
    onUnmute: vi.fn(),
    ...over,
  }).map((a) => a.id);

describe("message actions by role", () => {
  it("gives a student Report on someone else's message and nothing from moderation", () => {
    expect(ids("student")).toEqual(["reply", "copy", "report"]);
  });

  it("gives the author Delete and no Report, whatever their role", () => {
    expect(ids("student", { mine: true })).toEqual(["reply", "copy", "delete"]);
    expect(ids("mod", { mine: true, author: { role: "mod", mute: null } })).toEqual([
      "reply",
      "copy",
      "delete",
    ]);
  });

  it("gives a mod Remove at once, and Mute only once the author is known and a student", () => {
    expect(ids("mod")).toEqual(["reply", "copy", "report", "remove"]);
    expect(ids("mod", { author: { role: "student", mute: null } })).toEqual([
      "reply",
      "copy",
      "report",
      "remove",
      "mute",
    ]);
  });

  it("offers Unmute instead of Mute for a muted author", () => {
    const muted = { role: "student", mute: { until: null, reason: "spam" } } as const;
    expect(ids("mod", { author: muted })).toContain("unmute");
    expect(ids("mod", { author: muted })).not.toContain("mute");
  });

  it("follows who-can-act-on-whom: a mod cannot mute a mod or an admin, an admin can mute a mod", () => {
    expect(ids("mod", { author: { role: "mod", mute: null } })).not.toContain("mute");
    expect(ids("mod", { author: { role: "admin", mute: null } })).not.toContain("mute");
    expect(ids("admin", { author: { role: "mod", mute: null } })).toContain("mute");
    expect(ids("admin", { author: { role: "admin", mute: null } })).not.toContain("mute");
  });
});
