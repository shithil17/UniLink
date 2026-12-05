/**
 * BACKEND / IDENTITY: who is calling the rides API?
 *
 * There is no login in this phase. The client sends the active student profile's id in the
 * `X-Ride-User` header (see src/client/features/rides/api.ts) and every handler acts as that student.
 * When real auth arrives, replace ONLY this middleware: read the session user instead of the header,
 * and nothing else in the rides module has to change.
 */
import { createMiddleware } from "hono/factory";
import { createRidesRepo, RideError, type RidesRepo } from "../../repos/rides";

export const RIDE_USER_HEADER = "x-ride-user";

export type RideEnv = {
  Bindings: Env;
  Variables: { userId: number; repo: RidesRepo };
};

export const withRideUser = createMiddleware<RideEnv>(async (c, next) => {
  const repo = createRidesRepo(c.env.DB);
  c.set("repo", repo);
  const id = Number(c.req.header(RIDE_USER_HEADER));
  if (!Number.isInteger(id) || id <= 0)
    throw new RideError("no_profile", 403, "Pick a student profile first.");
  if (!(await repo.getProfile(id))) throw new RideError("no_profile", 403, "That student profile does not exist.");
  c.set("userId", id);
  await next();
});
