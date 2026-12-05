import { Hono } from "hono";
import type { AppEnv } from "../../middleware/types";
import { retakeComparisonSchema } from "../../../shared/schemas/cgpa";

// Ensure CGPA & Retake ROI Lab tables exist in D1 without colliding with course-map's `attempts` table
async function initCgpaTables(db: D1Database) {
  try {
    await db
      .prepare(`
        CREATE TABLE IF NOT EXISTS cgpa_attempts (
          id TEXT PRIMARY KEY,
          user_id TEXT DEFAULT 'default_user',
          course_code TEXT NOT NULL,
          course_title TEXT NOT NULL,
          term TEXT NOT NULL,
          grade TEXT NOT NULL,
          grade_point REAL NOT NULL,
          credits INTEGER NOT NULL DEFAULT 3,
          faculty TEXT NOT NULL,
          retake_status TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `)
      .run();

    await db
      .prepare(`
        CREATE TABLE IF NOT EXISTS cgpa_enrolled_courses (
          id TEXT PRIMARY KEY,
          user_id TEXT DEFAULT 'default_user',
          code TEXT NOT NULL,
          title TEXT NOT NULL,
          credits INTEGER NOT NULL DEFAULT 3,
          section INTEGER NOT NULL DEFAULT 1,
          faculty TEXT NOT NULL,
          schedule TEXT NOT NULL,
          room TEXT NOT NULL,
          term TEXT DEFAULT 'Fall 2026',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `)
      .run();

    await db
      .prepare(`
        CREATE TABLE IF NOT EXISTS cgpa_user_goals (
          id TEXT PRIMARY KEY,
          target_cgpa REAL NOT NULL DEFAULT 3.50,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `)
      .run();

    await db
      .prepare(`
        CREATE TABLE IF NOT EXISTS cgpa_user_profile (
          id TEXT PRIMARY KEY DEFAULT 'default_user',
          name TEXT DEFAULT '',
          student_id TEXT DEFAULT '',
          department TEXT DEFAULT 'CSE',
          current_week INTEGER DEFAULT 1,
          total_weeks INTEGER DEFAULT 14,
          prior_credits INTEGER DEFAULT 0,
          prior_cgpa REAL DEFAULT 0.0,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `)
      .run();

    await db
      .prepare(`
        CREATE TABLE IF NOT EXISTS retake_comparisons (
          id TEXT PRIMARY KEY,
          user_id TEXT DEFAULT 'default_user',
          retake_course_code TEXT NOT NULL,
          retake_credits INTEGER NOT NULL,
          retake_current_grade TEXT NOT NULL,
          retake_current_gp REAL NOT NULL,
          retake_target_grade TEXT NOT NULL,
          retake_target_gp REAL NOT NULL,
          new_course_code TEXT NOT NULL,
          new_credits INTEGER NOT NULL,
          new_expected_grade TEXT NOT NULL,
          new_expected_gp REAL NOT NULL,
          retake_gain REAL NOT NULL,
          new_course_gain REAL NOT NULL,
          winner TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `)
      .run();
  } catch (e) {
    console.error("Init CGPA DB error:", e);
  }
}

