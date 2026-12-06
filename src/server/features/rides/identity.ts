import { createMiddleware } from "hono/factory";
import type { SessionUser } from "../../middleware/types";
import { createRidesRepo, RideError, type RidesRepo } from "../../repos/rides";

export type RideEnv = {
  Bindings: Env;
  Variables: { user: SessionUser | null; userId: number; repo: RidesRepo };
};

export const withRideUser = createMiddleware<RideEnv>(async (c, next) => {
  const sessionUser = c.var.user;
  if (!sessionUser) throw new RideError("unauthorized", 403, "Sign in to use Rides.");

  const repo = createRidesRepo(c.env.DB);
  const profile = await repo.ensureProfile(sessionUser);

  c.set("repo", repo);
  c.set("userId", profile.id);
  await next();
});
