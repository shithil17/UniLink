import { describe, expect, it } from "vite-plus/test";
import { coachReply, readByRules, withGoal } from "./coach";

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
});
