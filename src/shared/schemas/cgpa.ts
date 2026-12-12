import { z } from "zod";
import { gradePoints } from "../grading";
import { letterGrade } from "./attempts";
import { courseCodeInput } from "./courses";

const cgpaAttemptCourseTitle = z.string().trim().max(120);

export const cgpaProfileInputSchema = z.object({
  priorCredits: z.number().int().min(0).max(200),
  priorCgpa: z.number().min(0).max(4),
});

export const CGPA_TARGET_MIN = 2;
export const CGPA_TARGET_MAX = 4;
export const CGPA_TARGET_DEFAULT = 3.5;

export const cgpaTargetInputSchema = z.object({
  targetCgpa: z.number().min(CGPA_TARGET_MIN).max(CGPA_TARGET_MAX),
});

export const cgpaAttemptInputSchema = z.object({
  courseCode: courseCodeInput,
  courseTitle: cgpaAttemptCourseTitle.min(1),
  term: z.string().trim().min(1).max(40),
  grade: letterGrade,
  gradePoint: z.number().min(0).max(4),
  credits: z.number().int().min(0).max(10),
  faculty: z.string().trim().max(80).default(""),
  retakeStatus: z.string().trim().min(1).max(40),
});

export const cgpaAttemptFormSchema = cgpaAttemptInputSchema
  .omit({ gradePoint: true, retakeStatus: true })
  .extend({ courseTitle: cgpaAttemptCourseTitle });

export const cgpaEnrollInputSchema = z.object({
  code: courseCodeInput,
  title: z.string().trim().min(1).max(120),
  credits: z.number().int().min(0).max(10),
  section: z.number().int().min(1).max(99).default(1),
  faculty: z.string().trim().max(80).default(""),
  schedule: z.string().trim().max(120).default(""),
  room: z.string().trim().max(60).default(""),
  term: z.string().trim().min(1).max(40).default("Fall 2026"),
});

export const retakeComparisonSchema = z.object({
  retakeCourseCode: courseCodeInput,
  retakeCredits: z.number().int().min(1).max(10),
  retakeCurrentGrade: letterGrade,
  retakeCurrentGp: z.number().min(0).max(4),
  retakeTargetGrade: letterGrade,
  retakeTargetGp: z.number().min(0).max(4),
  newCourseCode: courseCodeInput,
  newCredits: z.number().int().min(1).max(10),
  newExpectedGrade: letterGrade,
  newExpectedGp: z.number().min(0).max(4),
  retakeGain: z.number(),
  newCourseGain: z.number(),
  winner: z.enum(["Retake", "New Course", "Tie"]),
});

export const retakeComparisonFormSchema = retakeComparisonSchema
  .omit({
    retakeCurrentGp: true,
    retakeTargetGp: true,
    newExpectedGp: true,
    retakeGain: true,
    newCourseGain: true,
    winner: true,
  })
  .superRefine((values, ctx) => {
    const currentGp = gradePoints(values.retakeCurrentGrade);
    const targetGp = gradePoints(values.retakeTargetGrade);
    const newExpectedGp = gradePoints(values.newExpectedGrade);
    if (currentGp === null) {
      ctx.addIssue({
        code: "custom",
        path: ["retakeCurrentGrade"],
        message: "Choose a current grade with grade points.",
      });
    }
    if (targetGp === null || (currentGp !== null && targetGp <= currentGp)) {
      ctx.addIssue({
        code: "custom",
        path: ["retakeTargetGrade"],
        message: "Choose a target grade above the current grade.",
      });
    }
    if (newExpectedGp === null) {
      ctx.addIssue({
        code: "custom",
        path: ["newExpectedGrade"],
        message: "Choose an expected grade with grade points.",
      });
    }
  });

export type CgpaProfileInput = z.infer<typeof cgpaProfileInputSchema>;
export type CgpaTargetInput = z.infer<typeof cgpaTargetInputSchema>;
export type CgpaAttemptInput = z.infer<typeof cgpaAttemptInputSchema>;
export type CgpaAttemptFormInput = z.input<typeof cgpaAttemptFormSchema>;
export type CgpaEnrollInput = z.infer<typeof cgpaEnrollInputSchema>;
export type RetakeComparisonInput = z.infer<typeof retakeComparisonSchema>;
export type RetakeComparisonFormInput = z.input<typeof retakeComparisonFormSchema>;
