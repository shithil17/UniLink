import { describe, expect, it } from "vite-plus/test";
import { courseRoomCode, courseRoomKey, parseRoomKey, programRoomKey } from "./chatRooms";

describe("courseRoomCode", () => {
  it("shares one room between a course and its lab", () => {
    expect(courseRoomCode("CSE225")).toBe("CSE225");
    expect(courseRoomCode("CSE225L")).toBe("CSE225");
    expect(courseRoomCode("cse 225 l")).toBe("CSE225");
  });

  it("leaves other trailing letters alone", () => {
    expect(courseRoomCode("CSE498R")).toBe("CSE498R");
    expect(courseRoomCode("CSE499A")).toBe("CSE499A");
  });

  it("gives elective placeholders and malformed codes no room", () => {
    for (const code of ["ELECT1", "OPEN-ELECT", "", "225", "CSE", "CSE22", "CSE225LL"]) {
      expect(courseRoomCode(code)).toBeNull();
    }
  });
});

describe("room keys", () => {
  it("round-trips program and course keys", () => {
    expect(parseRoomKey(programRoomKey("42"))).toEqual({ kind: "program", code: "42" });
    const term = { year: 2026, season: "fall" } as const;
    const key = courseRoomKey(term, "CSE225");
    expect(key).toBe("course:2026-fall:CSE225");
    expect(parseRoomKey(key)).toEqual({ kind: "course", code: "CSE225", term });
  });

  it("keeps terms apart", () => {
    expect(courseRoomKey({ year: 2026, season: "fall" }, "CSE225")).not.toBe(
      courseRoomKey({ year: 2026, season: "spring" }, "CSE225"),
    );
  });

  it("rejects keys it did not make", () => {
    for (const key of ["", "program:", "course:2026-winter:CSE225", "course:2026-fall:", "x:1"]) {
      expect(parseRoomKey(key)).toBeNull();
    }
  });
});
