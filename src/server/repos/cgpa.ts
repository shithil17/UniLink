import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import type { RetakeComparisonInput } from "../../shared/schemas/cgpa";

export interface CgpaAttemptRecord {
  id: string;
  user_id: string;
  course_code: string;
  course_title: string;
  term: string;
  grade: string;
  grade_point: number;
  credits: number;
  faculty: string;
  retake_status: string;
  created_at: string;
}

export interface CgpaEnrolledCourseRecord {
  id: string;
  user_id: string;
  code: string;
  title: string;
  credits: number;
  section: number;
  faculty: string;
  schedule: string;
  room: string;
  term: string;
  created_at: string;
}

export interface CgpaProfileState {
  prior_credits: number;
  prior_cgpa: number;
}

export interface RetakeComparisonRecord {
  id: string;
  user_id: string;
  retake_course_code: string;
  retake_credits: number;
  retake_current_grade: string;
  retake_current_gp: number;
  retake_target_grade: string;
  retake_target_gp: number;
  new_course_code: string;
  new_credits: number;
  new_expected_grade: string;
  new_expected_gp: number;
  retake_gain: number;
  new_course_gain: number;
  winner: "Retake" | "New Course" | "Tie";
  created_at: string;
}

export interface CreateCgpaAttemptInput {
  courseCode: string;
  courseTitle: string;
  term: string;
  grade: string;
  gradePoint: number;
  credits: number;
  faculty: string;
  retakeStatus: string;
}

export interface EnrollCgpaCourseInput {
  code: string;
  title: string;
  credits: number;
  section: number;
  faculty: string;
  schedule: string;
  room: string;
  term: string;
}

function ownerKey(userId: number): string {
  return String(userId);
}

/**
 * সব ডেটা `userId` (`String(ownerId)`) দিয়ে বাধ্যতামূলকভাবে ফিল্টার করা হয়েছে,
 * যাতে কোনো ইউজারের ডেটা অন্য ইউজার না দেখে বা বদলাতে না পারে।
 */
