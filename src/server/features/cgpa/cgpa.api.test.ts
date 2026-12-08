import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { app } from "../../app";
import { getDb } from "../../db/client";
import { SESSION_COOKIE } from "../../middleware/session";
import { createTestSession, createTestUser } from "../../test/factories";

const db = () => getDb(env.DB);

async function call(method: string, path: string, token: string | null, body?: unknown) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.cookie = `${SESSION_COOKIE}=${token}`;
  return app.request(
    path,
    { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
    env,
  );
}

async function signedIn() {
  const user = await createTestUser(db(), { role: "student" });
  return { user, token: await createTestSession(db(), user.id) };
}

const attempt = {
  courseCode: "CSE115",
  courseTitle: "Programming Language I",
  term: "Fall 2026",
  grade: "B",
  gradePoint: 3,
  credits: 3,
  faculty: "",
  retakeStatus: "Eligible",
};

const dashboard = async (token: string) =>
  (await (await call("GET", "/api/cgpa/dashboard-data", token)).json()) as {
    targetCgpa: number | null;
    profile: { prior_credits: number; prior_cgpa: number };
    attempts: { id: string }[];
  };

beforeEach(async () => {
  for (const table of [
    "cgpa_attempts",
    "cgpa_enrolled_courses",
    "cgpa_user_goals",
    "cgpa_user_profile",
    "retake_comparisons",
    "sessions",
    "users",
    "rate_limits",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
});

describe("/api/cgpa", () => {
  it("rejects unauthenticated requests", async () => {
    expect((await call("GET", "/api/cgpa/dashboard-data", null)).status).toBe(401);
    expect((await call("POST", "/api/cgpa/target", null, { targetCgpa: 3.5 })).status).toBe(401);
  });

  it("keeps the CGPA page target apart from the planner target", async () => {
    const { token } = await signedIn();
    const plannerTarget = async () =>
      (await (await call("GET", "/api/attempts/target", token)).json()) as {
        targetCgpa: number | null;
      };

    expect((await call("POST", "/api/cgpa/target", token, { targetCgpa: 3.2 })).status).toBe(200);
    expect((await dashboard(token)).targetCgpa).toBe(3.2);
    expect((await plannerTarget()).targetCgpa).toBeNull();

    expect((await call("PUT", "/api/attempts/target", token, { targetCgpa: 3.9 })).status).toBe(
      200,
    );
    expect((await plannerTarget()).targetCgpa).toBe(3.9);
    expect((await dashboard(token)).targetCgpa).toBe(3.2);

    expect((await call("POST", "/api/cgpa/target", token, { targetCgpa: 3.6 })).status).toBe(200);
    expect((await plannerTarget()).targetCgpa).toBe(3.9);
    expect((await dashboard(token)).targetCgpa).toBe(3.6);
  });

  it("refuses a target outside 2 to 4", async () => {
    const { token } = await signedIn();
    for (const targetCgpa of [1.99, 4.01, "3.5"]) {
      expect((await call("POST", "/api/cgpa/target", token, { targetCgpa })).status).toBe(400);
    }
    expect((await dashboard(token)).targetCgpa).toBeNull();
  });

  it("never shows one user's target, profile or attempts to another, and never lets them delete", async () => {
    const a = await signedIn();
    const b = await signedIn();

    await call("POST", "/api/cgpa/target", a.token, { targetCgpa: 3.8 });
    await call("POST", "/api/cgpa/profile", a.token, { priorCredits: 30, priorCgpa: 3.1 });
    const created = await call("POST", "/api/cgpa/attempt", a.token, attempt);
    expect(created.status).toBe(201);
    const { attempt: row } = (await created.json()) as { attempt: { id: string } };

    const seenByA = await dashboard(a.token);
    expect(seenByA.targetCgpa).toBe(3.8);
    expect(seenByA.profile).toEqual({ prior_credits: 30, prior_cgpa: 3.1 });
    expect(seenByA.attempts.map((x) => x.id)).toEqual([row.id]);

    const seenByB = await dashboard(b.token);
    expect(seenByB.targetCgpa).toBeNull();
    expect(seenByB.profile).toEqual({ prior_credits: 0, prior_cgpa: 0 });
    expect(seenByB.attempts).toEqual([]);

    expect((await call("DELETE", `/api/cgpa/attempt/${row.id}`, b.token)).status).toBe(404);
    expect((await dashboard(a.token)).attempts).toHaveLength(1);

    // B writing a target never touches A's.
    await call("POST", "/api/cgpa/target", b.token, { targetCgpa: 2.5 });
    expect((await dashboard(a.token)).targetCgpa).toBe(3.8);

    expect((await call("DELETE", `/api/cgpa/attempt/${row.id}`, a.token)).status).toBe(200);
  });
});
