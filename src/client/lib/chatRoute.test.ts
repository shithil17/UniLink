import { describe, expect, it } from "vite-plus/test";
import {
  canonicalCourseCode,
  clearOpenedFromList,
  markOpenedFromList,
  openedFromList,
  parseChatLocation,
  roomId,
  roomTarget,
  takeLastRoom,
} from "./chatRoute";

describe("parseChatLocation", () => {
  it("reads the list, the program room and a course room", () => {
    expect(parseChatLocation("/chat", undefined)).toEqual({ kind: "list" });
    expect(parseChatLocation("/chat/", undefined)).toEqual({ kind: "list" });
    expect(parseChatLocation("/chat/program", undefined)).toEqual({
      kind: "room",
      room: { kind: "program", program: undefined },
    });
    expect(parseChatLocation("/chat/course/CSE225", undefined)).toEqual({
      kind: "room",
      room: { kind: "course", code: "CSE225" },
    });
  });

  it("keeps a staff member's ?program, as the router's number or string", () => {
    expect(parseChatLocation("/chat/program", { program: 54 })).toEqual({
      kind: "room",
      room: { kind: "program", program: "54" },
    });
    expect(parseChatLocation("/chat/program", { program: "54" })).toMatchObject({
      room: { program: "54" },
    });
  });

  it("is not chat for any other address", () => {
    expect(parseChatLocation("/", undefined)).toBeNull();
    expect(parseChatLocation("/chatter", undefined)).toBeNull();
    expect(parseChatLocation("/chat/other", undefined)).toBeNull();
    expect(parseChatLocation("/chat/course", undefined)).toBeNull();
  });
});

describe("room addresses", () => {
  it("names each room once and builds its address", () => {
    expect(roomId({ kind: "program" })).toBe("program:own");
    expect(roomId({ kind: "program", program: "54" })).toBe("program:54");
    expect(roomId({ kind: "course", code: "CSE225" })).toBe("course:CSE225");
    expect(roomTarget({ kind: "course", code: "CSE225" })).toEqual({
      to: "/chat/course/$code",
      params: { code: "CSE225" },
    });
    expect(roomTarget({ kind: "program", program: "54" })).toEqual({
      to: "/chat/program",
      search: { program: "54" },
    });
    expect(roomTarget({ kind: "program" })).toEqual({ to: "/chat/program", search: {} });
  });
});

describe("canonicalCourseCode", () => {
  it("sends a lab, a lower-case code or one with spaces to its room's code", () => {
    expect(canonicalCourseCode("cse225L")).toBe("CSE225");
    expect(canonicalCourseCode("CSE 225")).toBe("CSE225");
    expect(canonicalCourseCode("CSE225")).toBe("CSE225");
  });
  it("gives no room to elective placeholders or nonsense", () => {
    expect(canonicalCourseCode("ELECT1")).toBeNull();
    expect(canonicalCourseCode("OPEN-ELECT")).toBeNull();
    expect(canonicalCourseCode("hello")).toBeNull();
  });
});

describe("opened from the list", () => {
  it("remembers the list is below the room until it is back or chat is left", () => {
    markOpenedFromList({ kind: "course", code: "CSE225" });
    expect(openedFromList()).toBe(true);
    clearOpenedFromList();
    expect(openedFromList()).toBe(false);
  });
  it("hands the last room over once, for focus", () => {
    markOpenedFromList({ kind: "course", code: "CSE225" });
    expect(takeLastRoom()).toBe("course:CSE225");
    expect(takeLastRoom()).toBeNull();
  });
});
