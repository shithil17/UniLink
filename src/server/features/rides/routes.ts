/**
 * BACKEND / HTTP: Rides & Bus API, mounted at /api/rides (see src/server/app.ts).
 * Handlers only validate input (shared Zod schemas) and call the repo; SQL is in repos/rides.ts.
 * Every route acts as the signed-in student (session cookie -> ride profile, see identity.ts).
 */
import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";
import { getDb } from "../../db/client";
import { rideLimits } from "../../limits";
import { rateLimit } from "../../middleware/rateLimit";
import {
  createBidInput,
  createOfferInput,
  createRequestInput,
  rateTripInput,
  rideType,
  sendMessageInput,
  tripStatusInput,
  updateAutoPilotStatusInput,
  updatePhoneInput,
  updateVehicleInput,
} from "../../../shared/schemas/rides";
import {
  autoPilotRole,
  createAutoPilotBody,
  previewAutoPilotBody,
} from "../../../shared/schemas/autopilot";
import { RideError } from "../../repos/rides";
import { buildDraft, toBase64 } from "./autopilotAi";
import {
  afterAutoMatchFailed,
  announceAutoMatch,
  createRuleFromDraft,
  listAutoPilotRules,
  maybeSweep,
  runDriverRules,
  runPassengerRules,
  updateAutoPilotRuleStatus,
} from "./autopilotService";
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

/** Max recording size for a voice command (about 20 s of webm/mp4 audio is well under this). */
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;

/** Counts one hit and throws a 429 RideError when `key` is over `limit` in the window. */
async function limitOrThrow(c: Context<RideEnv>, key: string, limit: number, windowMs: number) {
  const r = await rateLimit(getDb(c.env.DB), key, limit, windowMs);
  if (!r.allowed) {
    c.header("Retry-After", String(Math.ceil(r.retryAfterMs / 1000)));
    throw new RideError("rate_limited", 429, "Onek beshi try korcho. Ektu pore abar chesta koro.");
  }
}

/** Run work after the response is sent (Workers: waitUntil). Never lets a failure reach the person. */
function background(c: Context, work: Promise<unknown>) {
  const safe = work.catch((err: unknown) =>
    console.error("background task failed:", err instanceof Error ? err.message : err),
  );
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    // No ExecutionContext (tests): the promise still runs.
  }
}

