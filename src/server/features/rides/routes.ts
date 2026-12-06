/**
 * BACKEND / HTTP: Rides & Bus API, mounted at /api/rides (see src/server/app.ts).
 * Handlers only validate input (shared Zod schemas) and call the repo; SQL is in repos/rides.ts.
 * Every route acts as the student named in the X-Ride-User header (see identity.ts).
 */
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";
import { rideUsers } from "../../db/schema";
import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";
import {
  createBidInput,
  createOfferInput,
  createRequestInput,
  rateTripInput,
  rideType,
  sendMessageInput,
  tripStatusInput,
  updateVehicleInput,
} from "../../../shared/schemas/rides";
import { RideError } from "../../repos/rides";
import { withRideUser, type RideEnv } from "./identity";

/** Validation failures use the same { error, message } shape as every other API error. */
const invalid = (
  result: { success: boolean; error?: { issues: readonly { message: string }[] } },
  c: Context,
) => {
  if (!result.success)
    return c.json(
      {
        error: "invalid",
        message: result.error?.issues[0]?.message ?? "Check the form and try again.",
      },
      400,
    );
};

function idParam(raw: string | undefined) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new RideError("bad_id", 400, "Invalid id.");
  return n;
}

export const ridesRoutes = new Hono<RideEnv>()
  .onError((err, c) => {
    if (err instanceof RideError)
      return c.json({ error: err.code, message: err.message }, err.status);
    console.error("rides api error", err);
    return c.json({ error: "server_error", message: "Something went wrong. Try again." }, 500);
  })

  // Profile switcher list needs no identity: it is how you pick one.
  .use("*", withRideUser)

  .get("/users", async (c) => {
    const me = await c.var.repo.getProfile(c.var.userId);
    return c.json(me ? [me] : []);
  })
  // ---------------------------------------------------------------- me
  .get("/me", async (c) => c.json(await c.var.repo.getProfile(c.var.userId)))
  .patch(
    "/me/phone",
    zValidator(
      "json",
      z.object({ phone: z.string().trim().min(6, "Enter a valid phone number.").max(20) }),
      invalid,
    ),
    async (c) => {
      const { phone } = c.req.valid("json");
      await drizzle(c.env.DB)
        .update(rideUsers)
        .set({ phone })
        .where(eq(rideUsers.id, c.var.userId));
      return c.json(await c.var.repo.getProfile(c.var.userId));
    },
  )
  .patch("/me/vehicle", zValidator("json", updateVehicleInput, invalid), async (c) =>
    c.json(await c.var.repo.updateVehicle(c.var.userId, c.req.valid("json"))),
  )

  // ---------------------------------------------------------------- passenger: requests
  .post("/requests", zValidator("json", createRequestInput, invalid), async (c) => {
    const id = await c.var.repo.createRequest(c.var.userId, c.req.valid("json"), Date.now());
    return c.json({ ok: true, id }, 201);
  })
  .get("/requests/mine", async (c) =>
    c.json(await c.var.repo.myOpenRequest(c.var.userId, Date.now())),
  )
  .post("/requests/:id/cancel", async (c) => {
    await c.var.repo.cancelRequest(idParam(c.req.param("id")), c.var.userId, Date.now());
    return c.json({ ok: true });
  })

  // ---------------------------------------------------------------- driver: feed, accept, bid
  .get("/requests/open", async (c) => {
    const parsed = rideType.safeParse(c.req.query("type"));
    return c.json(
      await c.var.repo.openRequestsForDriver(
        c.var.userId,
        Date.now(),
        parsed.success ? parsed.data : undefined,
      ),
    );
  })
  .post("/requests/:id/accept", async (c) => {
    const rideId = await c.var.repo.acceptRequestAsDriver(
      idParam(c.req.param("id")),
      c.var.userId,
      Date.now(),
    );
    return c.json({ ok: true, rideId });
  })
  .post("/requests/:id/bids", zValidator("json", createBidInput, invalid), async (c) => {
    const id = await c.var.repo.placeBid(
      idParam(c.req.param("id")),
      c.var.userId,
      c.req.valid("json"),
      Date.now(),
    );
    return c.json({ ok: true, id }, 201);
  })
  .get("/bids/mine", async (c) => c.json(await c.var.repo.myBids(c.var.userId, Date.now())))

  // ---------------------------------------------------------------- passenger: answer a bid
  .post("/bids/:id/accept", async (c) => {
    const rideId = await c.var.repo.acceptBid(idParam(c.req.param("id")), c.var.userId, Date.now());
    return c.json({ ok: true, rideId });
  })
  .post("/bids/:id/decline", async (c) => {
    await c.var.repo.declineBid(idParam(c.req.param("id")), c.var.userId, Date.now());
    return c.json({ ok: true });
  })

  // ---------------------------------------------------------------- offers (seat sharing)
  .get("/offers", async (c) =>
    c.json(await c.var.repo.listOffers(c.var.userId, Date.now(), c.req.query("mine") === "1")),
  )
  .post("/offers", zValidator("json", createOfferInput, invalid), async (c) => {
    const id = await c.var.repo.createOffer(c.var.userId, c.req.valid("json"), Date.now());
    return c.json({ ok: true, id }, 201);
  })
  .post("/offers/:id/cancel", async (c) => {
    await c.var.repo.cancelOffer(idParam(c.req.param("id")), c.var.userId);
    return c.json({ ok: true });
  })
  .post("/offers/:id/book", async (c) => {
    const rideId = await c.var.repo.bookSeat(idParam(c.req.param("id")), c.var.userId, Date.now());
    return c.json({ ok: true, rideId });
  })

  // ---------------------------------------------------------------- confirmed trips + chat
  .get("/trips/current", async (c) =>
    c.json(await c.var.repo.currentTrips(c.var.userId, Date.now())),
  )
  .get("/trips/:id", async (c) =>
    c.json(await c.var.repo.getTrip(idParam(c.req.param("id")), c.var.userId)),
  )
  .post("/trips/:id/status", zValidator("json", tripStatusInput, invalid), async (c) => {
    await c.var.repo.advanceTrip(
      idParam(c.req.param("id")),
      c.var.userId,
      c.req.valid("json").status,
      Date.now(),
    );
    return c.json({ ok: true });
  })
  .post("/trips/:id/rate", zValidator("json", rateTripInput, invalid), async (c) => {
    await c.var.repo.rateTrip(idParam(c.req.param("id")), c.var.userId, c.req.valid("json").rating);
    return c.json({ ok: true });
  })
  .get("/trips/:id/messages", async (c) => {
    const after = Number(c.req.query("after") ?? 0);
    return c.json(
      await c.var.repo.listMessages(
        idParam(c.req.param("id")),
        c.var.userId,
        Number.isFinite(after) ? after : 0,
      ),
    );
  })
  .post("/trips/:id/messages", zValidator("json", sendMessageInput, invalid), async (c) => {
    const msg = await c.var.repo.sendMessage(
      idParam(c.req.param("id")),
      c.var.userId,
      c.req.valid("json").body,
      Date.now(),
    );
    return c.json(msg, 201);
  });
