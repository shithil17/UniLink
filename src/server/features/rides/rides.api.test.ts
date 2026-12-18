import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { LANDMARKS } from "../../../shared/rideGeo";
import { app } from "../../app";
import { getDb } from "../../db/client";
import { runConfirmTimeouts } from "./autopilotService";
import { SESSION_COOKIE } from "../../middleware/session";
import { createTestSession, createTestUser } from "../../test/factories";

type Actor = { token: string; rideUserId: number };

let TANVIR: Actor;
let SADIA: Actor;
let ABRAR: Actor;
let NUSRAT: Actor;
let RAFIUL: Actor;
let MAHIN: Actor;

const db = () => getDb(env.DB);
const gate = LANDMARKS.find((p) => p.label === "NSU Main Gate, Bashundhara")!;
const uttara = LANDMARKS.find((p) => p.label === "Uttara Sector 11")!;

async function call(method: string, path: string, actor: Actor | null, body?: unknown) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (actor) headers.cookie = `${SESSION_COOKIE}=${actor.token}`;
  const res = await app.request(
    `/api/rides${path}`,
    {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
  const json = (await res.json().catch(() => null)) as any;
  return { status: res.status, json };
}

async function createActor(
  phone: string,
  vehicle?: { vehicleType: "bike" | "car"; vehicleModel: string; plateNumber: string },
): Promise<Actor> {
  const user = await createTestUser(db(), { role: "student" });
  const token = await createTestSession(db(), user.id);
  const res = await call("GET", "/me", { token, rideUserId: 0 });
  const rideUserId = res.json.id as number;
  await env.DB.prepare("UPDATE ride_users SET phone = ? WHERE id = ?")
    .bind(phone, rideUserId)
    .run();
  const actor = { token, rideUserId };
  if (vehicle) {
    const vRes = await call("PATCH", "/me/vehicle", actor, vehicle);
    expect(vRes.status).toBe(200);
  }
  return actor;
}

const requestBody = (over: Record<string, unknown> = {}) => ({
  pickup: gate,
  destination: uttara,
  rideType: "bike",
  timingMode: "now",
  offeredFareBdt: 100,
  ...over,
});

async function openRequest(passenger: Actor, over: Record<string, unknown> = {}) {
  const res = await call("POST", "/requests", passenger, requestBody(over));
  expect(res.status).toBe(201);
  return res.json.id as number;
}

beforeEach(async () => {
  for (const t of [
    "ride_auto_pilot_rules",
    "ride_messages",
    "rides",
    "ride_bids",
    "ride_offers",
    "ride_requests",
  ])
    await env.DB.prepare(`DELETE FROM ${t}`).run();

  TANVIR = await createActor("01700000001");
  SADIA = await createActor("01700000002");
  ABRAR = await createActor("01700000003", {
    vehicleType: "bike",
    vehicleModel: "Yamaha FZ",
    plateNumber: "Dhaka Metro-LA 11-1111",
  });
  NUSRAT = await createActor("01700000004");
  RAFIUL = await createActor("01700000005", {
    vehicleType: "car",
    vehicleModel: "Toyota Axio",
    plateNumber: "Dhaka Metro-GA 22-2222",
  });
  MAHIN = await createActor("01700000006", {
    vehicleType: "bike",
    vehicleModel: "Honda CB",
    plateNumber: "Dhaka Metro-LA 33-3333",
  });
});

describe("rides API: identity", () => {
  it("returns the signed-in student's profile", async () => {
    const res = await call("GET", "/me", TANVIR);
    expect(res.status).toBe(200);
    expect(res.json).toHaveProperty("id", TANVIR.rideUserId);
    expect(res.json).toHaveProperty("phone", "01700000001");
  });

  it("rejects calls when signed out", async () => {
    const res = await call("GET", "/requests/mine", null);
    expect(res.status).toBe(403);
    expect(res.json.error).toBe("unauthorized");
  });
});

describe("rides API: request -> bid -> accept -> trip", () => {
  it("runs the whole negotiation and trip lifecycle", async () => {
    const requestId = await openRequest(TANVIR);

    // Two drivers see it; one counter-bids, one bids lower.
    const feed = await call("GET", "/requests/open", ABRAR);
    expect(feed.json.map((r: any) => r.id)).toContain(requestId);
    expect(
      (
        await call("POST", `/requests/${requestId}/bids`, ABRAR, {
          counterFareBdt: 130,
          note: "Black helmet",
        })
      ).status,
    ).toBe(201);
    expect(
      (await call("POST", `/requests/${requestId}/bids`, MAHIN, { counterFareBdt: 120 })).status,
    ).toBe(201);

    // Passenger sees both bids, cheapest first, with driver + vehicle info but NO phone yet.
    const mine = await call("GET", "/requests/mine", TANVIR);
    expect(mine.json.bids.map((b: any) => b.counterFareBdt)).toEqual([120, 130]);
    expect(mine.json.bids[0].driver.vehicleModel).toBeTruthy();
    expect(JSON.stringify(mine.json)).not.toContain("0170000");

    // Driver's own view of live bid status.
    const driverBids = await call("GET", "/bids/mine", ABRAR);
    expect(driverBids.json[0].status).toBe("pending");

    // Passenger accepts Abrar's 130.
    const abrarBid = mine.json.bids.find((b: any) => b.driver.id === ABRAR.rideUserId);
    const accepted = await call("POST", `/bids/${abrarBid.id}/accept`, TANVIR);
    expect(accepted.status).toBe(200);
    const rideId = accepted.json.rideId as number;

    // Request is matched, the other bid is declined, the winner is accepted.
    expect((await call("GET", "/requests/mine", TANVIR)).json).toBeNull();
    expect((await call("GET", "/bids/mine", MAHIN)).json[0].status).toBe("declined");
    expect((await call("GET", "/bids/mine", ABRAR)).json[0].status).toBe("accepted");

    // Both sides now get the trip, with the partner's phone.
    const asPassenger = (await call("GET", "/trips/current", TANVIR)).json[0];
    expect(asPassenger).toMatchObject({
      id: rideId,
      agreedFareBdt: 130,
      status: "matched",
      myRole: "passenger",
    });
    expect(asPassenger.driver.phone).toBe("01700000003");
    const asDriver = (await call("GET", "/trips/current", ABRAR)).json[0];
    expect(asDriver.myRole).toBe("driver");
    expect(asDriver.passenger.phone).toBe("01700000001");

    // Chat works both ways and only for participants.
    expect(
      (await call("POST", `/trips/${rideId}/messages`, TANVIR, { body: "I'm at NSU Gate 2" }))
        .status,
    ).toBe(201);
    expect(
      (await call("POST", `/trips/${rideId}/messages`, ABRAR, { body: "Wearing a black helmet" }))
        .status,
    ).toBe(201);
    const chat = await call("GET", `/trips/${rideId}/messages`, ABRAR);
    expect(chat.json.map((m: any) => m.body)).toEqual([
      "I'm at NSU Gate 2",
      "Wearing a black helmet",
    ]);
    expect(
      (await call("GET", `/trips/${rideId}/messages?after=${chat.json[0].id}`, TANVIR)).json,
    ).toHaveLength(1);
    expect((await call("GET", `/trips/${rideId}/messages`, SADIA)).status).toBe(403);

    // Status machine: only the driver advances; passenger cannot.
    expect(
      (await call("POST", `/trips/${rideId}/status`, TANVIR, { status: "driver_arriving" })).status,
    ).toBe(403);
    expect(
      (await call("POST", `/trips/${rideId}/status`, ABRAR, { status: "completed" })).status,
    ).toBe(409);
    for (const status of ["driver_arriving", "in_progress", "completed"]) {
      expect((await call("POST", `/trips/${rideId}/status`, ABRAR, { status })).status).toBe(200);
    }
    expect((await call("GET", `/trips/${rideId}`, TANVIR)).json.status).toBe("completed");
    // Chat closes once the trip ends.
    expect(
      (await call("POST", `/trips/${rideId}/messages`, TANVIR, { body: "thanks" })).status,
    ).toBe(409);
  });

  it("lets a driver accept the passenger's fare directly, and only one driver can win", async () => {
    const requestId = await openRequest(SADIA, { offeredFareBdt: 90 });
    const [a, b] = await Promise.all([
      call("POST", `/requests/${requestId}/accept`, ABRAR),
      call("POST", `/requests/${requestId}/accept`, MAHIN),
    ]);
    expect([a.status, b.status].sort((x, y) => x - y)).toEqual([200, 409]);
    const trips = await env.DB.prepare("SELECT agreed_fare_bdt FROM rides").all();
    expect(trips.results).toEqual([{ agreed_fare_bdt: 90 }]);
  });

  it("lets a passenger decline a bid, and the driver cannot re-bid", async () => {
    const requestId = await openRequest(TANVIR);
    await call("POST", `/requests/${requestId}/bids`, ABRAR, { counterFareBdt: 200 });
    const bid = (await call("GET", "/requests/mine", TANVIR)).json.bids[0];
    expect((await call("POST", `/bids/${bid.id}/decline`, TANVIR)).status).toBe(200);
    expect((await call("GET", "/requests/mine", TANVIR)).json.bids).toHaveLength(0);
    expect((await call("GET", "/bids/mine", ABRAR)).json[0].status).toBe("declined");
    expect(
      (await call("POST", `/requests/${requestId}/bids`, ABRAR, { counterFareBdt: 150 })).json
        .error,
    ).toBe("bid_declined");
  });

  it("updates a driver's existing bid instead of adding a second one", async () => {
    const requestId = await openRequest(TANVIR);
    await call("POST", `/requests/${requestId}/bids`, ABRAR, { counterFareBdt: 200 });
    await call("POST", `/requests/${requestId}/bids`, ABRAR, { counterFareBdt: 160 });
    const bids = (await call("GET", "/requests/mine", TANVIR)).json.bids;
    expect(bids).toHaveLength(1);
    expect(bids[0].counterFareBdt).toBe(160);
  });
});

describe("rides API: rules", () => {
  it("one open request per passenger; cancelling frees them", async () => {
    const id = await openRequest(TANVIR);
    expect((await call("POST", "/requests", TANVIR, requestBody())).json.error).toBe(
      "request_exists",
    );
    expect((await call("POST", `/requests/${id}/cancel`, SADIA)).status).toBe(403);
    expect((await call("POST", `/requests/${id}/cancel`, TANVIR)).status).toBe(200);
    expect((await call("POST", "/requests", TANVIR, requestBody())).status).toBe(201);
  });

  it("matches vehicles to ride types and hides own requests", async () => {
    const carRequest = await openRequest(TANVIR, { rideType: "car", offeredFareBdt: 300 });
    expect(
      (await call("POST", `/requests/${carRequest}/bids`, ABRAR, { counterFareBdt: 320 })).json
        .error,
    ).toBe("wrong_vehicle");
    expect((await call("GET", "/requests/open", ABRAR)).json).toHaveLength(0);
    expect((await call("GET", "/requests/open", RAFIUL)).json).toHaveLength(1);
    expect((await call("POST", `/requests/${carRequest}/accept`, TANVIR)).json.error).toBe(
      "own_request",
    );
    expect((await call("POST", `/requests/${carRequest}/accept`, NUSRAT)).json.error).toBe(
      "no_vehicle",
    );
    expect((await call("GET", "/requests/open", NUSRAT)).json).toHaveLength(0); // no vehicle -> empty feed
  });

  it("stops a driver taking a second passenger while a solo trip is active", async () => {
    const first = await openRequest(TANVIR);
    await call("POST", `/requests/${first}/accept`, ABRAR);
    const second = await openRequest(SADIA);
    expect((await call("POST", `/requests/${second}/accept`, ABRAR)).json.error).toBe(
      "driver_busy",
    );
    expect((await call("POST", `/requests/${second}/accept`, MAHIN)).status).toBe(200);
  });

  it("allows up to three shared passengers on one car, not four", async () => {
    const ids = [] as number[];
    for (const p of [TANVIR, SADIA, NUSRAT])
      ids.push(await openRequest(p, { rideType: "shared", offeredFareBdt: 70 }));
    for (const id of ids)
      expect((await call("POST", `/requests/${id}/accept`, RAFIUL)).status).toBe(200);
    const fourth = await openRequest(ABRAR, { rideType: "shared", offeredFareBdt: 70 });
    expect((await call("POST", `/requests/${fourth}/accept`, RAFIUL)).json.error).toBe(
      "driver_busy",
    );
  });

  it("validates input with a readable message", async () => {
    const res = await call("POST", "/requests", TANVIR, requestBody({ offeredFareBdt: 2 }));
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid");
    expect(
      (await call("POST", "/requests", TANVIR, requestBody({ timingMode: "schedule" }))).status,
    ).toBe(400);
    expect(
      (await call("POST", "/requests", TANVIR, requestBody({ destination: gate }))).json.error,
    ).toBe("same_place");
  });

  it("cancelling a confirmed trip cancels the request and frees both people", async () => {
    const id = await openRequest(TANVIR);
    const { rideId } = (await call("POST", `/requests/${id}/accept`, ABRAR)).json;
    expect(
      (await call("POST", `/trips/${rideId}/status`, TANVIR, { status: "cancelled" })).status,
    ).toBe(200);
    const row = await env.DB.prepare("SELECT status FROM ride_requests WHERE id = ?")
      .bind(id)
      .first();
    expect(row).toEqual({ status: "cancelled" });
    expect((await call("POST", "/requests", TANVIR, requestBody())).status).toBe(201);
    // In-progress trips cannot be cancelled.
    const again = (
      await call(
        "POST",
        `/requests/${(await call("GET", "/requests/mine", TANVIR)).json.id}/accept`,
        ABRAR,
      )
    ).json.rideId;
    await call("POST", `/trips/${again}/status`, ABRAR, { status: "in_progress" });
    expect(
      (await call("POST", `/trips/${again}/status`, TANVIR, { status: "cancelled" })).status,
    ).toBe(409);
  });
});

describe("rides API: offers and seat booking", () => {
  const future = () => Date.now() + 2 * 60 * 60 * 1000;
  const offerBody = (over: Record<string, unknown> = {}) => ({
    origin: gate,
    destination: uttara,
    vehicleType: "car",
    seatsTotal: 2,
    departureAt: future(),
    perSeatFareBdt: 80,
    ...over,
  });

  it("publishes an offer, books seats until full, and frees a seat on cancel", async () => {
    expect((await call("POST", "/offers", RAFIUL, offerBody())).status).toBe(201);
    const [offer] = (await call("GET", "/offers", TANVIR)).json;
    expect(offer.seatsAvailable).toBe(2);
    expect((await call("GET", "/offers", RAFIUL)).json).toHaveLength(0); // own offers are not in browse

    const a = await call("POST", `/offers/${offer.id}/book`, TANVIR);
    const b = await call("POST", `/offers/${offer.id}/book`, SADIA);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await call("POST", `/offers/${offer.id}/book`, NUSRAT)).json.error).toBe("no_seats");
    expect((await call("GET", "/offers", NUSRAT)).json).toHaveLength(0); // full -> gone from browse

    const trip = (await call("GET", "/trips/current", TANVIR)).json[0];
    expect(trip).toMatchObject({ agreedFareBdt: 80, rideType: "shared", offerId: offer.id });
    expect(trip.driver.phone).toBe("01700000005");

    await call("POST", `/trips/${trip.id}/status`, TANVIR, { status: "cancelled" });
    const mine = (await call("GET", "/offers?mine=1", RAFIUL)).json[0];
    expect(mine.seatsAvailable).toBe(1);
    expect((await call("POST", `/offers/${offer.id}/book`, NUSRAT)).status).toBe(200);
  });

  it("guards offers: seats vs vehicle, own offer, passengers booked", async () => {
    expect((await call("POST", "/offers", TANVIR, offerBody())).json.error).toBe("no_vehicle");
    expect((await call("POST", "/offers", ABRAR, offerBody())).json.error).toBe("wrong_vehicle");
    expect(
      (await call("POST", "/offers", ABRAR, offerBody({ vehicleType: "bike", seatsTotal: 2 }))).json
        .error,
    ).toBe("too_many_seats");
    expect(
      (await call("POST", "/offers", RAFIUL, offerBody({ departureAt: 1000 }))).json.error,
    ).toBe("bad_schedule");
    const id = (await call("POST", "/offers", RAFIUL, offerBody())).json.id;
    expect((await call("POST", `/offers/${id}/book`, RAFIUL)).json.error).toBe("own_offer");
    await call("POST", `/offers/${id}/book`, TANVIR);
    expect((await call("POST", `/offers/${id}/cancel`, RAFIUL)).json.error).toBe("has_passengers");
  });

  it("lets a driver register a vehicle when they have none", async () => {
    const res = await call("PATCH", "/me/vehicle", TANVIR, {
      vehicleType: "bike",
      vehicleModel: "Bajaj Pulsar",
      plateNumber: "Dhaka Metro-LA 12-3456",
    });
    expect(res.status).toBe(200);
    expect(res.json.vehicleType).toBe("bike");
    const requestId = await openRequest(SADIA);
    expect((await call("POST", `/requests/${requestId}/accept`, TANVIR)).status).toBe(200);
  });
});

