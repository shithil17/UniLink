import { describe, expect, it } from "vite-plus/test";
import type { ChatMessage } from "../../shared/schemas/chat";
import {
  buildRows,
  CHAT_GROUP_WINDOW_MS,
  dayLabel,
  insertMention,
  mentionQuery,
  mentionsUser,
  muteEndText,
  suggestMentions,
  tokenizeBody,
} from "./chatView";

const kinds = (body: string, me: string | null = "bob") =>
  tokenizeBody(body, me).map((s) => (s.kind === "text" ? s.text : `${s.kind}:${s.text}`));

describe("tokenizeBody", () => {
  it("finds mentions and marks the one that is me, in any letter case", () => {
    const segs = tokenizeBody("hi @Bob and @ann_1!", "BOB");
    expect(segs.filter((s) => s.kind === "mention")).toEqual([
      { kind: "mention", text: "@Bob", username: "bob", isMe: true },
      { kind: "mention", text: "@ann_1", username: "ann_1", isMe: false },
    ]);
  });

  it("does not treat email-like text as a mention", () => {
    expect(kinds("write to a@bcd.com or x_1@mail.org")).toEqual([
      "write to a@bcd.com or x_1@mail.org",
    ]);
  });

  it("makes https, www. and bare addresses into links, text as typed, trailing punctuation outside", () => {
    expect(
      kinds("see https://www.northsouth.edu/x.pdf, ok? (www.nsu.edu). drive.google.com/a!"),
    ).toEqual([
      "see ",
      "link:https://www.northsouth.edu/x.pdf",
      ", ok? (",
      "link:www.nsu.edu",
      "). ",
      "link:drive.google.com/a",
      "!",
    ]);
    const link = tokenizeBody("www.nsu.edu", null)[0];
    expect(link).toEqual({ kind: "link", text: "www.nsu.edu", href: "https://www.nsu.edu/" });
  });

  it("keeps balanced brackets in a link and leaves the outer bracket out", () => {
    expect(kinds("(https://example.com/a_(b)). https://en.wikipedia.org/wiki/Foo_(bar)")).toEqual([
      "(",
      "link:https://example.com/a_(b)",
      "). ",
      "link:https://en.wikipedia.org/wiki/Foo_(bar)",
    ]);
  });

  it("leaves http links, shorteners, refused hosts, files and emails as text", () => {
    for (const text of [
      "http://example.com",
      "https://bit.ly/abc",
      "main.py",
      "javascript:alert(1)",
      "https://127.0.0.1/x",
      "someone@www.nsu.edu",
      "a@nsu.edu",
      "me.co@x.com",
    ]) {
      expect(tokenizeBody(text, null).every((s) => s.kind === "text")).toBe(true);
    }
  });

  it("does not read a mention inside a link", () => {
    const segs = tokenizeBody("https://example.com/@ann_1/profile", "ann_1");
    expect(segs).toHaveLength(1);
    expect(segs[0].kind).toBe("link");
  });

  it("detects whether a body mentions someone", () => {
    expect(mentionsUser("hey @Bob", "bob")).toBe(true);
    expect(mentionsUser("hey @bobby", "bob")).toBe(false);
  });
});

describe("mention suggestions", () => {
  it("finds the half-typed mention at the caret", () => {
    expect(mentionQuery("hi @an", 6)).toEqual({ start: 3, query: "an" });
    expect(mentionQuery("hi @", 4)).toEqual({ start: 3, query: "" });
    expect(mentionQuery("mail a@b", 8)).toBeNull();
    expect(mentionQuery("hi @an there", 12)).toBeNull();
  });

  it("suggests loaded authors, newest first, never me, prefix matches first", () => {
    const messages = ["zed", "ann", "bob", "joann", "ann"].map((username) => ({ username }));
    expect(suggestMentions(messages, "bob", "")).toEqual(["ann", "joann", "zed"]);
    expect(suggestMentions(messages, "bob", "an")).toEqual(["ann", "joann"]);
    expect(suggestMentions(messages, "bob", "zz")).toEqual([]);
  });

  it("puts the chosen name in place of the typed part", () => {
    expect(insertMention("hi @an there", { start: 3 }, 6, "ann")).toEqual({
      text: "hi @ann  there",
      caret: 8,
    });
  });
});

const NOW = Date.UTC(2026, 9, 21, 12, 0); // 21 Oct 2026, 18:00 in Dhaka
const m = (id: number, username: string, createdAt: number): ChatMessage => ({
  id,
  clientId: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
  username,
  body: "x",
  createdAt,
  expiresAt: createdAt + 1,
  replyTo: null,
  reactions: [],
  myReaction: null,
  attachments: [],
});

describe("buildRows", () => {
  it("groups the same author within the window and breaks on another author or a long gap", () => {
    const rows = buildRows(
      [
        m(1, "ann", NOW - 60_000),
        m(2, "Ann", NOW - 30_000),
        m(3, "bob", NOW - 20_000),
        m(4, "ann", NOW - 10_000),
      ],
      [],
      "bob",
      NOW,
    );
    const flags = rows.filter((r) => r.kind === "message").map((r) => r.continues);
    expect(flags).toEqual([false, true, false, false]);
    expect(rows.find((r) => r.kind === "message" && r.message.id === 3)).toMatchObject({
      mine: true,
    });
    expect(
      buildRows([m(1, "ann", NOW - CHAT_GROUP_WINDOW_MS - 1), m(2, "ann", NOW)], [], null, NOW)
        .filter((r) => r.kind === "message")
        .map((r) => r.continues),
    ).toEqual([false, false]);
  });

  it("adds Today and Yesterday dividers by Asia/Dhaka day, not UTC", () => {
    // 21:00 UTC on the 19th is already 03:00 on the 20th in Dhaka.
    const rows = buildRows(
      [m(1, "ann", Date.UTC(2026, 9, 19, 21, 0)), m(2, "ann", NOW - 1000)],
      [],
      null,
      NOW,
    );
    expect(rows.filter((r) => r.kind === "day").map((r) => r.label)).toEqual([
      "Yesterday",
      "Today",
    ]);
  });

  it("writes older days as day, month, year", () => {
    expect(dayLabel(Date.UTC(2026, 9, 5, 6, 0), NOW)).toBe("5 Oct 2026");
  });

  it("puts unsent messages last and counts them as mine", () => {
    const rows = buildRows(
      [m(1, "bob", NOW - 1000)],
      [
        {
          clientId: "00000000-0000-4000-8000-0000000000aa",
          body: "x",
          replyToId: null,
          replyTo: null,
          attachments: [],
          createdAt: NOW,
          status: "sending",
        },
      ],
      "bob",
      NOW,
    );
    expect(rows.at(-1)).toMatchObject({ kind: "pending", mine: true, continues: true });
  });
});

describe("muteEndText", () => {
  it("says when the mute ends, or that it has no end", () => {
    expect(muteEndText(Date.UTC(2026, 9, 21, 12, 7))).toBe("until 21 Oct 2026, 6:07 pm");
    expect(muteEndText(null)).toBe("until a moderator lifts it");
  });
});
