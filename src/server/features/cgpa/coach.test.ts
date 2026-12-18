import { describe, expect, it } from "vite-plus/test";
import { coachReply, readByRules, withCourses, withGoal } from "./coach";

const data = {
  priorCredits: 89,
  priorCgpa: 3.4,
  target: 3.5,
  defaultProjectionCredits: 9,
  attempts: [],
  enrolled: [],
  saved: [],
};

describe("CGPA coach", () => {
  it("compares two courses asked in Banglish", () => {
    const ask = readByRules("ami eng103 ar cse 445 compare korle kon ta bhalo hobe");
    expect(ask).toMatchObject({ intent: "compare", bangla: true });
    ask.courses[0].currentGrade = "C";
    expect(coachReply(ask, data, false)).toContain("ENG103 helps your CGPA more.");
  });

  it("answers a Bangla goal question instead of listing the semester's courses", () => {
    const q = "শোন এই সেমিস্টারে আমি যদি সিজিপিএ ৩.৫০ করতে চাই এটা কি পসিবল";
    const ask = withGoal(readByRules(q), q);
    expect(ask).toMatchObject({ intent: "target", target: 3.5 });
    const enrolled = [{ code: "CSE327", credits: 3 }];
    expect(coachReply(ask, { ...data, enrolled }, true)).toContain("সম্ভব না");
  });

  it("uses the best graded attempt once, excluding I, W, and waived attempts", () => {
    const history = {
      ...data,
      priorCredits: 10,
      priorCgpa: 3,
      attempts: [
        { course_code: "CSE115", grade: "C", grade_point: 2, credits: 3 },
        { course_code: "CSE115", grade: "A", grade_point: 1, credits: 3 },
        { course_code: "ENG103", grade: "F", grade_point: 4, credits: 3 },
        { course_code: "MTH101", grade: "I", grade_point: 4, credits: 3 },
        { course_code: "EEE111", grade: "WV", grade_point: 4, credits: 3 },
      ],
    };

    expect(coachReply(readByRules("what is my cgpa?"), history, false)).toContain(
      "Your CGPA is 2.63 over 16 credits.",
    );
    const retakeReply = coachReply(readByRules("best retake"), history, false);
    expect(retakeReply).toContain("ENG103 (F)");
    expect(retakeReply).not.toContain("CSE115");
  });

  it("what-if counts a retaken course once, from its best graded attempt", () => {
    const ask = {
      intent: "whatif" as const,
      bangla: false,
      target: null,
      courses: [{ code: "ENG103", expectedGrade: "A" }],
    };
    const attempts = [
      { course_code: "ENG103", grade: "C", grade_point: 2, credits: 3 },
      { course_code: "ENG103", grade: "C", grade_point: 2, credits: 3 },
      { course_code: "CSE115", grade: "W", grade_point: 0, credits: 3 },
    ];
    const reply = coachReply(ask, { ...data, priorCredits: 10, priorCgpa: 3, attempts }, false);
    expect(reply).toContain("CGPA 2.77 → 3.23");
  });

  it("finds course codes spoken in Bangla", () => {
    const q = "আমি যদি সিএসসি ২১৫ এবং cse ফোর ফোর ফাইভ নেই তাহলে কম্পারিজন কর";
    const ask = withCourses(readByRules(q), q, []);
    expect(ask.courses.map((c) => c.code)).toEqual(["CSE215", "CSE445"]);
    expect(ask.intent).toBe("compare");
    expect(readByRules("ইংলিশ ওয়ান ও থ্রি").courses[0].code).toBe("ENG103");
  });

  it("computes the CGPA for several grades at once", () => {
    const ask = {
      intent: "whatif" as const,
      bangla: false,
      target: null,
      courses: [
        { code: "ENG103", expectedGrade: "A" },
        { code: "CSE445", expectedGrade: "B+" },
      ],
    };
    const attempts = [{ course_code: "ENG103", grade: "C", grade_point: 2, credits: 3 }];
    const reply = coachReply(ask, { ...data, attempts, enrolled: [] }, false);
    expect(reply).toContain("ENG103 (retake): C to A");
    expect(reply).toContain("CSE445 (new, 3 cr): B+");
    expect(reply).toMatch(/CGPA 3\.\d\d → 3\.\d\d/);
  });

  it("knows more department names", () => {
    expect(readByRules("কেমিস্ট্রি ওয়ান ও ওয়ান").courses[0].code).toBe("CHE101");
  });

  it("replaces a misheard model code with the code read from the question", () => {
    const q = "আমি যদি সিএসসি ২১৫ এ বি প্লাস এবং csc 445 এ মাইনাস পাই";
    const model = {
      intent: "whatif" as const,
      bangla: true,
      target: null,
      courses: [
        { code: "CSC215", expectedGrade: "B+" },
        { code: "CSC445", expectedGrade: "A-" },
      ],
    };
    const ask = withCourses(model, q, ["CSE215"]);
    expect(ask.courses).toEqual([
      { code: "CSE215", expectedGrade: "B+" },
      { code: "CSE445", expectedGrade: "A-" },
    ]);
  });

  it("reads grades spoken in Bangla after each course code", () => {
    const q = "আমি যদি csc 215 বি প্লাস এবং সিওসি ৪৪৫ এ মাইনাস পাই তাহলে CGPA কত";
    const ask = withCourses(readByRules(q), q, []);
    expect(ask.courses).toEqual([
      { code: "CSE215", expectedGrade: "B+" },
      { code: "CSE445", expectedGrade: "A-" },
    ]);
    expect(ask.intent).toBe("whatif");
  });
});