describe("rides API: phone, ratings and double booking", () => {
  it("saves a Bangladeshi mobile number in one canonical form and rejects junk", async () => {
    const ok = await call("PATCH", "/me/phone", TANVIR, { phone: "+880 1712-345678" });
    expect(ok.status).toBe(200);
    expect(ok.json.phone).toBe("01712345678");
    expect((await call("GET", "/me", TANVIR)).json.phone).toBe("01712345678");
    expect((await call("PATCH", "/me/phone", TANVIR, { phone: "12345" })).status).toBe(400);
  });

  it("lets each side rate a completed trip exactly once", async () => {
    const requestId = await openRequest(TANVIR);
    const { rideId } = (await call("POST", `/requests/${requestId}/accept`, ABRAR)).json;
    for (const status of ["driver_arriving", "in_progress", "completed"])
      expect((await call("POST", `/trips/${rideId}/status`, ABRAR, { status })).status).toBe(200);

    expect((await call("POST", `/trips/${rideId}/rate`, TANVIR, { rating: 1 })).status).toBe(200);
    const again = await call("POST", `/trips/${rideId}/rate`, TANVIR, { rating: 1 });
    expect(again.json.error).toBe("already_rated");
    // 5.0 -> (5*4 + 1) / 5 = 4.2, applied once only.
    expect((await call("GET", `/trips/${rideId}`, ABRAR)).json.driver.rating).toBe(4.2);
    expect((await call("GET", `/trips/${rideId}`, TANVIR)).json.myRating).toBe(1);
  });

  it("does not let a passenger with an open request also book a seat", async () => {
    await openRequest(TANVIR);
    const offer = await call("POST", "/offers", RAFIUL, {
      origin: gate,
      destination: uttara,
      vehicleType: "car",
      seatsTotal: 2,
      departureAt: Date.now() + 60 * 60 * 1000,
      perSeatFareBdt: 80,
    });
    expect((await call("POST", `/offers/${offer.json.id}/book`, TANVIR)).json.error).toBe(
      "request_exists",
    );
  });
});

