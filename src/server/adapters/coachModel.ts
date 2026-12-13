import { z } from "zod";
import { coachIntentSchema } from "../../shared/schemas/coach";
import { limits } from "../limits";

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const PROMPT = `You classify a university student's question about CGPA and retakes. The question may be English, Bangla, or Banglish (Bangla in Latin letters), often from speech recognition. Return JSON only.
intent: compare (which of some courses is better, or what a grade in a course does to CGPA), best_retake, waiver (3.50 waiver), target (grade needed to reach a CGPA), history (past grades), enrolled (this semester's courses), rules (retake or grading policy), saved (saved comparisons), overview (current CGPA or credits), unknown (anything else).
courses: course codes mentioned, written like ENG103. Spoken forms count: "ইংলিশ ওয়ান ও থ্রি" is ENG103, "সিএসই ৪৪৫" is CSE445. currentGrade is a grade already received, expectedGrade a grade hoped for.
bangla: true for Bangla or Banglish. target: a CGPA the student wants, else null.`;

/** The model sees only the question: no username, no student ID, no grades from the database. */
export interface CoachModel {
  read(question: string): Promise<unknown>;
}

export class FakeCoachModel implements CoachModel {
  readonly questions: string[] = [];
  private readonly respond: (question: string) => unknown;

  constructor(respond: (question: string) => unknown) {
    this.respond = respond;
  }

  async read(question: string): Promise<unknown> {
    this.questions.push(question);
    return this.respond(question);
  }
}

export function workersAiCoachModel(ai: Ai): CoachModel {
  return {
    async read(question) {
      const call = ai.run(MODEL, {
        messages: [
          { role: "system", content: PROMPT },
          { role: "user", content: question },
        ],
        response_format: {
          type: "json_schema",
          json_schema: z.toJSONSchema(coachIntentSchema, { io: "input" }),
        },
        temperature: 0,
        max_tokens: limits.coach.maxTokens,
      });
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error("Coach model timed out")),
            limits.coach.timeoutMs,
          );
        });
        const { response } = (await Promise.race([call, timeout])) as { response?: unknown };
        return typeof response === "string" ? JSON.parse(response) : response;
      } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      }
    },
  };
}
