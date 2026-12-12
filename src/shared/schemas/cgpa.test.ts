import { describe, expect, it } from "vite-plus/test";
import { cgpaAttemptFormSchema, cgpaAttemptInputSchema, retakeComparisonFormSchema } from "./cgpa";

describe("CGPA form schemas", () => {
  it("allows an optional attempt title while keeping the API title required", () => {
    const attempt = {
      courseCode: "CSE115",
      courseTitle: "",
      term: "Fall 2026",
      grade: "B",
      credits: 3,
      faculty: "",
    };

    expect(cgpaAttemptFormSchema.safeParse(attempt).success).toBe(true);
    expect(
      cgpaAttemptInputSchema.safeParse({
        ...attempt,
        gradePoint: 3,
        retakeStatus: "Eligible",
      }).success,
    ).toBe(false);
  });

  it("requires a retake target grade above the current grade", () => {
    const comparison = {
      retakeCourseCode: "CSE115",
      retakeCredits: 3,
      retakeCurrentGrade: "B",
      retakeTargetGrade: "B-",
      newCourseCode: "CSE215",
      newCredits: 3,
      newExpectedGrade: "A",
    };

    expect(retakeComparisonFormSchema.safeParse(comparison).success).toBe(false);
    expect(
      retakeComparisonFormSchema.safeParse({
        ...comparison,
        retakeTargetGrade: "A",
      }).success,
    ).toBe(true);
    expect(
      retakeComparisonFormSchema.safeParse({
        ...comparison,
        retakeTargetGrade: "A",
        newExpectedGrade: "I",
      }).success,
    ).toBe(false);
  });
});
