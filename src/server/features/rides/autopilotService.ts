/**
 * BACKEND / AUTO-PILOT ENGINE (driver AND passenger).
 *
 * DRIVER rule    "Uttara 170+ bike auto accept"  -> picks the BEST matching pending request
 *                (best fare per km, or highest fare) and accepts it, or places a fixed-fare bid.
 * PASSENGER rule "kal shokal 8 tay Uttara, cheapest" -> creates the request now, lets drivers bid, and at
 *                (scheduled time - 20 min) auto-accepts the best bid (cheapest / best rated / best value).
 *
 * The engine runs from four places, so a rule never has to wait for "the next request":
 *   1. when a request is created      (runDriverRules with requestId)
 *   2. when a rule is created         (runDriverRules / runPassengerRules with ruleId)
 *   3. a sweep every few seconds      (maybeSweep from routes.ts while any screen is polling)
 *   4. a cron trigger every minute    (runAutoPilotSweep from src/server/cron.ts): works with the app closed
 *
 * CONFIRMATION WINDOW (ride-app style): every match Auto-Pilot makes for someone who may be away is sent to
 * BOTH phones as a lock-screen push. Both people must tap Confirm within rideLimits.autoConfirmWindowMs
 * (1 minute). If either does not, runConfirmTimeouts cancels the ride, tells both, puts a passenger who did
 * confirm straight back in the queue, and re-arms the rule of whoever did confirm.
 *
 * Extra rule settings live as JSON inside `pickup_keywords_json` (the column is TEXT), so this version
 * needs NO database migration. See `RuleExtras`. Rules from the old version (no JSON) are expired.
 * `driver_id` on a rule is the OWNER of the rule, whether that person is acting as driver or passenger.
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { AREA_BY_ID, placeMatchesAreas, type RideArea } from "../../../shared/rideAreas";
import { findLandmark, roadKm, suggestFare, type Place } from "../../../shared/rideGeo";
import type {
  AutoPilotDraft,
  AutoPilotFareMode,
  AutoPilotRole,
  AutoPilotRule,
  AutoPilotStrategy,
} from "../../../shared/schemas/autopilot";
import { RIDE_FARE_MAX, type CreateRequestInput } from "../../../shared/schemas/rides";
import { webPushSender, type PushEnv } from "../../adapters/push";
import { getDb } from "../../db/client";
import { rideAutoPilotRules, rideBids, rideRequests, rideUsers, rides } from "../../db/schema";
import { rideLimits } from "../../limits";
import { pushSubscriptionsRepo } from "../../repos/pushSubscriptions";
import { createRidesRepo, RideError, servedTypes } from "../../repos/rides";

type AutoEnv = Env & PushEnv;
type Db = ReturnType<typeof drizzle>;
type RuleRow = typeof rideAutoPilotRules.$inferSelect;
type RequestRow = typeof rideRequests.$inferSelect;
type UserRow = typeof rideUsers.$inferSelect;
type RuleStatus = RuleRow["status"];
type TripRow = typeof rides.$inferSelect;
/** A passenger rule picks its driver this long before the ride time. */
const DECIDE_LEAD_MS = 20 * 60_000;
/** "Ride now" passenger rules wait this long for bids before choosing. */
const NOW_BID_WINDOW_MS = 90_000;

// ---------------------------------------------------------------- rule settings stored as JSON

export interface RuleExtras {
  v: 2;
  role: AutoPilotRole;
  destAreaIds: string[];
  pickupAreaIds: string[];
  sectors: string[];
  fareMode: AutoPilotFareMode | null;
  strategy: AutoPilotStrategy;
  isNow: boolean;
  scheduledAt?: number | null;
  /** passenger: the request this rule is watching */
  requestId?: number;
  /** passenger: never accept a bid above this */
  maxFareBdt?: number | null;
  /** passenger: do not choose before this time */
  decideAt?: number;
  noBidNotified?: boolean;
  /** driver (auto_bid): requests this rule has a live bid on */
  bidRequestIds?: number[];
  /** driver (auto_bid): requests whose bid was declined or lost; never bid on them again */
  deadBidRequestIds?: number[];
  /** short status line shown on the rule card */
  note?: string | null;
}
interface Loaded {
  row: RuleRow;
  ex: RuleExtras;
}

function parseExtras(row: RuleRow): RuleExtras | null {
  if (!row.pickupKeywordsJson) return null;
  try {
    const v: unknown = JSON.parse(row.pickupKeywordsJson);
    if (v && typeof v === "object" && !Array.isArray(v) && (v as { v?: unknown }).v === 2) {
      return v as RuleExtras;
    }
  } catch {
    // old-format row
  }
  return null;
}

