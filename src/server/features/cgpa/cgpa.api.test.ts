import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { app } from "../../app";
import { limits } from "../../limits";
import { FakeGeminiClient } from "../../adapters/gemini";
import { getDb } from "../../db/client";
import { SESSION_COOKIE, sessionLoader } from "../../middleware/session";
import type { AppEnv } from "../../middleware/types";
import { createTestSession, createTestUser } from "../../test/factories";
import { createCgpaRoutes } from "./routes";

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

const appWithCoach = (model: FakeGeminiClient) =>
  new Hono<AppEnv>()
    .basePath("/api")
    .use(sessionLoader)
    .route(
      "/cgpa",
      createCgpaRoutes(() => model),
    );

async function askCoach(api: Hono<AppEnv>, token: string, question: string, apiKey = "test-key") {
  return api.request(
    "/api/cgpa/coach",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify({ question, lang: "en-US", term: "Fall 2026" }),
    },
    { ...env, GEMINI_API_KEY: apiKey },
  );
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

  it("rate-limits CGPA target writes before saving", async () => {
    const { user, token } = await signedIn();
    const { limit, windowMs } = limits.targetWrites;
    const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
    await env.DB.prepare("INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, ?)")
      .bind(`cgpa-target:user:${user.id}`, windowStart, limit)
      .run();

    expect((await call("POST", "/api/cgpa/target", token, { targetCgpa: 3.5 })).status).toBe(429);
    expect((await dashboard(token)).targetCgpa).toBeNull();
  });

  it("falls back to rules for invalid model output and redacts private identifiers", async () => {
    const { user, token } = await signedIn();
    const model = new FakeGeminiClient(async () => JSON.stringify({ intent: "untrusted" }));
    const question = `What is my CGPA? My username is ${user.username}, student ID 22-1-1234-0-42.`;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const response = await askCoach(appWithCoach(model), token, question);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        reply: "Your CGPA is 0.00 over 0 credits. Target: 3.50",
      });
      expect(model.requests.map((request) => request.question)).toEqual([
        `What is my CGPA? My username is [redacted], student ID [redacted].`,
      ]);
      expect(warning).toHaveBeenCalledWith(
        "Gemini could not read the question, using the built-in reader",
        expect.any(Error),
      );
    } finally {
      warning.mockRestore();
    }
  });

  it("parses a fenced Gemini intent with any label and surrounding whitespace", async () => {
    const { token } = await signedIn();
    const model = new FakeGeminiClient(
      async () => ` \`\`\` UNKNOWN \t\r\n${JSON.stringify({ intent: "rules" })}\r\n \t\`\`\` `,
    );

    const response = await askCoach(appWithCoach(model), token, "How do retakes work?");
    const body = (await response.json()) as { reply: string };

    expect(response.status).toBe(200);
    expect(body.reply).toContain("You can retake a course when your grade is B or lower.");
  });

  it("uses the built-in answer when no Gemini key is configured", async () => {
    const { token } = await signedIn();
    const model = new FakeGeminiClient(async () => JSON.stringify({ intent: "overview" }));
    const response = await askCoach(appWithCoach(model), token, "What is my CGPA?", "");


    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      reply: "Your CGPA is 0.00 over 0 credits. Target: 3.50",
    });
    expect(model.requests).toEqual([]);
  });

  it("builds the displayed answer from the validated intent, not model prose", async () => {
    const { token } = await signedIn();
    const model = new FakeGeminiClient(async () =>
      JSON.stringify({ intent: "overview", reply: "untrusted model answer" }),
    );

    const response = await askCoach(appWithCoach(model), token, "What is my CGPA?");
    const body = (await response.json()) as { reply: string };

    expect(response.status).toBe(200);
    expect(body.reply).toBe("Your CGPA is 0.00 over 0 credits. Target: 3.50");
    expect(body.reply).not.toContain("untrusted model answer");
  });

  it("uses only model course codes found in the user's records", async () => {
    const { token } = await signedIn();
    await call("POST", "/api/cgpa/attempt", token, attempt);
    const model = new FakeGeminiClient(async () =>
      JSON.stringify({
        intent: "compare",
        courses: [{ code: "CSE115" }, { code: "BAD123" }],
      }),
    );

    const response = await askCoach(appWithCoach(model), token, "Compare CSE115 and BAD123");
    const body = (await response.json()) as { reply: string };

    expect(response.status).toBe(200);
    expect(body.reply).toContain("CSE115 retake with A");
    expect(body.reply).not.toContain("BAD123");
  });

  it("does not call the coach model after its per-user limit is reached", async () => {
    const { user, token } = await signedIn();
    const { limit, windowMs } = limits.coach;
    const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
    await env.DB.prepare("INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, ?)")
      .bind(`cgpa-coach:user:${user.id}`, windowStart, limit)
      .run();
    const model = new FakeGeminiClient(async () => JSON.stringify({ intent: "overview" }));

    expect((await askCoach(appWithCoach(model), token, "What is my CGPA?")).status).toBe(429);
    expect(model.requests).toEqual([]);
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
