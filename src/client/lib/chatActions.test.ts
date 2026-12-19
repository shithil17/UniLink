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
  expiresAt: 2,
  replyTo: null,
  reactions: [],
  myReaction: null,
  attachments: [],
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

  it("always draws a Mute row for a mod, disabled until the author is known", () => {
    const rows = (over = {}) =>
      buildMessageActions(message, {
        mine: false,
        viewerRole: "mod",
        onReply: vi.fn(),
        onCopy: vi.fn(),
        onDelete: vi.fn(),
        onReport: vi.fn(),
        onRemove: vi.fn(),
        onMute: vi.fn(),
        onUnmute: vi.fn(),
        ...over,
      });
    const pending = rows();
    expect(pending.map((a) => a.id)).toEqual(["reply", "copy", "report", "remove", "mute"]);
    expect(pending.at(-1)?.disabled).toBe(true);
    expect(rows({ author: null }).at(-1)?.disabled).toBe(true);
    const known = rows({ author: { role: "student", mute: null } });
    expect(known.map((a) => a.id)).toEqual(["reply", "copy", "report", "remove", "mute"]);
    expect(known.at(-1)?.disabled).toBeFalsy();
  });

  it("offers Unmute instead of Mute for a muted author", () => {
    const muted = { role: "student", mute: { until: null, reason: "spam" } } as const;
    expect(ids("mod", { author: muted })).toContain("unmute");
    expect(ids("mod", { author: muted })).not.toContain("mute");
  });

  it("follows who-can-act-on-whom: a mod cannot mute a mod or an admin, an admin can mute a mod", () => {
    const muteRow = (viewer: Role, role: Role) =>
      buildMessageActions(message, {
        mine: false,
        viewerRole: viewer,
        author: { role, mute: null },
        onReply: vi.fn(),
        onCopy: vi.fn(),
        onDelete: vi.fn(),
        onReport: vi.fn(),
        onRemove: vi.fn(),
        onMute: vi.fn(),
        onUnmute: vi.fn(),
      }).find((a) => a.id === "mute");
    expect(muteRow("mod", "mod")?.disabled).toBe(true);
    expect(muteRow("mod", "admin")?.disabled).toBe(true);
    expect(muteRow("admin", "mod")?.disabled).toBeFalsy();
    expect(muteRow("admin", "admin")?.disabled).toBe(true);
  });
});

describe("a message with no text", () => {
  it("has no Copy action, and keeps the rest", () => {
    const actions = buildMessageActions(
      { ...message, body: "" },
      {
        mine: true,
        viewerRole: "student",
        onReply: vi.fn(),
        onCopy: vi.fn(),
        onDelete: vi.fn(),
        onReport: vi.fn(),
        onRemove: vi.fn(),
        onMute: vi.fn(),
        onUnmute: vi.fn(),
      },
    );
    expect(actions.map((a) => a.id)).toEqual(["reply", "delete"]);
  });
});
