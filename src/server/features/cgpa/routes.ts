import { Hono, type Context } from "hono";
import {
  cgpaAttemptInputSchema,
  cgpaEnrollInputSchema,
  cgpaProfileInputSchema,
  cgpaTargetInputSchema,
  retakeComparisonSchema,
} from "../../../shared/schemas/cgpa";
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

  .get("/dashboard-data", async (c) => {
    const uid = currentUserId(c);
    const db = getDb(c.env.DB);
    const repo = cgpaRepo(db, uid);

    const [attempts, enrolledCourses, retakeComparisons, targetCgpa, profile] = await Promise.all([
      repo.listAttempts(),
      repo.listEnrolledCourses(),
      repo.listRetakeComparisons(),
      repo.getTargetCgpa(),
      repo.getProfile(),
    ]);

    return c.json({
      userId: uid,
      attempts,
      enrolledCourses,
      retakeComparisons,
      targetCgpa,
      profile,
    });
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

    const limited = await checkWriteLimit(c, db);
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
