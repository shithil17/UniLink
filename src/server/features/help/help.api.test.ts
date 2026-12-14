import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { helpContact } from "../../../shared/schemas/help";
import { app } from "../../app";
import { getDb } from "../../db/client";
import { SESSION_COOKIE } from "../../middleware/session";
import { createTestSession, createTestUser } from "../../test/factories";

async function token() {
  const db = getDb(env.DB);
  const user = await createTestUser(db, { role: "student" });
  return createTestSession(db, user.id);
}

const get = (cookie: string | null, adminEmail?: string) =>
  app.request(
    "/api/help/contact",
    { headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {} },
    { ...env, ADMIN_CONTACT_EMAIL: adminEmail },
  );

describe("GET /api/help/contact", () => {
  it("gives a signed-in student the trimmed admin email", async () => {
    const res = await get(await token(), "  admins@example.com ");
    expect(res.status).toBe(200);
    expect(helpContact.parse(await res.json())).toEqual({ email: "admins@example.com" });
  });

  it("returns null when no admin email is set", async () => {
    for (const unset of [undefined, "", "   "]) {
      const res = await get(await token(), unset);
      expect(helpContact.parse(await res.json())).toEqual({ email: null });
    }
  });

  it("refuses a signed-out visitor", async () => {
    const res = await get(null, "admins@example.com");
    expect(res.status).toBe(401);
  });
});
