import { z } from "zod";
import { ATTEMPT_GRADES } from "../grading";
import { id, term } from "./common";
import { courseCodeInput } from "./courses";
import { facultyLabel } from "./faculty";

/** A letter grade, or "WV" for a waived course. */
export const letterGrade = z.enum(ATTEMPT_GRADES);

// Not `id` from common.ts: that one coerces, which would give the form fields an unknown input type.
const facultyId = z.number().int().positive();

/**
 * Quick attempt form on the course map: course and grade, with term and faculty optional.
 * This is also the shape the API accepts, so the quick form keeps working.
 */
export const attemptInput = z.object({
  courseCode: courseCodeInput,
  grade: letterGrade,
  term: term.nullable().optional(),
  facultyId: facultyId.nullable().optional(),
});

/** The full attempt form: the same, but a new attempt must say which term it was taken in. */
export const attemptFullInput = attemptInput.extend({
  term: term,
});

/** An edit changes the grade, term or faculty. The course is fixed once recorded. */
export const attemptUpdate = z
  .object({
    grade: letterGrade.optional(),
    term: term.nullable().optional(),
    facultyId: facultyId.nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Change at least one field");

export const attemptListQuery = z.object({ courseCode: courseCodeInput.optional() });

export const attempt = z.object({
  id,
  courseCode: z.string(),
  grade: letterGrade,
  term: term.nullable(),
  facultyId: facultyId.nullable(),
  /** Who taught it, by name and initials. Kept even when the faculty member is hidden from the picker. */
  faculty: facultyLabel.nullable(),
  createdAt: z.number().int(),
});

/** Credits per category: `remaining` is what the curriculum still asks for (never below 0). */
export const categoryCredits = z.object({
  name: z.string(),
  required: z.number(),
  earned: z.number(),
  remaining: z.number(),
});

export const cgpaSummary = z.object({
  /** Null until there is a graded attempt that counts. */
  cgpa: z.number().nullable(),
  /** Credits of the courses behind the CGPA. */
  gradedCredits: z.number(),
  /** Same figure as the course map's degree total, so the two screens agree. */
  earnedCredits: z.number(),
  requiredCredits: z.number(),
  remainingCredits: z.number(),
  categories: z.array(categoryCredits),
});

/** One dated term in the standing history: that term's GPA and the CGPA it ended with. */
export const termStanding = z.object({
  term,
  termGpa: z.number().nullable(),
  cgpa: z.number().nullable(),
  below: z.boolean(),
});

/** The student's CGPA against the probation line. Built by `academicStanding()` in `shared/probation.ts`. */
export const academicStanding = z.object({
  status: z.enum(["none", "clear", "near", "probation"]),
  cgpa: z.number().nullable(),
  line: z.number(),
  margin: z.number().nullable(),
  termsBelow: z.number().int(),
  recovery: z
    .object({
      termCredits: z.number(),
      average: z.number().nullable(),
      creditsAtA: z.number().int(),
    })
    .nullable(),
  history: z.array(termStanding),
});

/** The planner's target CGPA: 0.01 to 4.00 in steps of 0.01. */
export const TARGET_CGPA_MIN = 0.01;
export const TARGET_CGPA_MAX = 4;

const onHundredth = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-9;

export const targetCgpaInput = z.object({
  targetCgpa: z
    .number({ error: "Enter a number between 0.01 and 4.00." })
    .min(TARGET_CGPA_MIN, "Enter a number between 0.01 and 4.00.")
    .max(TARGET_CGPA_MAX, "Enter a number between 0.01 and 4.00.")
    .refine(onHundredth, "Use at most two decimal places."),
});

/** The saved target, or null when none is set. */
export const targetCgpaResponse = z.object({ targetCgpa: z.number().nullable() });

export type AttemptInput = z.infer<typeof attemptInput>;
export type AttemptFullInput = z.infer<typeof attemptFullInput>;
export type AttemptUpdate = z.infer<typeof attemptUpdate>;
export type Attempt = z.infer<typeof attempt>;
export type CgpaSummary = z.infer<typeof cgpaSummary>;
export type AcademicStanding = z.infer<typeof academicStanding>;
export type TargetCgpaInput = z.infer<typeof targetCgpaInput>;
export type TargetCgpaResponse = z.infer<typeof targetCgpaResponse>;
