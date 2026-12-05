import { z } from "zod";

// NSU Policy Validation (FR-GPA-2: Retake allowed only below B+ / 3.30)
export const retakeComparisonSchema = z
  .object({
    retakeCourseCode: z.string().trim().min(2, "Retake course code is required").max(20),
    retakeCredits: z.coerce.number().int().min(1).max(4),
    retakeCurrentGrade: z.enum(["B", "B-", "C+", "C", "C-", "D+", "D", "F"]),
    retakeCurrentGp: z.coerce
      .number()
      .min(0)
      .lt(3.3, "NSU rule allows retakes only below B+ (3.30)"),
    retakeTargetGrade: z.enum(["A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D"]),
    retakeTargetGp: z.coerce.number().min(1.0).max(4.0),
    newCourseCode: z.string().trim().min(2, "New course code is required").max(20),
    newCredits: z.coerce.number().int().min(1).max(4),
    newExpectedGrade: z.enum(["A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D", "F"]),
    newExpectedGp: z.coerce.number().min(0).max(4.0),
    retakeGain: z.coerce.number(),
    newCourseGain: z.coerce.number(),
    winner: z.enum(["Retake", "New Course", "Tie"]),
  })
  .refine((d) => d.retakeTargetGp > d.retakeCurrentGp, {
    message: "Retake target grade must be higher than current grade",
  });

export type RetakeComparisonInput = z.infer<typeof retakeComparisonSchema>;
