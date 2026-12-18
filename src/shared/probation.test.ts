import { describe, expect, it } from "vite-plus/test";
import { academicStanding, compareTerms, recoveryPlan, type StandingAttempt } from "./probation";
import type { CourseMap } from "./schemas/courses";

type Slot = CourseMap["categories"][number]["slots"][number];

const slot = (code: string): Slot => ({
  kind: "course",
  code,
  title: `Title ${code}`,
  credits: 3,
  category: "Core",
  nonCredit: false,
  semester: 1,
  alternatives: [],
  prereq: null,
  status: "available",
  filledBy: null,
  chosenCode: null,
  waived: false,
  studentCourse: null,
});

const map: CourseMap = {
  curriculum: {
    id: 1,
    programCode: "CSE",
    programName: "CSE",
    name: "CSE",
    version: "2022",
    effectiveFromYear: 2022,
  },
  degree: { required: 30, earned: 0 },
  categories: [
    {
      name: "Core",
      required: 30,
      earned: 0,
      trails: null,
      slots: ["CSE101", "CSE102", "CSE103", "CSE104"].map(slot),
    },
  ],
  extras: [],
};

const spring25 = { year: 2025, season: "spring" } as const;
const fall25 = { year: 2025, season: "fall" } as const;
const spring26 = { year: 2026, season: "spring" } as const;

const at = (
  courseCode: string,
  grade: string,
  term: StandingAttempt["term"] = null,
): StandingAttempt => ({ courseCode, grade, term });

// Two bad terms: D and C (1.50), then a C (CGPA 1.67). Both end below 2.00.
const struggling = [
  at("CSE101", "D", spring25),
  at("CSE102", "C", spring25),
  at("CSE103", "C", fall25),
];

describe("academicStanding", () => {
  it("has no status before any graded course", () => {
    const s = academicStanding(map, [at("CSE101", "W", spring25)]);
    expect(s.status).toBe("none");
    expect(s.cgpa).toBeNull();
    expect(s.recovery).toBeNull();
  });

  it("is clear well above the line", () => {
    const s = academicStanding(map, [at("CSE101", "A"), at("CSE102", "B")]);
    expect(s.status).toBe("clear");
    expect(s.margin).toBeCloseTo(1.5);
  });

  it("warns when close to the line, and exactly 2.00 is not probation", () => {
    expect(academicStanding(map, [at("CSE101", "C"), at("CSE102", "C+")]).status).toBe("near");
    const exact = academicStanding(map, [at("CSE101", "C"), at("CSE102", "C")]);
    expect(exact.status).toBe("near");
    expect(exact.margin).toBe(0);
  });

  it("puts a CGPA below 2.00 on probation and counts the terms below in a row", () => {
    const s = academicStanding(map, struggling);
    expect(s.status).toBe("probation");
    expect(s.cgpa).toBeCloseTo(5 / 3);
    expect(s.termsBelow).toBe(2);
    expect(s.history.map((h) => [h.term.season, h.termGpa, h.below])).toEqual([
      ["spring", 1.5, true],
      ["fall", 2, true],
    ]);
    // 15 points over 9 credits: one 12-credit term needs (2.00 x 21 - 15) / 12 = 2.25.
    expect(s.recovery).toEqual({ termCredits: 12, average: 2.25, creditsAtA: 2 });
  });

  it("clears probation once a retake replaces the low grade", () => {
    const s = academicStanding(map, [...struggling, at("CSE101", "B", spring26)]);
    expect(s.status).toBe("clear");
    expect(s.termsBelow).toBe(0);
    expect(s.history.at(-1)).toMatchObject({ term: spring26, below: false });
    expect(s.recovery).toBeNull();
  });

  it("counts undated attempts in the CGPA but leaves them out of the history", () => {
    const s = academicStanding(map, [at("CSE101", "A", spring25), at("CSE102", "F")]);
    expect(s.cgpa).toBe(2);
    expect(s.history).toHaveLength(1);
    expect(s.history[0]?.cgpa).toBe(4);
  });
});

describe("recoveryPlan", () => {
  it("rounds the average needed up, never down", () => {
    // 18.9 points over 12 credits: (2.00 x 24 - 18.9) / 12 = 2.425, shown as 2.43.
    expect(recoveryPlan(18.9 / 12, 12).average).toBe(2.43);
  });

  it("says when one term of straight A's is not enough", () => {
    // 0.50 over 60 credits: one term would need 9.50, so it takes 45 credits of A's.
    expect(recoveryPlan(0.5, 60)).toEqual({ termCredits: 12, average: null, creditsAtA: 45 });
  });
});

describe("compareTerms", () => {
  it("orders spring, summer, fall within a year", () => {
    const terms = [fall25, spring26, { year: 2025, season: "summer" } as const, spring25];
    expect(terms.sort(compareTerms).map((t) => `${t.season} ${t.year}`)).toEqual([
      "spring 2025",
      "summer 2025",
      "fall 2025",
      "spring 2026",
    ]);
  });
});
