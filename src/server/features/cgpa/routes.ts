import { Hono, type Context } from "hono";
import {
  CGPA_TARGET_DEFAULT,
  cgpaAttemptInputSchema,
  cgpaEnrollInputSchema,
  cgpaProfileInputSchema,
  cgpaTargetInputSchema,
  retakeComparisonSchema,
} from "../../../shared/schemas/cgpa";
import { coachAskSchema, coachIntentSchema } from "../../../shared/schemas/coach";
import { STUDENT_ID_PATTERN, normalizeStudentId } from "../../../shared/studentId";
import { askGemini, parseGeminiResponse, type GeminiClient } from "../../adapters/gemini";
import { getDb, type Db } from "../../db/client";
import { limits } from "../../limits";
import { requireUser } from "../../middleware/auth";
import { rateLimit, rateLimitedResponse } from "../../middleware/rateLimit";
import type { AppEnv } from "../../middleware/types";
import { cgpaRepo } from "../../repos/cgpa";
import { curriculaRepo } from "../../repos/curricula";
import { studentCoursesRepo } from "../../repos/studentCourses";
import { validateJson } from "../../validate";
import {
  COACH_READER_PROMPT,
  GEMINI_DEFAULT_MODEL,
  coachReply,
  normCode,
  readByRules,
  withCourses,
  withGoal,
} from "./coach";

/** সাইন-ইন করা ইউজারের id (`requireUser` আগে চলায় ইউজার সবসময় থাকে)। */
const currentUserId = (c: Context<AppEnv>) => c.get("user")!.id;

function redactCoachPrivateInput(question: string, username: string): string {
  const escapedUsername = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const withoutUsername = question.replace(
    new RegExp(`(?<![a-z0-9_])${escapedUsername}(?![a-z0-9_])`, "gi"),
    "[redacted]",
  );
  return withoutUsername.replace(
    /(?<!\d)\d{2}[\s-]*[123][\s-]*\d{4}[\s-]*[06][\s-]*\d{2}(?!\d)/g,
    (studentId) =>
      STUDENT_ID_PATTERN.test(normalizeStudentId(studentId)) ? "[redacted]" : studentId,
  );
}

async function checkWriteLimit(c: Context<AppEnv>, db: Db) {
  const hit = await rateLimit(
    db,
    `cgpa-lab:user:${currentUserId(c)}`,
    limits.attemptWrites.limit,
    limits.attemptWrites.windowMs,
  );
  return hit.allowed ? null : rateLimitedResponse(c, hit);
}

async function checkTargetWriteLimit(c: Context<AppEnv>, db: Db) {
  const hit = await rateLimit(
    db,
    `cgpa-target:user:${currentUserId(c)}`,
    limits.targetWrites.limit,
    limits.targetWrites.windowMs,
  );
  return hit.allowed ? null : rateLimitedResponse(c, hit);
}

