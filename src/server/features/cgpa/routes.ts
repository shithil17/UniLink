import { Hono, type Context } from "hono";
import { retakeComparisonSchema } from "../../../shared/schemas/cgpa";
import { getDb, type Db } from "../../db/client";
import { limits } from "../../limits";
import { requireUser } from "../../middleware/auth";
import { rateLimit, rateLimitedResponse } from "../../middleware/rateLimit";
import type { AppEnv } from "../../middleware/types";
import { cgpaRepo } from "../../repos/cgpa";
import { validateJson } from "../../validate";

/** সাইন-ইন করা ইউজারের id (`requireUser` আগে চলায় ইউজার সবসময় থাকে)। */
const currentUserId = (c: Context<AppEnv>) => c.get("user")!.id;

async function checkWriteLimit(c: Context<AppEnv>, db: Db) {
  const hit = await rateLimit(
    db,
    `cgpa-lab:user:${currentUserId(c)}`,
    limits.attemptWrites.limit,
    limits.attemptWrites.windowMs,
  );
  return hit.allowed ? null : rateLimitedResponse(c, hit);
}

export const cgpaRoutes = new Hono<AppEnv>()
  .use(requireUser)

  .get("/overview", async (c) => {
    const uid = currentUserId(c);
    const db = getDb(c.env.DB);
    const repo = cgpaRepo(db, uid);

    const [priorCgpa, ownAttempts] = await Promise.all([
      repo.getUserPriorCgpa(),
      repo.listOwnAttempts(),
    ]);

    return c.json({
      userId: uid,
      priorCgpa,
      attempts: ownAttempts,
    });
  })

  .post("/retake-comparison", validateJson(retakeComparisonSchema), async (c) => {
    const uid = currentUserId(c);
    const db = getDb(c.env.DB);

    const limited = await checkWriteLimit(c, db);
    if (limited) return limited;

    const payload = c.req.valid("json");
    const repo = cgpaRepo(db, uid);

    const savedPriorCgpa =
      payload.priorCgpa !== undefined && payload.priorCgpa !== null
        ? await repo.updateUserPriorCgpa(payload.priorCgpa)
        : await repo.getUserPriorCgpa();

    const courseAttempts = await repo.listOwnAttempts(payload.courseCode);

    return c.json(
      {
        userId: uid,
        courseCode: payload.courseCode,
        currentGrade: payload.currentGrade,
        targetGrade: payload.targetGrade,
        priorCgpa: savedPriorCgpa,
        priorCredits: payload.priorCredits ?? null,
        existingAttempts: courseAttempts,
      },
      201,
    );
  });
