import { z } from "zod";
import { courseCodeInput } from "./courses";
import { letterGrade } from "./attempts";

export const retakeComparisonSchema = z.object({
  courseCode: courseCodeInput,
  currentGrade: letterGrade,
  targetGrade: letterGrade,
  priorCgpa: z.number().min(0).max(4).nullable().optional(),
  priorCredits: z.number().min(0).nullable().optional(),
});

export const cgpaLabStateSchema = z.object({
  userId: z.number().int().positive(),
  priorCgpa: z.number().min(0).max(4).nullable(),
  comparisons: z.array(
    z.object({
      id: z.number().int().positive(),
      courseCode: z.string(),
      currentGrade: letterGrade,
      targetGrade: letterGrade,
      updatedAt: z.number().int(),
    }),
  ),
});

export type RetakeComparisonInput = z.infer<typeof retakeComparisonSchema>;
export type CgpaLabState = z.infer<typeof cgpaLabStateSchema>;