export function createCgpaRoutes(
  resolveGeminiClient: () => GeminiClient = () => ({ generate: askGemini }),
) {
  return new Hono<AppEnv>()
    .use(requireUser)

    .get("/dashboard-data", async (c) => {
      const uid = currentUserId(c);
      const db = getDb(c.env.DB);
      const repo = cgpaRepo(db, uid);

      const [attempts, enrolledCourses, retakeComparisons, targetCgpa, profile] = await Promise.all(
        [
          repo.listAttempts(),
          repo.listEnrolledCourses(),
          repo.listRetakeComparisons(),
          repo.getTargetCgpa(),
          repo.getProfile(),
        ],
      );

      return c.json({
        userId: uid,
        attempts,
        enrolledCourses,
        retakeComparisons,
        targetCgpa,
        profile,
      });
    })

    .post("/coach", validateJson(coachAskSchema), async (c) => {
      const uid = currentUserId(c);
      const db = getDb(c.env.DB);
      const hit = await rateLimit(
        db,
        `cgpa-coach:user:${uid}`,
        limits.coach.limit,
        limits.coach.windowMs,
      );
      if (!hit.allowed) return rateLimitedResponse(c, hit);

      const { question, lang, term } = c.req.valid("json");
      const modelQuestion = redactCoachPrivateInput(question, c.get("user")!.username);
      let ask = readByRules(question);
      const apiKey = c.env.GEMINI_API_KEY;
      const model = c.env.GEMINI_MODEL || GEMINI_DEFAULT_MODEL;
      if (apiKey) {
        try {
          const read = await resolveGeminiClient().generate({
            apiKey,
            model,
            question: modelQuestion,
            system: COACH_READER_PROMPT,
            timeoutMs: limits.coach.timeoutMs,
          });
          ask = coachIntentSchema.parse(parseGeminiResponse(read));
        } catch (error) {
          console.warn("Gemini could not read the question, using the built-in reader", error);
        }
      }
      ask = withGoal(ask, question);

      const repo = cgpaRepo(db, uid);
      const [attempts, enrolled, saved, target, profile] = await Promise.all([
        repo.listAttempts(),
        repo.listEnrolledCourses(),
        repo.listRetakeComparisons(),
        repo.getTargetCgpa(),
        repo.getProfile(),
      ]);
      const knownCodes = new Set([
        ...attempts.map((attempt) => attempt.course_code.toUpperCase()),
        ...enrolled.map((course) => course.code.toUpperCase()),
      ]);
      const studentCourses = await studentCoursesRepo(db, uid).listOwn();
      for (const course of studentCourses) knownCodes.add(course.code.toUpperCase());
      ask = withCourses(ask, question, [...knownCodes].map(normCode));
      if (ask.courses.length) {
        const catalog = curriculaRepo(db);
        const known = await Promise.all(
          ask.courses.map(
            async ({ code }) =>
              knownCodes.has(code.toUpperCase()) ||
              (await catalog.lookupByCode(code.toUpperCase(), null)) !== null,
          ),
        );
        ask = { ...ask, courses: ask.courses.filter((_, index) => known[index]) };
      }
      const data = {
        priorCredits: profile.prior_credits,
        priorCgpa: profile.prior_cgpa,
        target: target ?? CGPA_TARGET_DEFAULT,
        defaultProjectionCredits: limits.coach.defaultProjectionCredits,
        attempts,
        enrolled: enrolled.filter((e) => !e.term || e.term.toLowerCase() === term.toLowerCase()),
        saved,
      };
      return c.json({ reply: coachReply(ask, data, ask.bangla || lang === "bn-BD") });
    })

    .post("/profile", validateJson(cgpaProfileInputSchema), async (c) => {
      const uid = currentUserId(c);
      const db = getDb(c.env.DB);

      const limited = await checkWriteLimit(c, db);
      if (limited) return limited;

      const { priorCredits, priorCgpa } = c.req.valid("json");
      const repo = cgpaRepo(db, uid);
      const profile = await repo.upsertProfile(priorCredits, priorCgpa);

      return c.json({ success: true, userId: uid, profile });
    })

    .post("/target", validateJson(cgpaTargetInputSchema), async (c) => {
      const uid = currentUserId(c);
      const db = getDb(c.env.DB);

      const limited = await checkTargetWriteLimit(c, db);
      if (limited) return limited;

      const { targetCgpa } = c.req.valid("json");
      const repo = cgpaRepo(db, uid);
      const saved = await repo.setTargetCgpa(targetCgpa);

      return c.json({ success: true, userId: uid, targetCgpa: saved });
    })

    .post("/attempt", validateJson(cgpaAttemptInputSchema), async (c) => {
      const uid = currentUserId(c);
      const db = getDb(c.env.DB);

      const limited = await checkWriteLimit(c, db);
      if (limited) return limited;

      const payload = c.req.valid("json");
      const repo = cgpaRepo(db, uid);
      const created = await repo.createAttempt(payload);

      return c.json({ success: true, userId: uid, attempt: created }, 201);
    })

    .delete("/attempt/:id", async (c) => {
      const uid = currentUserId(c);
      const db = getDb(c.env.DB);

      const limited = await checkWriteLimit(c, db);
      if (limited) return limited;

      const id = c.req.param("id");
      const repo = cgpaRepo(db, uid);
      const deleted = await repo.deleteAttempt(id);

      if (!deleted) {
        return c.json({ error: "not_found" }, 404);
      }

      return c.json({ success: true, userId: uid });
    })

    .post("/enroll", validateJson(cgpaEnrollInputSchema), async (c) => {
      const uid = currentUserId(c);
      const db = getDb(c.env.DB);

      const limited = await checkWriteLimit(c, db);
      if (limited) return limited;

      const payload = c.req.valid("json");
      const repo = cgpaRepo(db, uid);
      const created = await repo.enrollCourse(payload);

      return c.json({ success: true, userId: uid, enrolledCourse: created }, 201);
    })

    .delete("/enroll/:id", async (c) => {
      const uid = currentUserId(c);
      const db = getDb(c.env.DB);

      const limited = await checkWriteLimit(c, db);
      if (limited) return limited;

      const id = c.req.param("id");
      const repo = cgpaRepo(db, uid);
      const deleted = await repo.dropEnrolledCourse(id);

      if (!deleted) {
        return c.json({ error: "not_found" }, 404);
      }

      return c.json({ success: true, userId: uid });
    })

    .post("/retake-comparison", validateJson(retakeComparisonSchema), async (c) => {
      const uid = currentUserId(c);
      const db = getDb(c.env.DB);

      const limited = await checkWriteLimit(c, db);
      if (limited) return limited;

      const payload = c.req.valid("json");
      const repo = cgpaRepo(db, uid);
      const created = await repo.createRetakeComparison(payload);

      return c.json({ success: true, userId: uid, comparison: created }, 201);
    })

    .delete("/retake-comparison/:id", async (c) => {
      const uid = currentUserId(c);
      const db = getDb(c.env.DB);

      const limited = await checkWriteLimit(c, db);
      if (limited) return limited;

      const id = c.req.param("id");
      const repo = cgpaRepo(db, uid);
      const deleted = await repo.deleteRetakeComparison(id);

      if (!deleted) {
        return c.json({ error: "not_found" }, 404);
      }

      return c.json({ success: true, userId: uid });
    });
}

export const cgpaRoutes = createCgpaRoutes();
