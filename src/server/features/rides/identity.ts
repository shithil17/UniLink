import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createMiddleware } from "hono/factory";
import { rideUsers } from "../../db/schema";
import type { SessionUser } from "../../middleware/types";
import { createRidesRepo, RideError, type RidesRepo } from "../../repos/rides";

export const RIDE_USER_HEADER = "x-ride-user";

export type RideEnv = {
  Bindings: Env;
  Variables: { user: SessionUser | null; userId: number; repo: RidesRepo };
};

export async function ensureRideUser(d1: D1Database, sessionUser: SessionUser) {
  const db = drizzle(d1);
  const studentKey = `UL-${sessionUser.id}`;

  const existing = await db
    .select()
    .from(rideUsers)
    .where(eq(rideUsers.studentId, studentKey))
    .get();
  if (existing) return existing;

  await db
    .insert(rideUsers)
    .values({
      name: sessionUser.username,
      studentId: studentKey,
      email: `${sessionUser.username}@unilink.local`,
      phone: "Not set",
      createdAt: Date.now(),
    })
    .onConflictDoNothing();

  const created = await db
    .select()
    .from(rideUsers)
    .where(eq(rideUsers.studentId, studentKey))
    .get();
  if (!created) throw new RideError("no_profile", 403, "Could not create ride profile.");
  return created;
}

export const withRideUser = createMiddleware<RideEnv>(async (c, next) => {
  const sessionUser = c.var.user;
  if (!sessionUser) throw new RideError("unauthorized", 403, "Sign in to use Rides.");

  const repo = createRidesRepo(c.env.DB);
  const profile = await ensureRideUser(c.env.DB, sessionUser);

  c.set("repo", repo);
  c.set("userId", profile.id);
  await next();
});