export function cgpaRepo(db: Db, ownerId: number) {
  const uid = ownerKey(ownerId);

  return {
    async getTargetCgpa(): Promise<number | null> {
      const row = await db.get<{ target_cgpa: number }>(
        sql`SELECT target_cgpa FROM cgpa_user_goals WHERE id = ${uid} AND user_id = ${uid} LIMIT 1`,
      );
      return row ? Number(row.target_cgpa) : null;
    },

    async setTargetCgpa(targetCgpa: number): Promise<number> {
      const clean = Math.round(targetCgpa * 100) / 100;
      await db.run(
        sql`INSERT INTO cgpa_user_goals (id, user_id, target_cgpa, updated_at)
            VALUES (${uid}, ${uid}, ${clean}, CURRENT_TIMESTAMP)
            ON CONFLICT(id) DO UPDATE SET
              user_id = ${uid},
              target_cgpa = excluded.target_cgpa,
              updated_at = CURRENT_TIMESTAMP`,
      );
      return clean;
    },

    async getProfile(): Promise<CgpaProfileState> {
      const row = await db.get<{ prior_credits: number; prior_cgpa: number }>(
        sql`SELECT prior_credits, prior_cgpa FROM cgpa_user_profile WHERE id = ${uid} OR user_id = ${uid} LIMIT 1`,
      );
      return {
        prior_credits: Number(row?.prior_credits ?? 0),
        prior_cgpa: Number(row?.prior_cgpa ?? 0),
      };
    },

    async upsertProfile(priorCredits: number, priorCgpa: number): Promise<CgpaProfileState> {
      const cleanCredits = Math.max(0, Math.round(priorCredits));
      const cleanCgpa = Math.max(0, Math.min(4, Number(priorCgpa.toFixed(2))));
      await db.run(
        sql`INSERT INTO cgpa_user_profile (id, user_id, prior_credits, prior_cgpa, updated_at)
            VALUES (${uid}, ${uid}, ${cleanCredits}, ${cleanCgpa}, CURRENT_TIMESTAMP)
            ON CONFLICT(id) DO UPDATE SET
              user_id = ${uid},
              prior_credits = excluded.prior_credits,
              prior_cgpa = excluded.prior_cgpa,
              updated_at = CURRENT_TIMESTAMP`,
      );
      return { prior_credits: cleanCredits, prior_cgpa: cleanCgpa };
    },

    async listAttempts(): Promise<CgpaAttemptRecord[]> {
      const rows = await db.all<CgpaAttemptRecord>(
        sql`SELECT id, user_id, course_code, course_title, term, grade, grade_point, credits, faculty, retake_status, created_at
            FROM cgpa_attempts
            WHERE user_id = ${uid}
            ORDER BY rowid DESC`,
      );
      return rows;
    },

    async createAttempt(input: CreateCgpaAttemptInput): Promise<CgpaAttemptRecord> {
      const id = `${uid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const createdAt = new Date().toISOString();
      await db.run(
        sql`INSERT INTO cgpa_attempts
              (id, user_id, course_code, course_title, term, grade, grade_point, credits, faculty, retake_status, created_at)
            VALUES
              (${id}, ${uid}, ${input.courseCode}, ${input.courseTitle}, ${input.term}, ${input.grade}, ${input.gradePoint}, ${input.credits}, ${input.faculty}, ${input.retakeStatus}, ${createdAt})`,
      );
      return {
        id,
        user_id: uid,
        course_code: input.courseCode,
        course_title: input.courseTitle,
        term: input.term,
        grade: input.grade,
        grade_point: input.gradePoint,
        credits: input.credits,
        faculty: input.faculty,
        retake_status: input.retakeStatus,
        created_at: createdAt,
      };
    },

    async deleteAttempt(id: string): Promise<boolean> {
      const res = await db.run(
        sql`DELETE FROM cgpa_attempts WHERE id = ${id} AND user_id = ${uid}`,
      );
      return Number((res as { meta?: { changes?: number } })?.meta?.changes ?? 0) > 0;
    },

    async listEnrolledCourses(): Promise<CgpaEnrolledCourseRecord[]> {
      return db.all<CgpaEnrolledCourseRecord>(
        sql`SELECT id, user_id, code, title, credits, section, faculty, schedule, room, term, created_at
            FROM cgpa_enrolled_courses
            WHERE user_id = ${uid}
            ORDER BY rowid DESC`,
      );
    },

    async enrollCourse(input: EnrollCgpaCourseInput): Promise<CgpaEnrolledCourseRecord> {
      const id = `${uid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const createdAt = new Date().toISOString();
      await db.run(
        sql`INSERT INTO cgpa_enrolled_courses
              (id, user_id, code, title, credits, section, faculty, schedule, room, term, created_at)
            VALUES
              (${id}, ${uid}, ${input.code}, ${input.title}, ${input.credits}, ${input.section}, ${input.faculty}, ${input.schedule}, ${input.room}, ${input.term}, ${createdAt})`,
      );
      return {
        id,
        user_id: uid,
        code: input.code,
        title: input.title,
        credits: input.credits,
        section: input.section,
        faculty: input.faculty,
        schedule: input.schedule,
        room: input.room,
        term: input.term,
        created_at: createdAt,
      };
    },

    async dropEnrolledCourse(id: string): Promise<boolean> {
      const res = await db.run(
        sql`DELETE FROM cgpa_enrolled_courses WHERE id = ${id} AND user_id = ${uid}`,
      );
      return Number((res as { meta?: { changes?: number } })?.meta?.changes ?? 0) > 0;
    },

    async listRetakeComparisons(): Promise<RetakeComparisonRecord[]> {
      return db.all<RetakeComparisonRecord>(
        sql`SELECT id, user_id, retake_course_code, retake_credits, retake_current_grade, retake_current_gp,
                   retake_target_grade, retake_target_gp, new_course_code, new_credits, new_expected_grade,
                   new_expected_gp, retake_gain, new_course_gain, winner, created_at
            FROM retake_comparisons
            WHERE user_id = ${uid}
            ORDER BY rowid DESC`,
      );
    },

    async createRetakeComparison(
      input: RetakeComparisonInput & {
        retakeCurrentGp: number;
        retakeTargetGp: number;
        newExpectedGp: number;
        retakeGain: number;
        newCourseGain: number;
        winner: "Retake" | "New Course" | "Tie";
      },
    ): Promise<RetakeComparisonRecord> {
      const id = `${uid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const createdAt = new Date().toISOString();
      await db.run(
        sql`INSERT INTO retake_comparisons
              (id, user_id, retake_course_code, retake_credits, retake_current_grade, retake_current_gp,
               retake_target_grade, retake_target_gp, new_course_code, new_credits, new_expected_grade,
               new_expected_gp, retake_gain, new_course_gain, winner, created_at)
            VALUES
              (${id}, ${uid}, ${input.retakeCourseCode}, ${input.retakeCredits}, ${input.retakeCurrentGrade},
               ${input.retakeCurrentGp}, ${input.retakeTargetGrade}, ${input.retakeTargetGp}, ${input.newCourseCode},
               ${input.newCredits}, ${input.newExpectedGrade}, ${input.newExpectedGp}, ${input.retakeGain},
               ${input.newCourseGain}, ${input.winner}, ${createdAt})`,
      );
      return {
        id,
        user_id: uid,
        retake_course_code: input.retakeCourseCode,
        retake_credits: input.retakeCredits,
        retake_current_grade: input.retakeCurrentGrade,
        retake_current_gp: input.retakeCurrentGp,
        retake_target_grade: input.retakeTargetGrade,
        retake_target_gp: input.retakeTargetGp,
        new_course_code: input.newCourseCode,
        new_credits: input.newCredits,
        new_expected_grade: input.newExpectedGrade,
        new_expected_gp: input.newExpectedGp,
        retake_gain: input.retakeGain,
        new_course_gain: input.newCourseGain,
        winner: input.winner,
        created_at: createdAt,
      };
    },

    async deleteRetakeComparison(id: string): Promise<boolean> {
      const res = await db.run(
        sql`DELETE FROM retake_comparisons WHERE id = ${id} AND user_id = ${uid}`,
      );
      return Number((res as { meta?: { changes?: number } })?.meta?.changes ?? 0) > 0;
    },
  };
}
