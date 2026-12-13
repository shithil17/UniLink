import { describe, expect, it } from "vite-plus/test";
import { filterRooms } from "./chatRooms";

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
