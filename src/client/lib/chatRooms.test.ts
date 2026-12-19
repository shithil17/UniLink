import { describe, expect, it } from "vite-plus/test";
import type { ChatMessage } from "../../shared/schemas/chat";
import {
  filterCourseRooms,
  filterRooms,
  listTime,
  offeredCourse,
  orderRooms,
  patchLatest,
  previewLine,
  type ListRoom,
} from "./chatRooms";

const rooms = [
  { programCode: "42", programName: "BS in CSE" },
  { programCode: "50", programName: "MS in CSE" },
  { programCode: "11", programName: "LLB" },
];

describe("filterRooms", () => {
  it("returns every room for an empty search", () => {
    expect(filterRooms(rooms, "  ")).toEqual(rooms);
  });
  it("matches the program name or the code, ignoring case", () => {
    expect(filterRooms(rooms, "ms").map((r) => r.programCode)).toEqual(["50"]);
    expect(filterRooms(rooms, "cse")).toHaveLength(2);
    expect(filterRooms(rooms, "11").map((r) => r.programName)).toEqual(["LLB"]);
    expect(filterRooms(rooms, "zzz")).toEqual([]);
  });
});

const NOW = Date.UTC(2026, 9, 21, 9, 0); // 3:00 pm in Dhaka, 21 Oct

const room = (
  kind: ListRoom["kind"],
  code: string,
  latest: ListRoom["latest"] = null,
): ListRoom => ({
  kind,
  code,
  name: kind === "program" ? "BS in CSE" : code,
  latest,
});
const last = (id: number, username: string, preview: string, expiresAt = NOW + 60_000) => ({
  id,
  username,
  preview,
  createdAt: NOW - 60_000,
  expiresAt,
});

describe("orderRooms", () => {
  it("puts the program room first and keeps the server's order for the rest", () => {
    const list = [room("course", "MAT120"), room("course", "CSE225"), room("program", "42")];
    expect(orderRooms(list).map((r) => r.code)).toEqual(["42", "MAT120", "CSE225"]);
  });
});

describe("previewLine", () => {
  it("says You for the person's own message and names anyone else", () => {
    expect(previewLine(room("course", "A", last(1, "me_user", "hi")), "ME_USER", NOW)).toBe(
      "You: hi",
    );
    expect(previewLine(room("course", "A", last(1, "alice", "hi")), "me_user", NOW)).toBe(
      "alice: hi",
    );
  });
  it("drops a preview that has expired, and a room with none", () => {
    expect(previewLine(room("course", "A", last(1, "alice", "hi", NOW)), "me", NOW)).toBeNull();
    expect(previewLine(room("course", "A"), "me", NOW)).toBeNull();
  });
});

describe("listTime", () => {
  it("is the time today and the day-first date otherwise, in Dhaka", () => {
    expect(listTime(NOW - 3_600_000, NOW)).toBe("2:00 pm");
    expect(listTime(NOW - 86_400_000, NOW)).toBe("20 Oct 2026");
    // 11 pm Dhaka the day before is yesterday, though it is the same UTC day as the morning.
    expect(listTime(Date.UTC(2026, 9, 20, 17, 30), NOW)).toBe("20 Oct 2026");
  });
});

describe("patchLatest", () => {
  const message = {
    id: 50,
    username: "bob",
    body: "new  text",
    createdAt: NOW,
    expiresAt: NOW + 1,
    attachments: [],
  } as unknown as ChatMessage;

  it("moves the preview to the new message and the course room to the top of the courses", () => {
    const data = {
      rooms: [
        room("program", "42"),
        room("course", "MAT120", last(60, "x", "older room")),
        room("course", "CSE225", last(10, "y", "old")),
      ],
    };
    const next = patchLatest(data, { kind: "course", code: "CSE225" }, message)!;
    expect(next.rooms.map((r) => r.code)).toEqual(["42", "CSE225", "MAT120"]);
    expect(next.rooms[1].latest).toMatchObject({ id: 50, username: "bob", preview: "new text" });
  });

  it("previews a message with no text by its attachment", () => {
    const data = { rooms: [room("course", "CSE225", last(10, "y", "old"))] };
    const photo = {
      ...message,
      body: "",
      attachments: [{ kind: "image", name: "a.webp" }],
    } as unknown as ChatMessage;
    expect(
      patchLatest(data, { kind: "course", code: "CSE225" }, photo)!.rooms[0].latest,
    ).toMatchObject({
      preview: "Photo",
    });
  });

  it("changes nothing for a room not in the list or a message that is not newer", () => {
    const data = { rooms: [room("course", "CSE225", last(70, "y", "newer"))] };
    expect(patchLatest(data, { kind: "course", code: "CSE225" }, message)).toBe(data);
    expect(patchLatest(data, { kind: "course", code: "EEE141" }, message)).toBe(data);
    expect(patchLatest(undefined, { kind: "course", code: "CSE225" }, message)).toBeUndefined();
  });
});

describe("course room search", () => {
  const courses = [{ code: "CSE225" }, { code: "MAT120" }];
  it("filters by code ignoring case and spaces", () => {
    expect(filterCourseRooms(courses, "cse 22").map((c) => c.code)).toEqual(["CSE225"]);
    expect(filterCourseRooms(courses, "  ")).toEqual(courses);
  });
  it("offers a well-formed code that is not listed, normalised to its room", () => {
    expect(offeredCourse("cse327", courses)).toBe("CSE327");
    expect(offeredCourse("CSE 327L", courses)).toBe("CSE327");
  });
  it("offers nothing for a listed code, a partial code or a placeholder", () => {
    expect(offeredCourse("cse225", courses)).toBeNull();
    expect(offeredCourse("cse22", courses)).toBeNull();
    expect(offeredCourse("ELECT1", courses)).toBeNull();
  });
});
