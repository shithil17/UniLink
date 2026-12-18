import { z } from "zod";

export const coachAskSchema = z.object({
  question: z.string().trim().min(1, "Write a question.").max(500, "Keep it under 500 characters."),
  lang: z.enum(["en-US", "bn-BD"]),
  term: z.string().max(30),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(600) }))
    .max(6)
    .default([]),
});
export type CoachAsk = z.infer<typeof coachAskSchema>;

export const COACH_INTENTS = [
  "overview",
  "compare",
  "whatif",
  "best_retake",
  "waiver",
  "target",
  "history",
  "enrolled",
  "rules",
  "saved",
  "unknown",
] as const;

const grade = z.string().max(2).nullish().catch(null);

/** What the model may say: which question was asked. It never writes the answer. */
export const coachIntentSchema = z
  .object({
    intent: z.enum(COACH_INTENTS),
    bangla: z.boolean().catch(false),
    courses: z
      .array(z.object({ code: z.string().max(10), currentGrade: grade, expectedGrade: grade }))
      .max(4)
      .catch([]),
    target: z.number().min(2).max(4).nullish().catch(null),
  })
  .strict();
export type CoachIntent = z.infer<typeof coachIntentSchema>;