export const cgpaRoutes = new Hono<AppEnv>()
  // 1. Get dashboard data
  .get("/dashboard-data", async (c) => {
    await initCgpaTables(c.env.DB);

    const attemptsRes = await c.env.DB.prepare(
      "SELECT * FROM cgpa_attempts ORDER BY created_at DESC",
    ).all();
    const enrolledRes = await c.env.DB.prepare(
      "SELECT * FROM cgpa_enrolled_courses ORDER BY created_at DESC",
    ).all();
    const comparisonsRes = await c.env.DB.prepare(
      "SELECT * FROM retake_comparisons ORDER BY created_at DESC",
    ).all();
    const goalRes = await c.env.DB.prepare(
      "SELECT target_cgpa FROM cgpa_user_goals WHERE id = ?",
    )
      .bind("default_user")
      .first<{ target_cgpa: number }>();

    let profileRes: Record<string, unknown> | null = null;
    try {
      profileRes = await c.env.DB.prepare(
        "SELECT name, student_id, department, current_week, total_weeks, prior_credits, prior_cgpa FROM cgpa_user_profile WHERE id = ?",
      )
        .bind("default_user")
        .first<Record<string, unknown>>();
    } catch (err) {
      console.error("Fetch profile err:", err);
    }

    return c.json({
      attempts: attemptsRes.results || [],
      enrolledCourses: enrolledRes.results || [],
      retakeComparisons: comparisonsRes.results || [],
      targetCgpa: goalRes ? goalRes.target_cgpa : 3.5,
      profile: profileRes || {
        name: "",
        student_id: "",
        department: "CSE",
        current_week: 1,
        total_weeks: 14,
        prior_credits: 0,
        prior_cgpa: 0.0,
      },
    });
  })

  // 2. Save / Update User Profile & Baseline
  .post("/profile", async (c) => {
    await initCgpaTables(c.env.DB);

    try {
      const body = await c.req.json<Record<string, unknown>>();

      let current: Record<string, unknown> | null = null;
      try {
        current = await c.env.DB.prepare(
          "SELECT name, student_id, department, current_week, total_weeks, prior_credits, prior_cgpa FROM cgpa_user_profile WHERE id = ?",
        )
          .bind("default_user")
          .first<Record<string, unknown>>();
      } catch {}

      const name = body.name !== undefined ? String(body.name) : String(current?.name || "");
      const studentId =
        body.studentId !== undefined ? String(body.studentId) : String(current?.student_id || "");
      const department =
        body.department !== undefined
          ? String(body.department).trim().toUpperCase()
          : String(current?.department || "CSE");
      const currentWeek =
        body.currentWeek !== undefined ? Number(body.currentWeek) : Number(current?.current_week || 1);
      const totalWeeks =
        body.totalWeeks !== undefined ? Number(body.totalWeeks) : Number(current?.total_weeks || 14);
      const priorCredits =
        body.priorCredits !== undefined
          ? parseInt(String(body.priorCredits), 10)
          : Number(current?.prior_credits || 0);
      const priorCgpa =
        body.priorCgpa !== undefined
          ? parseFloat(String(body.priorCgpa))
          : Number(current?.prior_cgpa || 0.0);

      await c.env.DB.prepare(
        `INSERT INTO cgpa_user_profile (id, name, student_id, department, current_week, total_weeks, prior_credits, prior_cgpa)
         VALUES ('default_user', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           student_id = excluded.student_id,
           department = excluded.department,
           current_week = excluded.current_week,
           total_weeks = excluded.total_weeks,
           prior_credits = excluded.prior_credits,
           prior_cgpa = excluded.prior_cgpa,
           updated_at = CURRENT_TIMESTAMP`,
      )
        .bind(
          name,
          studentId,
          department,
          currentWeek,
          totalWeeks,
          Number.isNaN(priorCredits) ? 0 : priorCredits,
          Number.isNaN(priorCgpa) ? 0.0 : priorCgpa,
        )
        .run();

      return c.json({ success: true });
    } catch (err: unknown) {
      console.error("Profile API Error:", err);
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ success: false, error: message }, 500);
    }
  })

  // 3. Add attempt
  .post("/attempt", async (c) => {
    await initCgpaTables(c.env.DB);
    const body = await c.req.json<{
      courseCode: string;
      courseTitle: string;
      term: string;
      grade: string;
      gradePoint: number;
      credits: number;
      faculty: string;
      retakeStatus: string;
    }>();
    const id = crypto.randomUUID();
    await c.env.DB.prepare(
      `INSERT INTO cgpa_attempts (id, course_code, course_title, term, grade, grade_point, credits, faculty, retake_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        body.courseCode,
        body.courseTitle,
        body.term,
        body.grade,
        body.gradePoint,
        body.credits,
        body.faculty,
        body.retakeStatus,
      )
      .run();

    return c.json({ success: true, id });
  })

  // 4. Delete attempt
  .delete("/attempt/:id", async (c) => {
    const id = c.req.param("id");
    await c.env.DB.prepare("DELETE FROM cgpa_attempts WHERE id = ?").bind(id).run();
    return c.json({ success: true });
  })

  // 5. Enroll in course
  .post("/enroll", async (c) => {
    await initCgpaTables(c.env.DB);
    const body = await c.req.json<{
      code: string;
      title: string;
      credits: number;
      section: number;
      faculty: string;
      schedule: string;
      room: string;
      term?: string;
    }>();
    const id = crypto.randomUUID();
    await c.env.DB.prepare(
      `INSERT INTO cgpa_enrolled_courses (id, code, title, credits, section, faculty, schedule, room, term)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        body.code,
        body.title,
        body.credits,
        body.section,
        body.faculty,
        body.schedule,
        body.room,
        body.term || "Fall 2026",
      )
      .run();

    return c.json({ success: true, id });
  })

  // 6. Drop course
  .delete("/enroll/:id", async (c) => {
    const id = c.req.param("id");
    await c.env.DB.prepare("DELETE FROM cgpa_enrolled_courses WHERE id = ?").bind(id).run();
    return c.json({ success: true });
  })

  // 7. Update target CGPA
  .post("/target", async (c) => {
    await initCgpaTables(c.env.DB);
    const { targetCgpa } = await c.req.json<{ targetCgpa: number }>();
    await c.env.DB.prepare(
      `INSERT INTO cgpa_user_goals (id, target_cgpa) VALUES ('default_user', ?)
       ON CONFLICT(id) DO UPDATE SET target_cgpa = excluded.target_cgpa, updated_at = CURRENT_TIMESTAMP`,
    )
      .bind(targetCgpa)
      .run();

    return c.json({ success: true });
  })

  // 8. Save Retake vs. New Course Comparison (Zod validated -> retake_comparisons table)
  .post("/retake-comparison", async (c) => {
    await initCgpaTables(c.env.DB);
    const rawBody = await c.req.json();
    const parsed = retakeComparisonSchema.safeParse(rawBody);

    if (!parsed.success) {
      return c.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid comparison input" },
        400,
      );
    }

    const d = parsed.data;
    const id = crypto.randomUUID();

    await c.env.DB.prepare(
      `INSERT INTO retake_comparisons (
         id, retake_course_code, retake_credits, retake_current_grade, retake_current_gp,
         retake_target_grade, retake_target_gp, new_course_code, new_credits,
         new_expected_grade, new_expected_gp, retake_gain, new_course_gain, winner
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        d.retakeCourseCode.toUpperCase(),
        d.retakeCredits,
        d.retakeCurrentGrade,
        d.retakeCurrentGp,
        d.retakeTargetGrade,
        d.retakeTargetGp,
        d.newCourseCode.toUpperCase(),
        d.newCredits,
        d.newExpectedGrade,
        d.newExpectedGp,
        Number(d.retakeGain.toFixed(4)),
        Number(d.newCourseGain.toFixed(4)),
        d.winner,
      )
      .run();

    return c.json({ success: true, id });
  })

  // 9. Delete Saved Comparison
  .delete("/retake-comparison/:id", async (c) => {
    const id = c.req.param("id");
    await c.env.DB.prepare("DELETE FROM retake_comparisons WHERE id = ?").bind(id).run();
    return c.json({ success: true });
  });