function parseNames(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const areaNames = (ids: string[]) => ids.map((id) => AREA_BY_ID.get(id)?.name ?? id);

function toView(row: RuleRow): AutoPilotRule {
  const ex = parseExtras(row);
  return {
    id: row.id,
    role: ex?.role ?? "driver",
    summary: row.summary,
    transcript: row.rawTranscript,
    status: row.status,
    actionMode: row.actionMode,
    strategy: ex?.strategy ?? "best_value",
    destinationAreas: parseNames(row.destinationKeywordsJson),
    pickupAreas: ex ? areaNames(ex.pickupAreaIds) : [],
    sectors: ex?.sectors ?? [],
    rideType: row.rideType,
    fareMode: ex?.fareMode ?? null,
    fareBdt: row.minFareBdt,
    maxFareBdt: ex?.maxFareBdt ?? null,
    isNow: ex?.isNow ?? false,
    scheduledAt: ex?.scheduledAt ?? null,
    windowStartEpoch: row.windowStartEpoch,
    windowEndEpoch: row.windowEndEpoch,
    requestId: ex?.requestId ?? null,
    matchedRideId: row.matchedRideId,
    note: ex?.note ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function saveExtras(db: Db, id: number, ex: RuleExtras, now: number) {
  await db
    .update(rideAutoPilotRules)
    .set({ pickupKeywordsJson: JSON.stringify(ex), updatedAt: now })
    .where(eq(rideAutoPilotRules.id, id));
}

async function setNote(db: Db, l: Loaded, note: string | null, now: number) {
  if ((l.ex.note ?? null) === note) return;
  l.ex.note = note;
  await saveExtras(db, l.row.id, l.ex, now);
}

/** Moves an ACTIVE rule to a final state (never overwrites a rule the person paused or cancelled). */
async function finish(
  db: Db,
  l: Loaded,
  status: Extract<RuleStatus, "triggered" | "expired" | "cancelled">,
  now: number,
  opts: { rideId?: number | null; note?: string | null } = {},
) {
  l.ex.note = opts.note ?? null;
  await db
    .update(rideAutoPilotRules)
    .set({
      status,
      updatedAt: now,
      pickupKeywordsJson: JSON.stringify(l.ex),
      ...(opts.rideId !== undefined ? { matchedRideId: opts.rideId } : {}),
    })
    .where(and(eq(rideAutoPilotRules.id, l.row.id), eq(rideAutoPilotRules.status, "active")));
}

async function loadRules(db: Db, now: number, ruleId?: number): Promise<Loaded[]> {
  const where =
    ruleId !== undefined
      ? and(eq(rideAutoPilotRules.id, ruleId), eq(rideAutoPilotRules.status, "active"))
      : eq(rideAutoPilotRules.status, "active");
  const rows = await db
    .select()
    .from(rideAutoPilotRules)
    .where(where)
    .orderBy(rideAutoPilotRules.createdAt)
    .limit(300);
  const out: Loaded[] = [];
  for (const row of rows) {
    const ex = parseExtras(row);
    if (!ex) {
      // Old-version rule (its time/keyword parsing was unreliable): retire it instead of guessing.
      await db
        .update(rideAutoPilotRules)
        .set({ status: "expired", updatedAt: now })
        .where(and(eq(rideAutoPilotRules.id, row.id), eq(rideAutoPilotRules.status, "active")));
      continue;
    }
    out.push({ row, ex });
  }
  return out;
}

// ---------------------------------------------------------------- push

/** Lock-screen push to a ride user. Never throws: a failed push must not break a ride flow. */
async function notifyRideUser(
  env: AutoEnv,
  rideUserId: number,
  title: string,
  body: string,
  rideId: number | null,
): Promise<void> {
  try {
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return;
    const db = getDb(env.DB);
    const user = await db
      .select({ studentId: rideUsers.studentId })
      .from(rideUsers)
      .where(eq(rideUsers.id, rideUserId))
      .get();
    // studentId is "UL-<authUserId>" (see identity.ts)
    const match = user?.studentId.match(/^UL-(\d+)$/);
    if (!match) return;
    const subs = await pushSubscriptionsRepo(db).listForUsers([Number(match[1])]);
    if (subs.length === 0) return;
    const sender = webPushSender({
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
      subject: env.VAPID_SUBJECT,
    });
    await Promise.allSettled(
      subs.map((target) =>
        sender.send(target, { title, body, url: rideId ? `/rides?trip=${rideId}` : "/rides" }),
      ),
    );
  } catch (err) {
    console.error("autopilot push failed:", err instanceof Error ? err.message : err);
  }
}

/** Lock-screen push to both people of a fresh Auto-Pilot match: confirm within the window. */
export async function announceAutoMatch(
  env: AutoEnv,
  trip: { id: number; passengerId: number; driverId: number },
  route: string,
): Promise<void> {
  const secs = Math.round(rideLimits.autoConfirmWindowMs / 1000);
  await notifyRideUser(
    env,
    trip.driverId,
    "🤖 Auto-Pilot found a passenger",
    `${route} · Confirm within ${secs}s`,
    trip.id,
  );
  await notifyRideUser(
    env,
    trip.passengerId,
    "🚗 Driver found",
    `${route} · Confirm within ${secs}s`,
    trip.id,
  );
}

// ---------------------------------------------------------------- DRIVER engine

function driverRuleMatches(l: Loaded, req: RequestRow, now: number): boolean {
  const { row, ex } = l;
  // For a scheduled ride the ride's own time is what counts, not the moment we happen to check.
  const t = req.scheduledAt ?? now;
  // No time said: only rides due soon, so a booking days ahead never makes the driver "busy" until then.
  if (
    row.windowStartEpoch === null &&
    row.windowEndEpoch === null &&
    t > now + rideLimits.autoNoWindowHorizonMs
  )
    return false;
  if (row.windowStartEpoch !== null && t < row.windowStartEpoch) return false;
  if (row.windowEndEpoch !== null && t > row.windowEndEpoch) return false;
  if (row.minFareBdt !== null) {
    // auto_bid may counter requests that offer up to 40% less; auto_accept needs the full fare.
    const floor = row.actionMode === "auto_bid" ? Math.ceil(row.minFareBdt * 0.6) : row.minFareBdt;
    if (req.offeredFareBdt < floor) return false;
  }
  const dest: Place = {
    label: req.destinationLabel,
    lat: req.destinationLat,
    lng: req.destinationLng,
  };
  if (!placeMatchesAreas(ex.destAreaIds, ex.sectors, dest)) return false;
  const from: Place = { label: req.pickupLabel, lat: req.pickupLat, lng: req.pickupLng };
  return placeMatchesAreas(ex.pickupAreaIds, [], from);
}

/** Higher = better for the driver. Passenger rating is only a tie-breaker. */
function driverScore(strategy: AutoPilotStrategy, req: RequestRow, passenger: UserRow): number {
  const base =
    strategy === "highest_fare"
      ? req.offeredFareBdt
      : req.offeredFareBdt / Math.max(req.distanceKm, 1);
  return base + passenger.rating * 0.01;
}

/** Evaluates active driver rules against pending requests. Never throws. */
export async function runDriverRules(
  env: AutoEnv,
  now: number,
  opts: { ruleId?: number; requestId?: number } = {},
): Promise<{ rideId?: number }> {
  let firstRide: number | undefined;
  try {
    const db = drizzle(env.DB);
    const repo = createRidesRepo(env.DB);

    const loaded = (await loadRules(db, now, opts.ruleId)).filter((l) => l.ex.role === "driver");
    const live: Loaded[] = [];
    for (const l of loaded) {
      if (l.row.windowEndEpoch !== null && now > l.row.windowEndEpoch) {
        await finish(db, l, "expired", now, { note: "Time window shesh hoye geche." });
      } else {
        live.push(l);
      }
    }
    if (live.length === 0) return {};

    const owners = [...new Set(live.map((l) => l.row.driverId))];
    const drivers = new Map(
      (await db.select().from(rideUsers).where(inArray(rideUsers.id, owners))).map((u) => [
        u.id,
        u,
      ]),
    );

    const pendingWhere =
      opts.requestId !== undefined
        ? and(
            eq(rideRequests.id, opts.requestId),
            eq(rideRequests.status, "pending"),
            gte(rideRequests.expiresAt, now),
          )
        : and(eq(rideRequests.status, "pending"), gte(rideRequests.expiresAt, now));
    const pending = await db
      .select({ req: rideRequests, passenger: rideUsers })
      .from(rideRequests)
      .innerJoin(rideUsers, eq(rideUsers.id, rideRequests.passengerId))
      .where(pendingWhere)
      .orderBy(desc(rideRequests.createdAt))
      .limit(200);

    for (const l of live) {
      try {
        const driver = drivers.get(l.row.driverId);
        if (!driver) continue;

        // 1) Did one of this rule's counter-fare bids get accepted? (The accept itself already pushed
        //    both phones with the confirm timer, see routes.ts.) Then forget bids that can no longer win.
        const bidIds = l.ex.bidRequestIds ?? [];
        if (l.row.actionMode === "auto_bid" && bidIds.length > 0) {
          const [won] = await db
            .select({ id: rides.id, requestId: rides.requestId })
            .from(rides)
            .where(
              and(
                eq(rides.driverId, driver.id),
                inArray(rides.requestId, bidIds),
                inArray(rides.status, ["matched", "driver_arriving", "in_progress"]),
              ),
            )
            .limit(1);
          if (won) {
            await finish(db, l, "triggered", now, {
              rideId: won.id,
              note: "Passenger tomar bid accept koreche! 1 minute er moddhe confirm koro.",
            });
            continue;
          }
          const live = await db
            .select({ requestId: rideBids.requestId })
            .from(rideBids)
            .innerJoin(rideRequests, eq(rideRequests.id, rideBids.requestId))
            .where(
              and(
                eq(rideBids.driverId, driver.id),
                inArray(rideBids.requestId, bidIds),
                eq(rideBids.status, "pending"),
                eq(rideRequests.status, "pending"),
              ),
            );
          const keep = live.map((b) => b.requestId);
          if (keep.length !== bidIds.length) {
            // Remember the dead ones too (so they are never bid on again), but only count live ones.
            l.ex.deadBidRequestIds = [
              ...new Set([
                ...(l.ex.deadBidRequestIds ?? []),
                ...bidIds.filter((id) => !keep.includes(id)),
              ]),
            ].slice(-50);
            l.ex.bidRequestIds = keep;
            await saveExtras(db, l.row.id, l.ex, now);
          }
        }

        // 2) Can this driver serve anything right now?
        if (!driver.vehicleType) {
          await setNote(db, l, "Vehicle add kora nai. Driver mode e vehicle add koro.", now);
          continue;
        }
        const types = servedTypes(driver.vehicleType).filter(
          (t) => l.row.rideType === null || t === l.row.rideType,
        );
        const ranked = pending
          .filter(
            ({ req }) =>
              req.passengerId !== driver.id &&
              types.includes(req.rideType) &&
              driverRuleMatches(l, req, now),
          )
          .sort(
            (a, b) =>
              driverScore(l.ex.strategy, b.req, b.passenger) -
              driverScore(l.ex.strategy, a.req, a.passenger),
          );
        if (ranked.length === 0) continue;

        // 3) Try the best few, best first.
        for (const { req } of ranked.slice(0, 3)) {
          const need = l.row.minFareBdt;
          try {
            if (l.row.actionMode === "auto_bid" && need !== null && req.offeredFareBdt < need) {
              const done = l.ex.bidRequestIds ?? [];
              if (done.includes(req.id) || (l.ex.deadBidRequestIds ?? []).includes(req.id))
                continue;
              if (done.length >= rideLimits.autoMaxLiveBids) break;
              await repo.placeBid(
                req.id,
                driver.id,
                { counterFareBdt: need, note: "Auto-Pilot bid" },
                now,
                { auto: true },
              );
              l.ex.bidRequestIds = [...done, req.id];
              l.ex.note = `Bid pathano hoyeche: ৳${need}`;
              await saveExtras(db, l.row.id, l.ex, now);
              continue;
            }
            if (need !== null && req.offeredFareBdt < need) continue;
            const rideId = await repo.acceptRequestAsDriver(req.id, driver.id, now, { auto: true });
            await finish(db, l, "triggered", now, {
              rideId,
              note: "Ride match hoyeche. 1 minute er moddhe confirm koro, na hole cancel hobe.",
            });
            const route = `${req.pickupLabel} → ${req.destinationLabel} · ৳${req.offeredFareBdt}`;
            await announceAutoMatch(
              env,
              { id: rideId, passengerId: req.passengerId, driverId: driver.id },
              route,
            );
            if (opts.requestId === req.id) firstRide = rideId;
            break;
          } catch (err) {
            if (!(err instanceof RideError)) throw err;
            // Someone else got it first, or this passenger is already on another trip.
            if (
              err.code === "not_pending" ||
              err.code === "bid_declined" ||
              err.code === "passenger_busy"
            )
              continue;
            await setNote(db, l, err.message, now); // e.g. driver_busy: retried automatically on the next sweep
            break;
          }
        }
      } catch (err) {
        console.error(
          `autopilot driver rule ${l.row.id} failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  } catch (err) {
    console.error("autopilot driver run failed:", err instanceof Error ? err.message : err);
  }
  return { rideId: firstRide };
}

// ---------------------------------------------------------------- PASSENGER engine

/** Lower = better for the passenger. */
function bidRank(strategy: AutoPilotStrategy, fare: number, rating: number): number {
  if (strategy === "best_rated") return -rating * 10_000 + fare;
  if (strategy === "best_value") return fare / Math.max(0.5, 1 + 0.1 * (rating - 4));
  return fare - rating * 0.01; // lowest_fare: cheapest wins, rating breaks ties
}

/** Evaluates active passenger rules: at decision time, accepts the best driver bid. Never throws. */
export async function runPassengerRules(
  env: AutoEnv,
  now: number,
  opts: { ruleId?: number; requestId?: number } = {},
): Promise<void> {
  try {
    const db = drizzle(env.DB);
    const repo = createRidesRepo(env.DB);
    const rules = (await loadRules(db, now, opts.ruleId)).filter(
      (l) =>
        l.ex.role === "passenger" &&
        l.ex.requestId !== undefined &&
        (opts.requestId === undefined || l.ex.requestId === opts.requestId),
    );
    for (const l of rules) {
      try {
        const ownerId = l.row.driverId;
        const requestId = l.ex.requestId as number;
        const [req] = await db
          .select()
          .from(rideRequests)
          .where(eq(rideRequests.id, requestId))
          .limit(1);
        if (!req || req.status === "cancelled") {
          await finish(db, l, "cancelled", now, { note: "Request cancel hoyeche." });
          continue;
        }
        if (req.status === "matched") {
          const [ride] = await db
            .select({ id: rides.id })
            .from(rides)
            .where(eq(rides.requestId, requestId))
            .limit(1);
          await finish(db, l, "triggered", now, {
            rideId: ride?.id ?? null,
            note: "Ride confirm hoyeche.",
          });
          continue;
        }
        if (req.status === "expired" || req.expiresAt < now) {
          await finish(db, l, "expired", now, {
            note: "Kono driver pawa jay ni, request expire hoyeche.",
          });
          await notifyRideUser(
            env,
            ownerId,
            "😕 No driver found",
            `${req.pickupLabel} → ${req.destinationLabel}`,
            null,
          );
          continue;
        }
        if (now < (l.ex.decideAt ?? 0)) continue; // still collecting bids

        const bids = await db
          .select({ bid: rideBids, driver: rideUsers })
          .from(rideBids)
          .innerJoin(rideUsers, eq(rideUsers.id, rideBids.driverId))
          .where(and(eq(rideBids.requestId, requestId), eq(rideBids.status, "pending")));
        const cap = l.ex.maxFareBdt ?? null;
        const eligible = bids
          .filter((b) => cap === null || b.bid.counterFareBdt <= cap)
          .sort(
            (a, b) =>
              bidRank(l.ex.strategy, a.bid.counterFareBdt, a.driver.rating) -
                bidRank(l.ex.strategy, b.bid.counterFareBdt, b.driver.rating) ||
              a.bid.createdAt - b.bid.createdAt,
          );

        if (eligible.length === 0) {
          if (!l.ex.noBidNotified) {
            l.ex.noBidNotified = true;
            l.ex.note =
              bids.length > 0
                ? `Bid ashche, kintu sob tomar max ৳${cap} er cheye beshi. Manually dekho.`
                : "Ekhono kono driver bid kore ni. Bid ashle auto-confirm hobe.";
            await saveExtras(db, l.row.id, l.ex, now);
            await notifyRideUser(env, ownerId, "⏳ Auto-Pilot waiting", l.ex.note, null);
          }
          continue;
        }

        for (const { bid, driver } of eligible) {
          try {
            const rideId = await repo.acceptBid(bid.id, ownerId, now, { auto: true });
            await finish(db, l, "triggered", now, {
              rideId,
              note: `${driver.name} (৳${bid.counterFareBdt}) pick kora hoyeche. 1 minute er moddhe confirm koro.`,
            });
            const route = `${req.pickupLabel} → ${req.destinationLabel} · ৳${bid.counterFareBdt}`;
            await announceAutoMatch(
              env,
              { id: rideId, passengerId: ownerId, driverId: driver.id },
              route,
            );
            break;
          } catch (err) {
            if (!(err instanceof RideError)) throw err; // driver busy / bid gone: try the next best
          }
        }
      } catch (err) {
        console.error(
          `autopilot passenger rule ${l.row.id} failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  } catch (err) {
    console.error("autopilot passenger run failed:", err instanceof Error ? err.message : err);
  }
}

// ---------------------------------------------------------------- sweep

// ---------------------------------------------------------------- confirmation timeouts

/** Re-arms a rule after its match fell through because the OTHER person did not go ahead. */
async function rearm(db: Db, row: RuleRow, ex: RuleExtras, now: number, note: string) {
  ex.note = note;
  await db
    .update(rideAutoPilotRules)
    .set({
      status: "active",
      matchedRideId: null,
      pickupKeywordsJson: JSON.stringify(ex),
      updatedAt: now,
    })
    .where(and(eq(rideAutoPilotRules.id, row.id), eq(rideAutoPilotRules.status, "triggered")));
}

async function retire(db: Db, row: RuleRow, ex: RuleExtras, now: number, note: string) {
  ex.note = note;
  await db
    .update(rideAutoPilotRules)
    .set({ status: "expired", pickupKeywordsJson: JSON.stringify(ex), updatedAt: now })
    .where(and(eq(rideAutoPilotRules.id, row.id), eq(rideAutoPilotRules.status, "triggered")));
}

/**
 * An Auto-Pilot match fell through: nobody confirmed in time (`timeout`) or one person tapped Decline
 * (`declined`). `passengerOk` / `driverOk` = that person still wants a ride, so:
 *  - a passenger who still wants it is put back in the queue with a fresh copy of the request,
 *  - the rule of whoever still wants it is re-armed; the rule of whoever dropped out is retired,
 *  - both phones get a push saying what happened.
 */
export async function afterAutoMatchFailed(
  env: AutoEnv,
  t: TripRow,
  now: number,
  outcome: { passengerOk: boolean; driverOk: boolean; reason: "timeout" | "declined" },
): Promise<void> {
  const db = drizzle(env.DB);
  const repo = createRidesRepo(env.DB);
  const { passengerOk, driverOk } = outcome;
  const declined = outcome.reason === "declined";
  const route = `${t.pickupLabel} → ${t.destinationLabel}`;
  const droppedOut = declined ? "You declined it." : "You didn't confirm within 1 minute.";
  const otherSide = (who: "Driver" | "Passenger") =>
    declined ? `🔄 ${who} declined` : `🔄 ${who} didn't confirm`;

  const newRequestId =
    passengerOk && t.requestId !== null ? await repo.requeueRequest(t.requestId, now) : null;

  await notifyRideUser(
    env,
    t.passengerId,
    passengerOk ? otherSide("Driver") : "⏱ Ride cancelled",
    passengerOk
      ? newRequestId
        ? `${route} · Finding you another driver.`
        : `${route} · Please request again.`
      : `${route} · ${droppedOut}`,
    null,
  );
  await notifyRideUser(
    env,
    t.driverId,
    driverOk ? otherSide("Passenger") : "⏱ Ride cancelled",
    driverOk ? `${route} · Auto-Pilot keeps looking.` : `${route} · ${droppedOut}`,
    null,
  );

  const linked = await db
    .select()
    .from(rideAutoPilotRules)
    .where(
      and(eq(rideAutoPilotRules.matchedRideId, t.id), eq(rideAutoPilotRules.status, "triggered")),
    );
  const gone = declined
    ? "Tumi decline korecho, tai rule bondho holo."
    : "1 minute e confirm koro nai, tai ride cancel hoyeche.";
  for (const row of linked) {
    const ex = parseExtras(row);
    if (!ex) continue;
    if (ex.role === "driver") {
      if (driverOk) await rearm(db, row, ex, now, "Passenger confirm kore nai. Abar ride khujchi.");
      else await retire(db, row, ex, now, gone);
    } else if (passengerOk && newRequestId !== null) {
      ex.requestId = newRequestId;
      ex.noBidNotified = false;
      const at = ex.scheduledAt ?? null;
      ex.decideAt =
        at !== null && !ex.isNow
          ? Math.max(now + 2 * 60_000, at - DECIDE_LEAD_MS)
          : now + NOW_BID_WINDOW_MS;
      await rearm(db, row, ex, now, "Driver confirm kore nai. Notun driver khujchi.");
    } else {
      await retire(
        db,
        row,
        ex,
        now,
        passengerOk ? "Driver confirm kore nai. Abar request koro." : gone,
      );
    }
  }
}

/** Cancels Auto-Pilot matches not confirmed by both people in time, then handles each one. Never throws. */
export async function runConfirmTimeouts(env: AutoEnv, now: number): Promise<void> {
  try {
    const cancelled: TripRow[] = await createRidesRepo(env.DB).expireUnconfirmed(now);
    for (const t of cancelled) {
      try {
        await afterAutoMatchFailed(env, t, now, {
          passengerOk: t.passengerConfirmedAt !== null,
          driverOk: t.driverConfirmedAt !== null,
          reason: "timeout",
        });
      } catch (err) {
        console.error(
          `autopilot timeout for ride ${t.id} failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  } catch (err) {
    console.error("autopilot timeouts failed:", err instanceof Error ? err.message : err);
  }
}

/** Full pass: timeouts first (they may re-arm rules), then every active rule. Idempotent. */
export async function runAutoPilotSweep(env: AutoEnv, now = Date.now()): Promise<void> {
  await runConfirmTimeouts(env, now);
  await runDriverRules(env, now);
  await runPassengerRules(env, now);
}

let lastSweepAt = 0;
let sweeping = false;
/** Cheap throttle so polling screens can trigger a sweep without piling them up. */
export async function maybeSweep(env: AutoEnv, minGapMs = 8_000): Promise<void> {
  const now = Date.now();
  if (sweeping || now - lastSweepAt < minGapMs) return;
  sweeping = true;
  lastSweepAt = now;
  try {
    await runAutoPilotSweep(env, now);
  } finally {
    sweeping = false;
  }
}

// ---------------------------------------------------------------- create / list / update

export async function listAutoPilotRules(
  d1: D1Database,
  ownerId: number,
): Promise<AutoPilotRule[]> {
  const db = drizzle(d1);
  const rows = await db
    .select()
    .from(rideAutoPilotRules)
    .where(eq(rideAutoPilotRules.driverId, ownerId))
    .orderBy(desc(rideAutoPilotRules.createdAt))
    .limit(20);
  return rows.map(toView);
}

export async function updateAutoPilotRuleStatus(
  d1: D1Database,
  ruleId: number,
  ownerId: number,
  status: "active" | "paused" | "cancelled",
  now: number,
): Promise<AutoPilotRule | null> {
  const db = drizzle(d1);
  if (status === "active") {
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)` })
      .from(rideAutoPilotRules)
      .where(
        and(
          eq(rideAutoPilotRules.driverId, ownerId),
          eq(rideAutoPilotRules.status, "active"),
          sql`${rideAutoPilotRules.id} <> ${ruleId}`,
        ),
      );
    if (n >= rideLimits.autoMaxActiveRules)
      throw new RideError(
        "too_many_rules",
        409,
        `Maximum ${rideLimits.autoMaxActiveRules} ta active Auto-Pilot rule rakha jay. Ager gulo pause ba cancel koro.`,
      );
  }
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
  if (!row) return null;
  // A passenger rule created its request: cancelling the rule takes the request down with it.
  const ex = parseExtras(row);
  if (status === "cancelled" && ex?.role === "passenger" && ex.requestId !== undefined) {
    try {
      await createRidesRepo(d1).cancelRequest(ex.requestId, ownerId, now);
    } catch (err) {
      if (!(err instanceof RideError)) throw err; // already matched / cancelled: nothing to undo
    }
  }
  return toView(row);
}

function areaPlace(area: RideArea, sectors: string[]): Place {
  if (area.id === "nsu") {
    return (
      findLandmark("NSU Main Gate, Bashundhara") ?? {
        label: "NSU Main Gate, Bashundhara",
        lat: area.lat,
        lng: area.lng,
      }
    );
  }
  const sector = sectors[0];
  if (sector) {
    const label = `${area.name} Sector ${sector}`;
    return findLandmark(label) ?? { label, lat: area.lat, lng: area.lng };
  }
  return { label: area.name, lat: area.lat, lng: area.lng };
}

/** Saves a reviewed draft as a rule and immediately lets the engine act on it. */
export async function createRuleFromDraft(
  env: AutoEnv,
  ownerId: number,
  draft: AutoPilotDraft,
  now: number,
): Promise<AutoPilotRule> {
  const db = drizzle(env.DB);
  const repo = createRidesRepo(env.DB);

  const open = await db
    .select({ id: rideAutoPilotRules.id })
    .from(rideAutoPilotRules)
    .where(and(eq(rideAutoPilotRules.driverId, ownerId), eq(rideAutoPilotRules.status, "active")));
  if (open.length >= rideLimits.autoMaxActiveRules) {
    throw new RideError(
      "too_many_rules",
      409,
      `Maximum ${rideLimits.autoMaxActiveRules} ta active Auto-Pilot rule rakha jay. Ager gulo cancel koro.`,
    );
  }

  const dest = draft.destinationAreaIds.filter((id) => AREA_BY_ID.has(id));
  const pickupIds = draft.pickupAreaIds.filter((id) => AREA_BY_ID.has(id));
  const ex: RuleExtras = {
    v: 2,
    role: draft.role,
    destAreaIds: dest,
    pickupAreaIds: pickupIds,
    sectors: draft.sectors,
    fareMode: draft.fareMode,
    strategy: draft.strategy,
    isNow: draft.isNow,
    scheduledAt: draft.scheduledAt,
  };
  const names = JSON.stringify(areaNames(dest));

  // ------------------------------------------------------------ passenger
  if (draft.role === "passenger") {
    const destArea = AREA_BY_ID.get(dest[0] ?? "");
    const pickupArea = AREA_BY_ID.get(pickupIds[0] ?? "nsu");
    if (!destArea || !pickupArea) {
      throw new RideError(
        "no_destination",
        400,
        "Kothay jabe seta bujhte parlam. Jayga er naam bolo (e.g. Uttara, Mirpur).",
      );
    }
    const pickup = areaPlace(pickupArea, []);
    const destination = areaPlace(destArea, draft.sectors);
    const kind = draft.rideType ?? "bike";
    const offered = draft.fareBdt ?? suggestFare(kind, roadKm(pickup, destination));
    ex.maxFareBdt = draft.fareBdt ?? Math.min(RIDE_FARE_MAX, Math.round((offered * 1.3) / 5) * 5);
    const scheduled = !draft.isNow && draft.scheduledAt !== null;
    ex.decideAt = scheduled
      ? Math.max(now + 2 * 60_000, (draft.scheduledAt as number) - DECIDE_LEAD_MS)
      : now + NOW_BID_WINDOW_MS;

    const input: CreateRequestInput = {
      pickup,
      destination,
      rideType: kind,
      timingMode: scheduled ? "schedule" : "now",
      scheduledAt: scheduled ? (draft.scheduledAt as number) : undefined,
      offeredFareBdt: offered,
    };
    const requestId = await repo.createRequest(ownerId, input, now); // throws if one is already open
    ex.requestId = requestId;
    ex.note = "Request create hoyeche. Driver der bid er jonno wait kora hocche.";

    const [row] = await db
      .insert(rideAutoPilotRules)
      .values({
        driverId: ownerId,
        rawTranscript: draft.transcript,
        summary: draft.summary,
        destinationKeywordsJson: names,
        pickupKeywordsJson: JSON.stringify(ex),
        minFareBdt: offered,
        rideType: kind,
        windowStartEpoch: null,
        windowEndEpoch: null,
        actionMode: "auto_accept",
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    // A driver's rule may take it right away; the passenger is in the app right now, so their side counts
    // as confirmed and only the driver has the 1-minute confirm.
    const instant = await runDriverRules(env, now, { requestId });
    if (instant.rideId !== undefined)
      await repo.confirmTrip(instant.rideId, ownerId, now).catch(() => undefined);
    await runPassengerRules(env, now, { ruleId: row.id });
    const [fresh] = await db
      .select()
      .from(rideAutoPilotRules)
      .where(eq(rideAutoPilotRules.id, row.id))
      .limit(1);
    return toView(fresh ?? row);
  }

  // ------------------------------------------------------------ driver
  const me = await repo.getProfile(ownerId);
  if (!me?.vehicleType) {
    throw new RideError(
      "no_vehicle",
      403,
      "Age Driver mode e vehicle add koro, tarpor Auto-Pilot chalu hobe.",
    );
  }
  const hasCondition =
    dest.length > 0 ||
    pickupIds.length > 0 ||
    draft.sectors.length > 0 ||
    draft.fareBdt !== null ||
    draft.windowStartEpoch !== null;
  if (!hasCondition) {
    throw new RideError(
      "rule_too_broad",
      400,
      "Kono condition nai: ei rule sob ride accept kore felbe. Jayga, fare ba somoy bolo.",
    );
  }
  if (draft.windowEndEpoch !== null && draft.windowEndEpoch < now) {
    throw new RideError("past_time", 400, "Rule er somoy already chole gese.");
  }
  ex.note = "Rule chalu. Match korle auto kaj korbe.";

  const [row] = await db
    .insert(rideAutoPilotRules)
    .values({
      driverId: ownerId,
      rawTranscript: draft.transcript,
      summary: draft.summary,
      destinationKeywordsJson: names,
      pickupKeywordsJson: JSON.stringify(ex),
      minFareBdt: draft.fareBdt,
      rideType: draft.rideType,
      windowStartEpoch: draft.windowStartEpoch,
      windowEndEpoch: draft.windowEndEpoch,
      actionMode: draft.actionMode,
      status: "active",
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await runDriverRules(env, now, { ruleId: row.id }); // also checks requests that already exist
  const [fresh] = await db
    .select()
    .from(rideAutoPilotRules)
    .where(eq(rideAutoPilotRules.id, row.id))
    .limit(1);
  return toView(fresh ?? row);
}
