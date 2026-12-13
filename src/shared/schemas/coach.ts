import { z } from "zod";
import { cgpaTargetInputSchema } from "./cgpa";
import { letterGrade } from "./attempts";
import { courseCodeInput } from "./courses";

export const coachAskSchema = z.object({
  question: z.string().trim().min(1, "Write a question.").max(500, "Keep it under 500 characters."),
  lang: z.enum(["en-US", "bn-BD"]),
  term: z.string().max(30),
});
export type CoachAsk = z.infer<typeof coachAskSchema>;

export const COACH_INTENTS = [
  "overview",
  "compare",
  "best_retake",
  "waiver",
  "target",
  "history",
  "enrolled",
  "rules",
  "saved",
  "unknown",
] as const;

/** What the model may say: which question was asked. It never writes the answer. */
export const coachIntentSchema = z.object({
  intent: z.enum(COACH_INTENTS),
  bangla: z.boolean().catch(false),
  courses: z
    .array(
      z.object({
        code: courseCodeInput,
        currentGrade: letterGrade.nullish().catch(null),
        expectedGrade: letterGrade.nullish().catch(null),
      }),
    )
    .max(4)
    .catch([]),
  target: cgpaTargetInputSchema.shape.targetCgpa.nullish().catch(null),
});
export type CoachIntent = z.infer<typeof coachIntentSchema>;
