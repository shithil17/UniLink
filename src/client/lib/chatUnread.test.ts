// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  hasAnyUnreadChat,
  hasUnreadChat,
  latestIdOf,
  markChatRead,
  ownRoomOnScreen,
  readLastRead,
  readsOwnRoom,
  roomToRead,
} from "./chatUnread";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("chat unread", () => {
  it("shows the dot only when the newest message from someone else is past the last one seen", () => {
    expect(hasUnreadChat(null, 0)).toBe(false);
    expect(hasUnreadChat(5, 5)).toBe(false);
    expect(hasUnreadChat(6, 5)).toBe(true);
    expect(hasUnreadChat(1, 0)).toBe(true);
  });

  it("keeps the last-read id per username, case-insensitive, and only moves it forward", () => {
    markChatRead("Ann", 10);
    markChatRead("ann", 4);
    expect(readLastRead("ANN")).toBe(10);
    expect(readLastRead("bob")).toBe(0);
  });

  it("still works for the session when storage cannot be read or written", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    markChatRead("carol", 7);
    expect(readLastRead("carol")).toBe(7);
  });
});

describe("readsOwnRoom", () => {
  const student = { role: "student", programCode: "42" };
  const mod = { role: "mod", programCode: "42" };

  it("counts no program, and a student whatever the URL says, as their own room", () => {
    expect(readsOwnRoom(mod, undefined)).toBe(true);
    expect(readsOwnRoom(student, "50")).toBe(true);
  });

  it("counts a mod's or admin's other program as another room, and their own program as theirs", () => {
    expect(readsOwnRoom(mod, "50")).toBe(false);
    expect(readsOwnRoom(mod, "42")).toBe(true);
    expect(readsOwnRoom({ role: "admin", programCode: null }, "42")).toBe(false);
  });
});

describe("per-room last read", () => {
  it("keeps the program room under its original key and each course room apart", () => {
    markChatRead("dana", 10);
    markChatRead("dana", 30, { kind: "course", code: "CSE225" });
    markChatRead("dana", 20, { kind: "course", code: "mat120" });
    expect(localStorage.getItem("unilink-chat-read:dana")).toBe("10");
    expect(readLastRead("dana")).toBe(10);
    expect(readLastRead("dana", { kind: "course", code: "CSE225" })).toBe(30);
    expect(readLastRead("DANA", { kind: "course", code: "MAT120" })).toBe(20);
    expect(readLastRead("dana", { kind: "course", code: "EEE141" })).toBe(0);
  });

  it("only moves a room's mark forward", () => {
    markChatRead("erin", 9, { kind: "course", code: "CSE115" });
    markChatRead("erin", 3, { kind: "course", code: "CSE115" });
    expect(readLastRead("erin", { kind: "course", code: "CSE115" })).toBe(9);
  });
});

describe("hasAnyUnreadChat", () => {
  const data = {
    chatLatestId: 10,
    courseChats: [
      { code: "CSE225", latestId: 40 },
      { code: "MAT120", latestId: 25 },
    ],
  };
  const reads = (map: Record<string, number>) => (room: { kind: string; code?: string }) =>
    map[room.kind === "program" ? "program" : (room.code as string)] ?? 0;

  it("lights when any room is past its last read", () => {
    expect(hasAnyUnreadChat(data, reads({ program: 10, CSE225: 40, MAT120: 20 }), null)).toBe(true);
    expect(hasAnyUnreadChat(data, reads({ program: 10, CSE225: 40, MAT120: 25 }), null)).toBe(
      false,
    );
  });

  it("lights for a course room alone, or the program room alone", () => {
    expect(hasAnyUnreadChat(data, reads({ program: 10, CSE225: 1, MAT120: 25 }), null)).toBe(true);
    expect(hasAnyUnreadChat(data, reads({ program: 9, CSE225: 40, MAT120: 25 }), null)).toBe(true);
  });

  it("leaves out the room on screen, and only that one", () => {
    const lastRead = reads({ program: 10, CSE225: 1, MAT120: 25 });
    expect(hasAnyUnreadChat(data, lastRead, { kind: "course", code: "CSE225" })).toBe(false);
    expect(hasAnyUnreadChat(data, lastRead, { kind: "program" })).toBe(true);
    expect(hasAnyUnreadChat(data, lastRead, { kind: "course", code: "MAT120" })).toBe(true);
  });

  it("is dark with no data", () => {
    expect(hasAnyUnreadChat(undefined, () => 0, null)).toBe(false);
    expect(hasAnyUnreadChat({ chatLatestId: null, courseChats: [] }, () => 0, null)).toBe(false);
  });
});

describe("the room on screen", () => {
  const mod = { role: "mod", programCode: "42" };
  const student = { role: "student", programCode: "42" };

  it("is the person's own program room, or their course room by code", () => {
    expect(roomToRead(student, { kind: "program" })).toEqual({ kind: "program" });
    expect(roomToRead(student, { kind: "course", code: "cse225" })).toEqual({
      kind: "course",
      code: "CSE225",
    });
  });

  it("is nothing for a program a mod opened from the picker, so their own room's dot stays", () => {
    expect(roomToRead(mod, { kind: "program", program: "50" })).toBeNull();
    expect(roomToRead(mod, { kind: "program", program: "42" })).toEqual({ kind: "program" });
    expect(
      ownRoomOnScreen(mod, { kind: "room", room: { kind: "program", program: "50" } }),
    ).toBeNull();
  });

  it("is nothing on the list or outside chat", () => {
    expect(ownRoomOnScreen(student, { kind: "list" })).toBeNull();
    expect(ownRoomOnScreen(student, null)).toBeNull();
  });

  it("finds a room's newest id in the poll", () => {
    const data = { chatLatestId: 7, courseChats: [{ code: "CSE225", latestId: 9 }] };
    expect(latestIdOf(data, { kind: "program" })).toBe(7);
    expect(latestIdOf(data, { kind: "course", code: "cse225" })).toBe(9);
    expect(latestIdOf(data, { kind: "course", code: "MAT120" })).toBeNull();
  });
});