export const ridesRoutes = new Hono<RideEnv>()
  .onError((err, c) => {
    if (err instanceof RideError)
      return c.json({ error: err.code, message: err.message }, err.status);
    // Details stay in the logs: a 500 never shows SQL or stack text to the person.
    console.error("rides api error:", err instanceof Error ? err.message : String(err));
    return c.json({ error: "server_error", message: "Something went wrong. Try again." }, 500);
  })

  .use("*", withRideUser)
  // Screens poll every few seconds, so every request also nudges Auto-Pilot and the 1-minute confirm
  // timers (throttled, runs after the response). The sweep only runs while someone uses the Rides screens.
  .use("*", async (c, next) => {
    await next();
    background(c, maybeSweep(c.env));
  })

  // ---------------------------------------------------------------- me
  .get("/me", async (c) => c.json(await c.var.repo.getProfile(c.var.userId)))
  .patch("/me/phone", zValidator("json", updatePhoneInput, invalid), async (c) =>
    c.json(await c.var.repo.updatePhone(c.var.userId, c.req.valid("json").phone)),
  )
  .patch("/me/vehicle", zValidator("json", updateVehicleInput, invalid), async (c) =>
    c.json(await c.var.repo.updateVehicle(c.var.userId, c.req.valid("json"))),
  )

  // ---------------------------------------------------------------- AI Auto-Pilot (driver + passenger)
  .get("/autopilot", async (c) => c.json(await listAutoPilotRules(c.env.DB, c.var.userId)))
  // Step 1: text or voice -> a draft to review. Nothing is saved yet.
  .post("/autopilot/preview", async (c) => {
    const now = Date.now();
    const env = c.env;
    await limitOrThrow(c, `ride-ai:${c.var.userId}`, rideLimits.autoPreviewPerHour, 60 * 60_000);
    if ((c.req.header("content-type") ?? "").includes("multipart/form-data")) {
      const form = await c.req.formData();
      const role = autoPilotRole.safeParse(form.get("role"));
      const audio = form.get("audio");
      if (!role.success)
        throw new RideError("invalid", 400, "Driver ba Passenger mode bujhte parlam.");
      if (!(audio instanceof File) || audio.size === 0) {
        throw new RideError("no_audio", 400, "Kono audio paoa jay ni. Abar record koro.");
      }
      if (audio.size > MAX_AUDIO_BYTES) {
        throw new RideError("audio_too_big", 400, "Recording onek boro. 20 second er moddhe bolo.");
      }
      const bytes = new Uint8Array(await audio.arrayBuffer());
      const mime = (audio.type || "audio/webm").split(";")[0];
      return c.json(
        await buildDraft(env, { role: role.data, audio: { base64: toBase64(bytes), mime } }, now),
      );
    }
    const parsed = previewAutoPilotBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      throw new RideError("invalid", 400, parsed.error.issues[0]?.message ?? "Command likho.");
    }
    return c.json(await buildDraft(env, parsed.data, now));
  })
  // Step 2: the person confirmed the draft -> save the rule and let the engine act on it right away.
  .post("/autopilot", zValidator("json", createAutoPilotBody, invalid), async (c) => {
    const rule = await createRuleFromDraft(
      c.env,
      c.var.userId,
      c.req.valid("json").draft,
      Date.now(),
    );
    return c.json(rule, 201);
  })
  .patch("/autopilot/:id", zValidator("json", updateAutoPilotStatusInput, invalid), async (c) => {
    const updated = await updateAutoPilotRuleStatus(
      c.env.DB,
      idParam(c.req.param("id")),
      c.var.userId,
      c.req.valid("json").status,
      Date.now(),
    );
    if (!updated)
      throw new RideError("not_found", 404, "Auto-Pilot rule paoa jay ni (ba shesh hoye geche).");
    return c.json(updated);
  })

  // ---------------------------------------------------------------- passenger: requests
  .post("/requests", zValidator("json", createRequestInput, invalid), async (c) => {
    const now = Date.now();
    const input = c.req.valid("json");
    const id = await c.var.repo.createRequest(c.var.userId, input, now);
    const autoPilot = await runDriverRules(c.env, now, { requestId: id });
    // The passenger asked for this ride a moment ago, so their side of an instant match counts as
    // confirmed; only the driver (whose Auto-Pilot acted) still has to confirm.
    if (autoPilot.rideId !== undefined)
      await c.var.repo.confirmTrip(autoPilot.rideId, c.var.userId, now).catch(() => undefined);
    return c.json({ ok: true, id, autoMatchedRideId: autoPilot.rideId ?? null }, 201);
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
    const requestId = idParam(c.req.param("id"));
    const now = Date.now();
    const id = await c.var.repo.placeBid(requestId, c.var.userId, c.req.valid("json"), now);
    // A passenger's Auto-Pilot may be waiting for exactly this bid.
    background(c, runPassengerRules(c.env, now, { requestId }));
    return c.json({ ok: true, id }, 201);
  })
  .get("/bids/mine", async (c) => c.json(await c.var.repo.myBids(c.var.userId, Date.now())))

  // ---------------------------------------------------------------- passenger: answer a bid
  .post("/bids/:id/accept", async (c) => {
    const now = Date.now();
    const rideId = await c.var.repo.acceptBid(idParam(c.req.param("id")), c.var.userId, now);
    // The bid came from the driver's Auto-Pilot: the passenger just tapped Accept (confirmed), the
    // driver may be away, so their phone gets the 1-minute confirm push.
    const trip = await c.var.repo.getTrip(rideId, c.var.userId);
    if (trip.confirmDeadline !== null) {
      await c.var.repo.confirmTrip(rideId, c.var.userId, now);
      background(
        c,
        announceAutoMatch(
          c.env,
          { id: rideId, passengerId: trip.passenger.id, driverId: trip.driver.id },
          `${trip.pickup.label} → ${trip.destination.label} · ৳${trip.agreedFareBdt}`,
        ),
      );
    }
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
    const id = idParam(c.req.param("id"));
    const now = Date.now();
    const next = c.req.valid("json").status;
    const before = next === "cancelled" ? await c.var.repo.getTrip(id, c.var.userId) : null;
    await c.var.repo.advanceTrip(id, c.var.userId, next, now);
    // Declining an Auto-Pilot match: the other person's Auto-Pilot keeps looking (ride-app style).
    if (before && before.confirmDeadline !== null && before.status === "matched") {
      const row = await c.var.repo.tripRow(id);
      const iAmPassenger = before.myRole === "passenger";
      if (row)
        background(
          c,
          afterAutoMatchFailed(c.env, row, now, {
            passengerOk: !iAmPassenger,
            driverOk: iAmPassenger,
            reason: "declined",
          }),
        );
    }
    return c.json({ ok: true });
  })
  .post("/trips/:id/confirm", async (c) =>
    c.json(await c.var.repo.confirmTrip(idParam(c.req.param("id")), c.var.userId, Date.now())),
  )
  .post("/trips/:id/rate", zValidator("json", rateTripInput, invalid), async (c) => {
    await c.var.repo.rateTrip(idParam(c.req.param("id")), c.var.userId, c.req.valid("json").rating);
    return c.json({ ok: true });
  })
  .get("/trips/:id/messages", async (c) => {
    const after = Math.trunc(Number(c.req.query("after") ?? 0));
    return c.json(
      await c.var.repo.listMessages(
        idParam(c.req.param("id")),
        c.var.userId,
        Number.isFinite(after) && after > 0 ? after : 0,
      ),
    );
  })
  .post("/trips/:id/messages", zValidator("json", sendMessageInput, invalid), async (c) => {
    await limitOrThrow(c, `ride-chat:${c.var.userId}`, rideLimits.chatPerMinute, 60_000);
    const msg = await c.var.repo.sendMessage(
      idParam(c.req.param("id")),
      c.var.userId,
      c.req.valid("json").body,
      Date.now(),
    );
    return c.json(msg, 201);
  });
