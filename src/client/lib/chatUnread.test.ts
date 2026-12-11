// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { hasUnreadChat, markChatRead, readLastRead } from "./chatUnread";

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