describe("rides API: Auto-Pilot 1-minute confirmation", () => {
  // A reviewed draft as the client sends it after /autopilot/preview (no AI call needed in tests).
  const driverDraft = {
    role: "driver",
    transcript: "uttara 80+ bike",
    summary: "Auto-accept: bike ride to Uttara",
    destinationAreaIds: ["uttara"],
    pickupAreaIds: [],
    sectors: [],
    rideType: "bike",
    fareMode: "min",
    fareBdt: 80,
    actionMode: "auto_accept",
    strategy: "best_value",
    scheduledAt: null,
    isNow: false,
    windowStartEpoch: null,
    windowEndEpoch: null,
    warnings: [],
  };

  it("an instant match needs the driver to confirm before the trip can move on", async () => {
    expect((await call("POST", "/autopilot", ABRAR, { draft: driverDraft })).status).toBe(201);
    const created = await call("POST", "/requests", TANVIR, requestBody());
    const rideId = created.json.autoMatchedRideId as number;
    expect(rideId).toBeGreaterThan(0);

    const asDriver = (await call("GET", `/trips/${rideId}`, ABRAR)).json;
    expect(asDriver.confirmDeadline).toBeGreaterThan(Date.now());
    expect(asDriver).toMatchObject({ myConfirmed: false, partnerConfirmed: true });
    const blocked = await call("POST", `/trips/${rideId}/status`, ABRAR, {
      status: "driver_arriving",
    });
    expect(blocked.json.error).toBe("awaiting_confirm");

    expect((await call("POST", `/trips/${rideId}/confirm`, ABRAR)).status).toBe(200);
    expect(
      (await call("POST", `/trips/${rideId}/status`, ABRAR, { status: "driver_arriving" })).status,
    ).toBe(200);
  });

  it("cancels an unconfirmed match after a minute and puts the passenger back in the queue", async () => {
    await call("POST", "/autopilot", ABRAR, { draft: driverDraft });
    const rideId = (await call("POST", "/requests", TANVIR, requestBody())).json
      .autoMatchedRideId as number;

    await runConfirmTimeouts(env, Date.now() + 61_000);

    const trip = (await call("GET", `/trips/${rideId}`, TANVIR)).json;
    expect(trip).toMatchObject({ status: "cancelled", cancelReason: "no_response" });
    // The passenger did confirm (they had just asked), so a fresh copy of the request is open again.
    const again = (await call("GET", "/requests/mine", TANVIR)).json;
    expect(again).not.toBeNull();
    expect(again.destination.label).toBe(uttara.label);
    // The driver who never confirmed has their rule retired, not re-armed.
    const rules = (await call("GET", "/autopilot", ABRAR)).json;
    expect(rules[0].status).toBe("expired");
  });
});
