/**
 * BACKEND / SQL: every query for the Rides & Bus module lives here (route handlers never build queries).
 *
 * Sections: errors & mappers -> users -> requests -> bids -> accepting (atomic) -> offers -> trips -> chat.
 * Concurrency notes:
 *  - "Accept" is ONE D1 batch (a transaction). The `rides_request_uq` unique index + `status='pending'`
 *    guard mean two drivers can never both win the same request.
 *  - Seats are a single guarded UPDATE (see bookSeat), never read-then-write.
 */
import { and, asc, desc, eq, gt, gte, inArray, ne, or, sql } from "drizzle-orm";
import { roadKm } from "../../shared/rideGeo";
import {
  RIDE_OFFER_MAX_SEATS,
  RIDE_SCHEDULE_MAX_DAYS,
  type CreateOfferInput,
  type CreateRequestInput,
  type RideType,
} from "../../shared/schemas/rides";
import { getDb } from "../db/client";
import {
  rideAutoPilotRules,
  rideBids,
  rideMessages,
  rideOffers,
  rideRequests,
  rideUsers,
  rides,
} from "../db/schema";

import { rideLimits } from "../limits";
import type { SessionUser } from "../middleware/types";

// ---------------------------------------------------------------- errors & mappers

export class RideError extends Error {
  readonly code: string;
  readonly status: 400 | 403 | 404 | 409 | 429;
  constructor(code: string, status: 400 | 403 | 404 | 409 | 429, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

type UserRow = typeof rideUsers.$inferSelect;
type RequestRow = typeof rideRequests.$inferSelect;
type BidRow = typeof rideBids.$inferSelect;
type OfferRow = typeof rideOffers.$inferSelect;
type TripRow = typeof rides.$inferSelect;

const ACTIVE = ["matched", "driver_arriving", "in_progress"] as const;
const DAY_MS = 86_400_000;

const person = (u: UserRow) => ({ id: u.id, name: u.name, rating: u.rating });
const driverOf = (u: UserRow) => ({
  ...person(u),
  vehicleType: u.vehicleType,
  vehicleModel: u.vehicleModel,
  plateNumber: u.plateNumber,
});
const contactOf = (u: UserRow) => ({ ...driverOf(u), phone: u.phone });
const profileOf = (u: UserRow) => ({
  ...contactOf(u),
  studentId: u.studentId,
  email: u.email,
});

/** Which ride types a vehicle may serve. Bikes: bike rides. Cars: car + shared. */
export function servedTypes(vehicle: UserRow["vehicleType"]): RideType[] {
  if (vehicle === "bike") return ["bike"];
  if (vehicle === "car") return ["car", "shared"];
  return [];
}

function bidView(b: BidRow, driver: UserRow) {
  return {
    id: b.id,
    requestId: b.requestId,
    driver: driverOf(driver),
    counterFareBdt: b.counterFareBdt,
    note: b.note,
    status: b.status,
    createdAt: b.createdAt,
  };
}

function requestView(
  r: RequestRow,
  passenger: UserRow,
  myBid: ReturnType<typeof bidView> | null,
  bids: ReturnType<typeof bidView>[],
) {
  return {
    id: r.id,
    passenger: person(passenger),
    pickup: { label: r.pickupLabel, lat: r.pickupLat, lng: r.pickupLng },
    destination: { label: r.destinationLabel, lat: r.destinationLat, lng: r.destinationLng },
    distanceKm: r.distanceKm,
    rideType: r.rideType,
    timingMode: r.timingMode,
    scheduledAt: r.scheduledAt,
    offeredFareBdt: r.offeredFareBdt,
    status: r.status,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    myBid,
    bids,
  };
}

function offerView(o: OfferRow, driver: UserRow) {
  return {
    id: o.id,
    driver: driverOf(driver),
    origin: { label: o.originLabel, lat: o.originLat, lng: o.originLng },
    destination: { label: o.destinationLabel, lat: o.destinationLat, lng: o.destinationLng },
    distanceKm: o.distanceKm,
    vehicleType: o.vehicleType,
    seatsTotal: o.seatsTotal,
    seatsAvailable: o.seatsAvailable,
    departureAt: o.departureAt,
    perSeatFareBdt: o.perSeatFareBdt,
    note: o.note,
    status: o.status,
  };
}

function tripView(t: TripRow, viewerId: number, passenger: UserRow, driver: UserRow) {
  return {
    id: t.id,
    requestId: t.requestId,
    offerId: t.offerId,
    myRole: t.passengerId === viewerId ? ("passenger" as const) : ("driver" as const),
    rideType: t.rideType,
    pickup: { label: t.pickupLabel, lat: t.pickupLat, lng: t.pickupLng },
    destination: { label: t.destinationLabel, lat: t.destinationLat, lng: t.destinationLng },
    distanceKm: t.distanceKm,
    scheduledAt: t.scheduledAt,
    agreedFareBdt: t.agreedFareBdt,
    status: t.status,
    cancelledBy: t.cancelledBy,
    cancelReason: t.cancelReason,
    confirmDeadline: t.confirmDeadline,
    myConfirmed:
      (t.passengerId === viewerId ? t.passengerConfirmedAt : t.driverConfirmedAt) !== null,
    partnerConfirmed:
      (t.passengerId === viewerId ? t.driverConfirmedAt : t.passengerConfirmedAt) !== null,
    myRating: t.passengerId === viewerId ? t.passengerRating : t.driverRating,
    // Phones are only exposed here, i.e. after a ride is confirmed.
    passenger: contactOf(passenger),
    driver: contactOf(driver),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

// ---------------------------------------------------------------- repo

export function createRidesRepo(d1: D1Database) {
  const db = getDb(d1);

  async function usersById(ids: number[]) {
    const unique = [...new Set(ids)];
    const map = new Map<number, UserRow>();
    if (unique.length === 0) return map;
    const rows = await db.select().from(rideUsers).where(inArray(rideUsers.id, unique));
    for (const u of rows) map.set(u.id, u);
    return map;
  }

  async function mustUser(id: number) {
    const [u] = await db.select().from(rideUsers).where(eq(rideUsers.id, id)).limit(1);
    if (!u) throw new RideError("user_not_found", 404, "That student profile does not exist.");
    return u;
  }

  /** Pending requests whose time is up become 'expired'. Cheap, indexed, called before feed reads. */
  async function expireStale(now: number) {
    await db
      .update(rideRequests)
      .set({ status: "expired", updatedAt: now })
      .where(and(eq(rideRequests.status, "pending"), sql`${rideRequests.expiresAt} < ${now}`));
  }

  async function activeTrips(userId: number, role: "passenger" | "driver") {
    return db
      .select()
      .from(rides)
      .where(
        and(
          eq(role === "passenger" ? rides.passengerId : rides.driverId, userId),
          inArray(rides.status, [...ACTIVE]),
        ),
      );
  }

  async function assertPassengerFree(passengerId: number) {
    if ((await activeTrips(passengerId, "passenger")).length > 0)
      throw new RideError("passenger_busy", 409, "This passenger is already on another trip.");
  }

  /** True while an Auto-Pilot match still waits for one of the two people to confirm. */
  const awaitingConfirm = (t: TripRow) =>
    t.confirmDeadline !== null && (t.passengerConfirmedAt === null || t.driverConfirmedAt === null);

  /** What cancelling a trip does to its source: the request closes, a booked seat is freed. */
  async function releaseSource(trip: TripRow, now: number) {
    if (trip.requestId !== null)
      await db
        .update(rideRequests)
        .set({ status: "cancelled", updatedAt: now })
        .where(eq(rideRequests.id, trip.requestId));
    if (trip.offerId !== null)
      await d1
        .prepare(
          `UPDATE ride_offers
             SET seats_available = seats_available + 1,
                 status = CASE WHEN status = 'full' THEN 'open' ELSE status END
           WHERE id = ?1 AND seats_available < seats_total`,
        )
        .bind(trip.offerId)
        .run();
  }

  // ------------------------------------------------------------ users

  /** The ride profile of a signed-in student, created on first use. */
  async function ensureProfile(sessionUser: SessionUser) {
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

  async function getProfile(id: number) {
    const [u] = await db.select().from(rideUsers).where(eq(rideUsers.id, id)).limit(1);
    return u ? profileOf(u) : null;
  }

  async function updatePhone(userId: number, phone: string) {
    await db.update(rideUsers).set({ phone }).where(eq(rideUsers.id, userId));
    return profileOf(await mustUser(userId));
  }

  async function updateVehicle(
    userId: number,
    v: { vehicleType: "bike" | "car"; vehicleModel: string; plateNumber: string },
  ) {
    await mustUser(userId);
    const active = await activeTrips(userId, "driver");
    if (active.length > 0)
      throw new RideError("trip_active", 409, "Finish your current trip before changing vehicle.");
    await db.update(rideUsers).set(v).where(eq(rideUsers.id, userId));
    return profileOf(await mustUser(userId));
  }

  // ------------------------------------------------------------ requests (passenger demand)

  async function createRequest(passengerId: number, input: CreateRequestInput, now: number) {
    await mustUser(passengerId);
    await expireStale(now);

    const [open] = await db
      .select({ id: rideRequests.id })
      .from(rideRequests)
      .where(and(eq(rideRequests.passengerId, passengerId), eq(rideRequests.status, "pending")))
      .limit(1);
    if (open)
      throw new RideError(
        "request_exists",
        409,
        "You already have an open ride request. Cancel it first.",
      );
    if ((await activeTrips(passengerId, "passenger")).length > 0)
      throw new RideError("trip_active", 409, "You already have an active trip.");

    const distanceKm = roadKm(input.pickup, input.destination);
    if (distanceKm < 0.2)
      throw new RideError("same_place", 400, "Pickup and destination are the same place.");

    let expiresAt = now + rideLimits.nowRequestTtlMs;
    if (input.timingMode === "schedule") {
      const at = input.scheduledAt ?? 0;
      if (at < now - 60_000 || at > now + RIDE_SCHEDULE_MAX_DAYS * DAY_MS)
        throw new RideError(
          "bad_schedule",
          400,
          `Pick a time between now and ${RIDE_SCHEDULE_MAX_DAYS} days from now.`,
        );
      expiresAt = at + rideLimits.scheduledGraceMs;
    }

    const [row] = await db
      .insert(rideRequests)
      .values({
        passengerId,
        pickupLabel: input.pickup.label,
        pickupLat: input.pickup.lat,
        pickupLng: input.pickup.lng,
        destinationLabel: input.destination.label,
        destinationLat: input.destination.lat,
        destinationLng: input.destination.lng,
        distanceKm,
        rideType: input.rideType,
        timingMode: input.timingMode,
        scheduledAt: input.timingMode === "schedule" ? (input.scheduledAt ?? null) : null,
        offeredFareBdt: input.offeredFareBdt,
        status: "pending",
        expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: rideRequests.id });
    return row.id;
  }

  /**
   * After an Auto-Pilot match timed out on the DRIVER's side, the passenger (who did confirm) is put
   * straight back in the queue with a fresh copy of the same request. Returns the new id, or null when
   * the original can no longer be reused (time passed, passenger busy or already re-requested).
   */
  async function requeueRequest(requestId: number, now: number) {
    const [old] = await db
      .select()
      .from(rideRequests)
      .where(eq(rideRequests.id, requestId))
      .limit(1);
    if (!old) return null;
    const expiresAt =
      old.timingMode === "schedule" && old.scheduledAt !== null
        ? old.scheduledAt + rideLimits.scheduledGraceMs
        : now + rideLimits.nowRequestTtlMs;
    if (expiresAt <= now) return null;
    const [open] = await db
      .select({ id: rideRequests.id })
      .from(rideRequests)
      .where(and(eq(rideRequests.passengerId, old.passengerId), eq(rideRequests.status, "pending")))
      .limit(1);
    if (open || (await activeTrips(old.passengerId, "passenger")).length > 0) return null;
    const [row] = await db
      .insert(rideRequests)
      .values({
        passengerId: old.passengerId,
        pickupLabel: old.pickupLabel,
        pickupLat: old.pickupLat,
        pickupLng: old.pickupLng,
        destinationLabel: old.destinationLabel,
        destinationLat: old.destinationLat,
        destinationLng: old.destinationLng,
        distanceKm: old.distanceKm,
        rideType: old.rideType,
        timingMode: old.timingMode,
        scheduledAt: old.scheduledAt,
        offeredFareBdt: old.offeredFareBdt,
        status: "pending",
        expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: rideRequests.id });
    return row.id;
  }

  /** The passenger's own open request, with every pending driver bid (cheapest first). */
  async function myOpenRequest(passengerId: number, now: number) {
    await expireStale(now);
    const [req] = await db
      .select()
      .from(rideRequests)
      .where(and(eq(rideRequests.passengerId, passengerId), eq(rideRequests.status, "pending")))
      .orderBy(desc(rideRequests.id))
      .limit(1);
    if (!req) return null;
    const passenger = await mustUser(passengerId);
    const bidRows = await db
      .select()
      .from(rideBids)
      .where(and(eq(rideBids.requestId, req.id), eq(rideBids.status, "pending")))
      .orderBy(asc(rideBids.counterFareBdt), asc(rideBids.id));
    const drivers = await usersById(bidRows.map((b) => b.driverId));
    const bids = bidRows.flatMap((b) => {
      const d = drivers.get(b.driverId);
      return d ? [bidView(b, d)] : [];
    });
    return requestView(req, passenger, null, bids);
  }

  async function cancelRequest(requestId: number, passengerId: number, now: number) {
    const [req] = await db
      .select()
      .from(rideRequests)
      .where(eq(rideRequests.id, requestId))
      .limit(1);
    if (!req) throw new RideError("not_found", 404, "Request not found.");
    if (req.passengerId !== passengerId)
      throw new RideError("forbidden", 403, "That is not your request.");
    const done = await db
      .update(rideRequests)
      .set({ status: "cancelled", updatedAt: now })
      .where(and(eq(rideRequests.id, requestId), eq(rideRequests.status, "pending")))
      .returning({ id: rideRequests.id });
    if (done.length === 0)
      throw new RideError("not_pending", 409, "This request is no longer open.");
    await db
      .update(rideBids)
      .set({ status: "declined", updatedAt: now })
      .where(and(eq(rideBids.requestId, requestId), eq(rideBids.status, "pending")));
  }

  /** Driver feed: open requests this driver's vehicle can serve, newest first. */
  async function openRequestsForDriver(driverId: number, now: number, only?: RideType) {
    await expireStale(now);
    const driver = await mustUser(driverId);
    let types = servedTypes(driver.vehicleType);
    if (only) types = types.filter((t) => t === only);
    if (types.length === 0) return [];
    const rows = await db
      .select({ req: rideRequests, passenger: rideUsers })
      .from(rideRequests)
      .innerJoin(rideUsers, eq(rideUsers.id, rideRequests.passengerId))
      .where(
        and(
          eq(rideRequests.status, "pending"),
          inArray(rideRequests.rideType, types),
          ne(rideRequests.passengerId, driverId),
        ),
      )
      .orderBy(desc(rideRequests.createdAt))
      .limit(rideLimits.feedSize);
    if (rows.length === 0) return [];
    const mine = await db
      .select()
      .from(rideBids)
      .where(
        and(
          eq(rideBids.driverId, driverId),
          inArray(
            rideBids.requestId,
            rows.map((r) => r.req.id),
          ),
        ),
      );
    const byRequest = new Map(mine.map((b) => [b.requestId, b]));
    return rows.map(({ req, passenger }) => {
      const b = byRequest.get(req.id);
      return requestView(req, passenger, b ? bidView(b, driver) : null, []);
    });
  }

  // ------------------------------------------------------------ bids (counter-fares)

  async function assertDriverCanServe(driver: UserRow, req: RequestRow) {
    if (req.passengerId === driver.id)
      throw new RideError("own_request", 403, "You cannot take your own ride request.");
    if (!driver.vehicleType)
      throw new RideError(
        "no_vehicle",
        403,
        "Add your vehicle in Driver mode before accepting rides.",
      );
    if (!servedTypes(driver.vehicleType).includes(req.rideType))
      throw new RideError(
        "wrong_vehicle",
        403,
        `A ${driver.vehicleType} cannot serve ${req.rideType} rides.`,
      );
    const active = await activeTrips(driver.id, "driver");
    const canTake =
      active.length === 0 ||
      (req.rideType === "shared" &&
        active.every((t) => t.rideType === "shared") &&
        active.length < rideLimits.sharedPassengerCap);
    if (!canTake)
      throw new RideError(
        "driver_busy",
        409,
        "You are at your passenger limit. Finish your trip first.",
      );
  }

  async function mustPendingRequest(requestId: number, now: number) {
    await expireStale(now);
    const [req] = await db
      .select()
      .from(rideRequests)
      .where(eq(rideRequests.id, requestId))
      .limit(1);
    if (!req) throw new RideError("not_found", 404, "Request not found.");
    if (req.status !== "pending")
      throw new RideError("not_pending", 409, "This request is no longer open.");
    return req;
  }

  async function placeBid(
    requestId: number,
    driverId: number,
    input: { counterFareBdt: number; note?: string },
    now: number,
    opts: { auto?: boolean } = {},
  ) {
    const isAuto = opts.auto === true;
    const driver = await mustUser(driverId);
    const req = await mustPendingRequest(requestId, now);
    await assertDriverCanServe(driver, req);

    const [existing] = await db
      .select()
      .from(rideBids)
      .where(and(eq(rideBids.requestId, requestId), eq(rideBids.driverId, driverId)))
      .limit(1);
    if (existing?.status === "declined")
      throw new RideError(
        "bid_declined",
        409,
        "The passenger declined your offer on this request.",
      );

    if (existing) {
      await db
        .update(rideBids)
        .set({
          counterFareBdt: input.counterFareBdt,
          note: input.note ?? null,
          isAuto,
          updatedAt: now,
        })
        .where(eq(rideBids.id, existing.id));
      return existing.id;
    }
    const [row] = await db
      .insert(rideBids)
      .values({
        requestId,
        driverId,
        counterFareBdt: input.counterFareBdt,
        note: input.note ?? null,
        status: "pending",
        isAuto,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: rideBids.id });
    return row.id;
  }

  /** A driver's recent bids with live status (pending / accepted / declined) and their request. */
  async function myBids(driverId: number, now: number) {
    await expireStale(now);
    const driver = await mustUser(driverId);
    const rows = await db
      .select({ bid: rideBids, req: rideRequests, passenger: rideUsers })
      .from(rideBids)
      .innerJoin(rideRequests, eq(rideRequests.id, rideBids.requestId))
      .innerJoin(rideUsers, eq(rideUsers.id, rideRequests.passengerId))
      .where(
        and(
          eq(rideBids.driverId, driverId),
          inArray(rideRequests.status, ["pending", "matched"]),
          gt(rideBids.updatedAt, now - rideLimits.finishedTripVisibleMs * 6),
        ),
      )
      .orderBy(desc(rideBids.updatedAt))
      .limit(rideLimits.tripHistorySize * 2);
    return rows.map(({ bid, req, passenger }) => {
      const view = bidView(bid, driver);
      return { ...view, request: requestView(req, passenger, view, []) };
    });
  }

  async function declineBid(bidId: number, passengerId: number, now: number) {
    const [row] = await db
      .select({ bid: rideBids, req: rideRequests })
      .from(rideBids)
      .innerJoin(rideRequests, eq(rideRequests.id, rideBids.requestId))
      .where(eq(rideBids.id, bidId))
      .limit(1);
    if (!row) throw new RideError("not_found", 404, "Bid not found.");
    if (row.req.passengerId !== passengerId)
      throw new RideError("forbidden", 403, "That is not your request.");
    const done = await db
      .update(rideBids)
      .set({ status: "declined", updatedAt: now })
      .where(and(eq(rideBids.id, bidId), eq(rideBids.status, "pending")))
      .returning({ id: rideBids.id });
    if (done.length === 0)
      throw new RideError("not_pending", 409, "That offer is no longer pending.");
  }

  // ------------------------------------------------------------ accepting (atomic)

  /**
   * One D1 batch = one transaction. Returns the new ride id, or throws if someone else got there first.
   * `auto`: Auto-Pilot made this match for someone who may be away, so BOTH people must confirm within
   * rideLimits.autoConfirmWindowMs or the ride cancels itself (see expireUnconfirmed).
   */
  async function confirmRide(args: {
    requestId: number;
    driverId: number;
    fareBdt: number;
    bidId: number | null;
    now: number;
    auto: boolean;
  }) {
    const { requestId, driverId, fareBdt, bidId, now, auto } = args;
    const deadline = auto ? now + rideLimits.autoConfirmWindowMs : null;
    const confirmedAt = auto ? null : now;
    const statements = [
      d1
        .prepare(
          `INSERT INTO rides (request_id, offer_id, passenger_id, driver_id, agreed_fare_bdt, ride_type,
             pickup_label, pickup_lat, pickup_lng, destination_label, destination_lat, destination_lng,
             distance_km, scheduled_at, status, confirm_deadline, passenger_confirmed_at,
             driver_confirmed_at, created_at, updated_at)
           SELECT r.id, NULL, r.passenger_id, ?1, ?2, r.ride_type,
             r.pickup_label, r.pickup_lat, r.pickup_lng, r.destination_label, r.destination_lat,
             r.destination_lng, r.distance_km, r.scheduled_at, 'matched', ?5, ?6, ?6, ?3, ?3
           FROM ride_requests r WHERE r.id = ?4 AND r.status = 'pending'
             AND NOT EXISTS (SELECT 1 FROM rides x WHERE x.passenger_id = r.passenger_id
               AND x.status IN ('matched', 'driver_arriving', 'in_progress'))`,
        )
        .bind(driverId, fareBdt, now, requestId, deadline, confirmedAt),
      d1
        .prepare(
          `UPDATE ride_requests SET status = 'matched', updated_at = ?1
           WHERE id = ?2 AND status = 'pending'
             AND EXISTS (SELECT 1 FROM rides WHERE request_id = ?2)`,
        )
        .bind(now, requestId),
      d1
        .prepare(
          `UPDATE ride_bids SET status = 'accepted', updated_at = ?1
           WHERE ?2 IS NOT NULL AND id = ?2
             AND EXISTS (SELECT 1 FROM rides WHERE request_id = ?3 AND driver_id = ?4)`,
        )
        .bind(now, bidId, requestId, driverId),
      d1
        .prepare(
          `UPDATE ride_bids SET status = 'declined', updated_at = ?1
           WHERE request_id = ?2 AND status = 'pending'
             AND EXISTS (SELECT 1 FROM rides WHERE request_id = ?2)`,
        )
        .bind(now, requestId),
    ];
    const results = await d1.batch(statements);
    if (results[0].meta.changes !== 1) {
      const [req] = await db
        .select({ passengerId: rideRequests.passengerId })
        .from(rideRequests)
        .where(eq(rideRequests.id, requestId))
        .limit(1);
      if (req) await assertPassengerFree(req.passengerId);
      throw new RideError("not_pending", 409, "Someone else already confirmed this request.");
    }
    return Number(results[0].meta.last_row_id);
  }

  /** Driver accepts the passenger's proposed fare as-is. `auto`: done by the driver's Auto-Pilot. */
  async function acceptRequestAsDriver(
    requestId: number,
    driverId: number,
    now: number,
    opts: { auto?: boolean } = {},
  ) {
    const driver = await mustUser(driverId);
    const req = await mustPendingRequest(requestId, now);
    await assertDriverCanServe(driver, req);
    await assertPassengerFree(req.passengerId);
    return confirmRide({
      requestId,
      driverId,
      fareBdt: req.offeredFareBdt,
      bidId: null,
      now,
      auto: opts.auto === true,
    });
  }

  /**
   * Passenger accepts one driver's counter-fare. `auto`: done by the passenger's Auto-Pilot.
   * A bid that the driver's Auto-Pilot placed also counts as an Auto-Pilot match (the driver may be away).
   */
  async function acceptBid(
    bidId: number,
    passengerId: number,
    now: number,
    opts: { auto?: boolean } = {},
  ) {
    const [bid] = await db.select().from(rideBids).where(eq(rideBids.id, bidId)).limit(1);
    if (!bid) throw new RideError("not_found", 404, "Bid not found.");
    const req = await mustPendingRequest(bid.requestId, now);
    if (req.passengerId !== passengerId)
      throw new RideError("forbidden", 403, "That is not your request.");
    if (bid.status !== "pending")
      throw new RideError("not_pending", 409, "That offer is no longer pending.");
    const driver = await mustUser(bid.driverId);
    await assertDriverCanServe(driver, req);
    await assertPassengerFree(passengerId);
    return confirmRide({
      requestId: req.id,
      driverId: bid.driverId,
      fareBdt: bid.counterFareBdt,
      bidId: bid.id,
      now,
      auto: opts.auto === true || bid.isAuto,
    });
  }

  // ------------------------------------------------------------ offers (driver supply / seat sharing)

  async function createOffer(driverId: number, input: CreateOfferInput, now: number) {
    const driver = await mustUser(driverId);
    if (!driver.vehicleType)
      throw new RideError("no_vehicle", 403, "Add your vehicle before publishing a ride offer.");
    if (driver.vehicleType !== input.vehicleType)
      throw new RideError(
        "wrong_vehicle",
        400,
        `Your registered vehicle is a ${driver.vehicleType}.`,
      );
    if (input.seatsTotal > RIDE_OFFER_MAX_SEATS[input.vehicleType])
      throw new RideError(
        "too_many_seats",
        400,
        `A ${input.vehicleType} can offer at most ${RIDE_OFFER_MAX_SEATS[input.vehicleType]} seat(s).`,
      );
    if (
      input.departureAt < now - rideLimits.offerPastSlackMs ||
      input.departureAt > now + RIDE_SCHEDULE_MAX_DAYS * DAY_MS
    )
      throw new RideError(
        "bad_schedule",
        400,
        `Pick a departure between now and ${RIDE_SCHEDULE_MAX_DAYS} days from now.`,
      );
    const distanceKm = roadKm(input.origin, input.destination);
    if (distanceKm < 0.2)
      throw new RideError("same_place", 400, "Origin and destination are the same place.");

    const [row] = await db
      .insert(rideOffers)
      .values({
        driverId,
        originLabel: input.origin.label,
        originLat: input.origin.lat,
        originLng: input.origin.lng,
        destinationLabel: input.destination.label,
        destinationLat: input.destination.lat,
        destinationLng: input.destination.lng,
        distanceKm,
        vehicleType: input.vehicleType,
        seatsTotal: input.seatsTotal,
        seatsAvailable: input.seatsTotal,
        departureAt: input.departureAt,
        perSeatFareBdt: input.perSeatFareBdt,
        note: input.note ?? null,
        status: "open",
        createdAt: now,
      })
      .returning({ id: rideOffers.id });
    return row.id;
  }

  /** Browse: open offers with free seats (excluding the viewer's own). `mine`: the driver's own offers. */
  async function listOffers(viewerId: number, now: number, mine: boolean) {
    const where = mine
      ? and(eq(rideOffers.driverId, viewerId), inArray(rideOffers.status, ["open", "full"]))
      : and(
          eq(rideOffers.status, "open"),
          gt(rideOffers.seatsAvailable, 0),
          gte(rideOffers.departureAt, now - rideLimits.offerPastSlackMs),
          ne(rideOffers.driverId, viewerId),
        );
    const rows = await db
      .select({ offer: rideOffers, driver: rideUsers })
      .from(rideOffers)
      .innerJoin(rideUsers, eq(rideUsers.id, rideOffers.driverId))
      .where(where)
      .orderBy(asc(rideOffers.departureAt))
      .limit(rideLimits.feedSize);
    const visible = mine ? rows.filter((r) => r.offer.departureAt >= now - DAY_MS) : rows;
    return visible.map(({ offer, driver }) => offerView(offer, driver));
  }

  async function cancelOffer(offerId: number, driverId: number) {
    const [o] = await db.select().from(rideOffers).where(eq(rideOffers.id, offerId)).limit(1);
    if (!o) throw new RideError("not_found", 404, "Offer not found.");
    if (o.driverId !== driverId) throw new RideError("forbidden", 403, "That is not your offer.");
    const done = await db
      .update(rideOffers)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(rideOffers.id, offerId),
          inArray(rideOffers.status, ["open", "full"]),
          // No passengers booked yet (all seats still free).
          sql`${rideOffers.seatsAvailable} = ${rideOffers.seatsTotal}`,
        ),
      )
      .returning({ id: rideOffers.id });
    if (done.length === 0)
      throw new RideError(
        "has_passengers",
        409,
        "Passengers already booked seats. Cancel their trips first.",
      );
  }

  /** Passenger books one seat on an offer at the per-seat fare. Seat decrement + ride insert are one batch. */
  async function bookSeat(offerId: number, passengerId: number, now: number) {
    await mustUser(passengerId);
    const [o] = await db.select().from(rideOffers).where(eq(rideOffers.id, offerId)).limit(1);
    if (!o) throw new RideError("not_found", 404, "Offer not found.");
    if (o.driverId === passengerId)
      throw new RideError("own_offer", 403, "You cannot book your own ride offer.");
    if ((await activeTrips(passengerId, "passenger")).length > 0)
      throw new RideError("trip_active", 409, "You already have an active trip.");
    await expireStale(now);
    const [openReq] = await db
      .select({ id: rideRequests.id })
      .from(rideRequests)
      .where(and(eq(rideRequests.passengerId, passengerId), eq(rideRequests.status, "pending")))
      .limit(1);
    if (openReq)
      throw new RideError(
        "request_exists",
        409,
        "You have an open ride request. Cancel it before booking a seat.",
      );

    const results = await d1.batch([
      d1
        .prepare(
          `UPDATE ride_offers
             SET seats_available = seats_available - 1,
                 status = CASE WHEN seats_available - 1 = 0 THEN 'full' ELSE status END
           WHERE id = ?1 AND status = 'open' AND seats_available > 0 AND departure_at >= ?2`,
        )
        .bind(offerId, now - rideLimits.offerPastSlackMs),
      d1
        .prepare(
          `INSERT INTO rides (request_id, offer_id, passenger_id, driver_id, agreed_fare_bdt, ride_type,
             pickup_label, pickup_lat, pickup_lng, destination_label, destination_lat, destination_lng,
             distance_km, scheduled_at, status, created_at, updated_at)
           SELECT NULL, id, ?2, driver_id, per_seat_fare_bdt,
             CASE vehicle_type WHEN 'bike' THEN 'bike' ELSE 'shared' END,
             origin_label, origin_lat, origin_lng, destination_label, destination_lat, destination_lng,
             distance_km, departure_at, 'matched', ?3, ?3
           FROM ride_offers WHERE id = ?1 AND changes() = 1
             AND NOT EXISTS (SELECT 1 FROM rides x WHERE x.passenger_id = ?2
               AND x.status IN ('matched', 'driver_arriving', 'in_progress'))`,
        )
        .bind(offerId, passengerId, now),
    ]);
    if (results[0].meta.changes !== 1)
      throw new RideError("no_seats", 409, "No seats left on this ride (or it already departed).");
    if (results[1].meta.changes !== 1) {
      // A double tap raced this booking: give the seat back.
      await d1
        .prepare(
          `UPDATE ride_offers SET seats_available = seats_available + 1,
             status = CASE WHEN status = 'full' THEN 'open' ELSE status END
           WHERE id = ?1 AND seats_available < seats_total`,
        )
        .bind(offerId)
        .run();
      throw new RideError("trip_active", 409, "You already have an active trip.");
    }
    return Number(results[1].meta.last_row_id);
  }

  // ------------------------------------------------------------ trips (confirmed rides)

  async function tripsToViews(rows: TripRow[], viewerId: number) {
    const users = await usersById(rows.flatMap((t) => [t.passengerId, t.driverId]));
    return rows.flatMap((t) => {
      const p = users.get(t.passengerId);
      const d = users.get(t.driverId);
      return p && d ? [tripView(t, viewerId, p, d)] : [];
    });
  }

  /** Active trips plus ones that just finished, so both sides see the outcome. */
  async function currentTrips(userId: number, now: number) {
    const rows = await db
      .select()
      .from(rides)
      .where(
        and(
          or(eq(rides.passengerId, userId), eq(rides.driverId, userId)),
          or(
            inArray(rides.status, [...ACTIVE]),
            and(
              inArray(rides.status, ["completed", "cancelled"]),
              gt(rides.updatedAt, now - rideLimits.finishedTripVisibleMs),
            ),
          ),
        ),
      )
      .orderBy(desc(rides.updatedAt))
      .limit(rideLimits.tripHistorySize);
    return tripsToViews(rows, userId);
  }

  async function mustTripFor(tripId: number, userId: number) {
    const [t] = await db.select().from(rides).where(eq(rides.id, tripId)).limit(1);
    if (!t) throw new RideError("not_found", 404, "Trip not found.");
    if (t.passengerId !== userId && t.driverId !== userId)
      throw new RideError("forbidden", 403, "You are not part of this trip.");
    return t;
  }

  /** The raw trip row (for the Auto-Pilot engine), no access check. */
  async function tripRow(tripId: number) {
    const [t] = await db.select().from(rides).where(eq(rides.id, tripId)).limit(1);
    return t ?? null;
  }

  async function getTrip(tripId: number, userId: number) {
    const t = await mustTripFor(tripId, userId);
    const [view] = await tripsToViews([t], userId);
    return view;
  }

  const TRANSITIONS = {
    driver_arriving: { from: ["matched"], driverOnly: true },
    in_progress: { from: ["driver_arriving", "matched"], driverOnly: true },
    completed: { from: ["in_progress"], driverOnly: true },
    cancelled: { from: ["matched", "driver_arriving"], driverOnly: false },
  } as const;

  async function advanceTrip(
    tripId: number,
    userId: number,
    next: keyof typeof TRANSITIONS,
    now: number,
  ) {
    const trip = await mustTripFor(tripId, userId);
    const rule = TRANSITIONS[next];
    if (rule.driverOnly && trip.driverId !== userId)
      throw new RideError("forbidden", 403, "Only the driver can update this step.");
    if (next !== "cancelled" && awaitingConfirm(trip))
      throw new RideError(
        "awaiting_confirm",
        409,
        "Both of you need to confirm this Auto-Pilot ride first.",
      );
    const done = await db
      .update(rides)
      .set({
        status: next,
        updatedAt: now,
        ...(next === "cancelled" ? { cancelledBy: userId } : {}),
      })
      .where(and(eq(rides.id, tripId), inArray(rides.status, [...rule.from])))
      .returning({ id: rides.id });
    if (done.length === 0)
      throw new RideError(
        "bad_transition",
        409,
        `This trip is ${trip.status}; it cannot move to ${next}.`,
      );

    if (next === "cancelled") await releaseSource(trip, now);
  }

  /** One side confirms an Auto-Pilot match inside its window. */
  async function confirmTrip(tripId: number, userId: number, now: number) {
    const trip = await mustTripFor(tripId, userId);
    if (trip.confirmDeadline === null || trip.status !== "matched")
      throw new RideError("nothing_to_confirm", 409, "This ride does not need a confirmation.");
    if (now > trip.confirmDeadline)
      throw new RideError("confirm_late", 409, "Too late: the 1 minute to confirm has passed.");
    const col = trip.passengerId === userId ? rides.passengerConfirmedAt : rides.driverConfirmedAt;
    await db
      .update(rides)
      .set({
        ...(trip.passengerId === userId
          ? { passengerConfirmedAt: now }
          : { driverConfirmedAt: now }),
        updatedAt: now,
      })
      .where(and(eq(rides.id, tripId), eq(rides.status, "matched"), sql`${col} IS NULL`));
    return getTrip(tripId, userId);
  }

  /**
   * Auto-Pilot matches nobody (or only one person) confirmed in time are cancelled by the system.
   * Returns the trips that were cancelled, so the caller can notify people and retry rules.
   */
  async function expireUnconfirmed(now: number) {
    const due = await db
      .select()
      .from(rides)
      .where(
        and(
          eq(rides.status, "matched"),
          sql`${rides.confirmDeadline} IS NOT NULL AND ${rides.confirmDeadline} < ${now}`,
          sql`(${rides.passengerConfirmedAt} IS NULL OR ${rides.driverConfirmedAt} IS NULL)`,
        ),
      )
      .limit(50);
    const cancelled: TripRow[] = [];
    for (const t of due) {
      const done = await db
        .update(rides)
        .set({
          status: "cancelled",
          cancelReason: "no_response",
          cancelledBy: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(rides.id, t.id),
            eq(rides.status, "matched"),
            sql`(${rides.passengerConfirmedAt} IS NULL OR ${rides.driverConfirmedAt} IS NULL)`,
          ),
        )
        .returning({ id: rides.id });
      if (done.length === 0) continue;
      await releaseSource(t, now);
      cancelled.push(t);
    }
    return cancelled;
  }

  // ------------------------------------------------------------ chat

  async function listMessages(tripId: number, userId: number, afterId: number) {
    await mustTripFor(tripId, userId);
    return db
      .select()
      .from(rideMessages)
      .where(and(eq(rideMessages.rideId, tripId), gt(rideMessages.id, afterId)))
      .orderBy(asc(rideMessages.id))
      .limit(rideLimits.chatPageSize);
  }

  async function sendMessage(tripId: number, userId: number, body: string, now: number) {
    const trip = await mustTripFor(tripId, userId);
    if (!(ACTIVE as readonly string[]).includes(trip.status))
      throw new RideError("trip_over", 409, "This trip has ended, so the chat is closed.");
    const [row] = await db
      .insert(rideMessages)
      .values({ rideId: tripId, senderId: userId, body, createdAt: now })
      .returning();
    return row;
  }
  /**
   * Each side rates the other once per completed trip. The "already rated?" guard and the partner's
   * new score are one batch, so a double tap or a replayed request can never count twice.
   * Score = weighted rolling average (new rating weighs 1/5), rounded to one decimal, e.g. 4.8.
   */
  async function rateTrip(tripId: number, userId: number, rating: number) {
    const trip = await mustTripFor(tripId, userId);
    if (trip.status !== "completed")
      throw new RideError("invalid_state", 409, "You can only rate a completed trip.");
    const asPassenger = trip.passengerId === userId;
    const partnerId = asPassenger ? trip.driverId : trip.passengerId;
    const column = asPassenger ? "passenger_rating" : "driver_rating";
    const results = await d1.batch([
      d1
        .prepare(
          `UPDATE rides SET ${column} = ?1 WHERE id = ?2 AND status = 'completed' AND ${column} IS NULL`,
        )
        .bind(rating, tripId),
      d1
        .prepare(
          `UPDATE ride_users SET rating = ROUND((rating * 4 + ?1) / 5.0, 1)
           WHERE id = ?2 AND changes() = 1`,
        )
        .bind(rating, partnerId),
    ]);
    if (results[0].meta.changes !== 1)
      throw new RideError("already_rated", 409, "You already rated this trip.");
  }

  return {
    ensureProfile,
    getProfile,
    updatePhone,
    updateVehicle,
    createRequest,
    myOpenRequest,
    cancelRequest,
    requeueRequest,
    openRequestsForDriver,
    placeBid,
    myBids,
    declineBid,
    acceptRequestAsDriver,
    acceptBid,
    createOffer,
    listOffers,
    cancelOffer,
    bookSeat,
    currentTrips,
    getTrip,
    tripRow,
    advanceTrip,
    confirmTrip,
    expireUnconfirmed,
    listMessages,
    sendMessage,
    rateTrip,
  };
}

export type RidesRepo = ReturnType<typeof createRidesRepo>;

type RidesDb = ReturnType<typeof getDb>;

export const autopilotRepo = {
  findRuleById(db: RidesDb, ruleId: number) {
    return db.select().from(rideAutoPilotRules).where(eq(rideAutoPilotRules.id, ruleId)).get();
  },
  listRulesByOwner(db: RidesDb, ownerId: number, limit: number) {
    return db
      .select()
      .from(rideAutoPilotRules)
      .where(eq(rideAutoPilotRules.driverId, ownerId))
      .orderBy(desc(rideAutoPilotRules.createdAt))
      .limit(limit)
      .all();
  },
  countActiveRulesByOwner(db: RidesDb, ownerId: number, exceptRuleId?: number) {
    return db
      .select({ n: sql<number>`count(*)` })
      .from(rideAutoPilotRules)
      .where(
        and(
          eq(rideAutoPilotRules.driverId, ownerId),
          eq(rideAutoPilotRules.status, "active"),
          ...(exceptRuleId !== undefined ? [sql`${rideAutoPilotRules.id} <> ${exceptRuleId}`] : []),
        ),
      )
      .get();
  },
  insertRule(db: RidesDb, values: typeof rideAutoPilotRules.$inferInsert) {
    return db.insert(rideAutoPilotRules).values(values).returning().get();
  },
  updateRule(db: RidesDb, ruleId: number, patch: Partial<typeof rideAutoPilotRules.$inferInsert>) {
    return db
      .update(rideAutoPilotRules)
      .set(patch)
      .where(eq(rideAutoPilotRules.id, ruleId))
      .returning()
      .get();
  },
  async saveExtras(db: RidesDb, id: number, extrasJson: string, now: number) {
    await db
      .update(rideAutoPilotRules)
      .set({ pickupKeywordsJson: extrasJson, updatedAt: now })
      .where(eq(rideAutoPilotRules.id, id));
  },
  /** Moves an ACTIVE rule to a final state (never overwrites a rule the person paused or cancelled). */
  async finishActiveRule(
    db: RidesDb,
    id: number,
    patch: {
      status: "triggered" | "expired" | "cancelled";
      extrasJson: string;
      matchedRideId?: number | null;
    },
    now: number,
  ) {
    await db
      .update(rideAutoPilotRules)
      .set({
        status: patch.status,
        updatedAt: now,
        pickupKeywordsJson: patch.extrasJson,
        ...(patch.matchedRideId !== undefined ? { matchedRideId: patch.matchedRideId } : {}),
      })
      .where(and(eq(rideAutoPilotRules.id, id), eq(rideAutoPilotRules.status, "active")));
  },
  expireActiveRule(db: RidesDb, id: number, now: number) {
    return db
      .update(rideAutoPilotRules)
      .set({ status: "expired", updatedAt: now })
      .where(and(eq(rideAutoPilotRules.id, id), eq(rideAutoPilotRules.status, "active")));
  },
  loadActiveRules(db: RidesDb, limit: number, ruleId?: number) {
    const where =
      ruleId !== undefined
        ? and(eq(rideAutoPilotRules.id, ruleId), eq(rideAutoPilotRules.status, "active"))
        : eq(rideAutoPilotRules.status, "active");
    return db
      .select()
      .from(rideAutoPilotRules)
      .where(where)
      .orderBy(rideAutoPilotRules.createdAt)
      .limit(limit);
  },
  async rearmTriggeredRule(db: RidesDb, id: number, extrasJson: string, now: number) {
    await db
      .update(rideAutoPilotRules)
      .set({
        status: "active",
        matchedRideId: null,
        pickupKeywordsJson: extrasJson,
        updatedAt: now,
      })
      .where(and(eq(rideAutoPilotRules.id, id), eq(rideAutoPilotRules.status, "triggered")));
  },
  async retireTriggeredRule(db: RidesDb, id: number, extrasJson: string, now: number) {
    await db
      .update(rideAutoPilotRules)
      .set({ status: "expired", pickupKeywordsJson: extrasJson, updatedAt: now })
      .where(and(eq(rideAutoPilotRules.id, id), eq(rideAutoPilotRules.status, "triggered")));
  },
  listTriggeredRulesForRide(db: RidesDb, rideId: number) {
    return db
      .select()
      .from(rideAutoPilotRules)
      .where(
        and(
          eq(rideAutoPilotRules.matchedRideId, rideId),
          eq(rideAutoPilotRules.status, "triggered"),
        ),
      );
  },
  /** Owner-scoped status change; only an active or paused rule can change. */
  async setOwnedRuleStatus(
    db: RidesDb,
    ruleId: number,
    ownerId: number,
    status: "active" | "paused" | "cancelled",
    now: number,
  ) {
    const [row] = await db
      .update(rideAutoPilotRules)
      .set({ status, updatedAt: now })
      .where(
        and(
          eq(rideAutoPilotRules.id, ruleId),
          eq(rideAutoPilotRules.driverId, ownerId),
          inArray(rideAutoPilotRules.status, ["active", "paused"]),
        ),
      )
      .returning();
    return row;
  },
  findRideUserStudentId(db: RidesDb, rideUserId: number) {
    return db
      .select({ studentId: rideUsers.studentId })
      .from(rideUsers)
      .where(eq(rideUsers.id, rideUserId))
      .get();
  },
  listRideUsersByIds(db: RidesDb, ids: number[]) {
    return db.select().from(rideUsers).where(inArray(rideUsers.id, ids));
  },
  listPendingRequestsWithPassenger(db: RidesDb, now: number, limit: number, requestId?: number) {
    const where =
      requestId !== undefined
        ? and(
            eq(rideRequests.id, requestId),
            eq(rideRequests.status, "pending"),
            gte(rideRequests.expiresAt, now),
          )
        : and(eq(rideRequests.status, "pending"), gte(rideRequests.expiresAt, now));
    return db
      .select({ req: rideRequests, passenger: rideUsers })
      .from(rideRequests)
      .innerJoin(rideUsers, eq(rideUsers.id, rideRequests.passengerId))
      .where(where)
      .orderBy(desc(rideRequests.createdAt))
      .limit(limit);
  },
  async findActiveTripForBids(db: RidesDb, driverId: number, requestIds: number[]) {
    const [won] = await db
      .select({ id: rides.id, requestId: rides.requestId })
      .from(rides)
      .where(
        and(
          eq(rides.driverId, driverId),
          inArray(rides.requestId, requestIds),
          inArray(rides.status, ["matched", "driver_arriving", "in_progress"]),
        ),
      )
      .limit(1);
    return won;
  },
  listLivePendingBids(db: RidesDb, driverId: number, requestIds: number[]) {
    return db
      .select({ requestId: rideBids.requestId })
      .from(rideBids)
      .innerJoin(rideRequests, eq(rideRequests.id, rideBids.requestId))
      .where(
        and(
          eq(rideBids.driverId, driverId),
          inArray(rideBids.requestId, requestIds),
          eq(rideBids.status, "pending"),
          eq(rideRequests.status, "pending"),
        ),
      );
  },
  async findRequest(db: RidesDb, requestId: number) {
    const [req] = await db
      .select()
      .from(rideRequests)
      .where(eq(rideRequests.id, requestId))
      .limit(1);
    return req;
  },
  async findTripIdByRequest(db: RidesDb, requestId: number) {
    const [ride] = await db
      .select({ id: rides.id })
      .from(rides)
      .where(eq(rides.requestId, requestId))
      .limit(1);
    return ride;
  },
  listPendingBidsWithDriver(db: RidesDb, requestId: number) {
    return db
      .select({ bid: rideBids, driver: rideUsers })
      .from(rideBids)
      .innerJoin(rideUsers, eq(rideUsers.id, rideBids.driverId))
      .where(and(eq(rideBids.requestId, requestId), eq(rideBids.status, "pending")));
  },
};
