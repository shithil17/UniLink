import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/**
 * DATABASE: Rides & Bus module (7 tables). Migrations: 0020_rides_module, 0021_rides_confirm_ratings, 0026_ride_autopilot_rules.
 *
 *   ride_users            ride profile per signed-in student (passenger and/or driver)
 *   ride_requests         passenger demand ("I need a ride, I offer ৳X")
 *   ride_bids             driver counter-fares on a request
 *   ride_offers           proactive driver supply (seat sharing)
 *   rides                 confirmed trips (from a request OR a seat booked on an offer)
 *   ride_messages         in-trip chat
 *   ride_auto_pilot_rules AI Auto-Pilot driver rules
 *
 * Times are UTC epoch ms. Money is whole BDT (integer). Coordinates are WGS84 degrees.
 * `ride_users` is separate from the auth `users` table on purpose: a profile is created on first
 * use from the session user (see src/server/features/rides/identity.ts).
 */

export const rideUsers = sqliteTable("ride_users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  studentId: text("student_id").notNull().unique(),
  email: text("email").notNull().unique(),
  phone: text("phone").notNull(),
  // Null = passenger-only. A driver has a vehicle: bike serves bike rides, car serves car + shared.
  vehicleType: text("vehicle_type", { enum: ["bike", "car"] }),
  vehicleModel: text("vehicle_model"),
  plateNumber: text("plate_number"),
  rating: real("rating").notNull().default(5),
  createdAt: integer("created_at").notNull(),
});

export const rideRequests = sqliteTable(
  "ride_requests",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    passengerId: integer("passenger_id")
      .notNull()
      .references(() => rideUsers.id, { onDelete: "cascade" }),
    pickupLabel: text("pickup_label").notNull(),
    pickupLat: real("pickup_lat").notNull(),
    pickupLng: real("pickup_lng").notNull(),
    destinationLabel: text("destination_label").notNull(),
    destinationLat: real("destination_lat").notNull(),
    destinationLng: real("destination_lng").notNull(),
    distanceKm: real("distance_km").notNull(),
    rideType: text("ride_type", { enum: ["bike", "car", "shared"] }).notNull(),
    timingMode: text("timing_mode", { enum: ["now", "schedule"] }).notNull(),
    // Only set when timingMode = 'schedule'.
    scheduledAt: integer("scheduled_at"),
    offeredFareBdt: integer("offered_fare_bdt").notNull(),
    status: text("status", { enum: ["pending", "matched", "cancelled", "expired"] })
      .notNull()
      .default("pending"),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("ride_requests_feed_idx").on(t.status, t.rideType, t.createdAt),
    index("ride_requests_passenger_idx").on(t.passengerId, t.status),
  ],
);

export const rideBids = sqliteTable(
  "ride_bids",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    requestId: integer("request_id")
      .notNull()
      .references(() => rideRequests.id, { onDelete: "cascade" }),
    driverId: integer("driver_id")
      .notNull()
      .references(() => rideUsers.id, { onDelete: "cascade" }),
    counterFareBdt: integer("counter_fare_bdt").notNull(),
    note: text("note"),
    status: text("status", { enum: ["pending", "accepted", "declined"] })
      .notNull()
      .default("pending"),
    // 1 = placed by the driver's Auto-Pilot rule, so winning it needs the driver to confirm.
    isAuto: integer("is_auto", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    // One live bid per driver per request; a re-bid updates this row.
    uniqueIndex("ride_bids_request_driver_uq").on(t.requestId, t.driverId),
    index("ride_bids_driver_idx").on(t.driverId, t.status),
  ],
);

export const rideOffers = sqliteTable(
  "ride_offers",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    driverId: integer("driver_id")
      .notNull()
      .references(() => rideUsers.id, { onDelete: "cascade" }),
    originLabel: text("origin_label").notNull(),
    originLat: real("origin_lat").notNull(),
    originLng: real("origin_lng").notNull(),
    destinationLabel: text("destination_label").notNull(),
    destinationLat: real("destination_lat").notNull(),
    destinationLng: real("destination_lng").notNull(),
    distanceKm: real("distance_km").notNull(),
    vehicleType: text("vehicle_type", { enum: ["bike", "car"] }).notNull(),
    seatsTotal: integer("seats_total").notNull(),
    seatsAvailable: integer("seats_available").notNull(),
    departureAt: integer("departure_at").notNull(),
    perSeatFareBdt: integer("per_seat_fare_bdt").notNull(),
    note: text("note"),
    status: text("status", { enum: ["open", "full", "cancelled", "completed"] })
      .notNull()
      .default("open"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("ride_offers_feed_idx").on(t.status, t.departureAt),
    index("ride_offers_driver_idx").on(t.driverId, t.status),
    // Seat counter: a single guarded UPDATE decrements it, the CHECK is the backstop.
    check(
      "ride_offers_seats_chk",
      sql`${t.seatsAvailable} >= 0 AND ${t.seatsAvailable} <= ${t.seatsTotal}`,
    ),
  ],
);

export const rides = sqliteTable(
  "rides",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // Exactly one of requestId / offerId is set (see CHECK below).
    requestId: integer("request_id").references(() => rideRequests.id, { onDelete: "set null" }),
    offerId: integer("offer_id").references(() => rideOffers.id, { onDelete: "set null" }),
    passengerId: integer("passenger_id")
      .notNull()
      .references(() => rideUsers.id, { onDelete: "cascade" }),
    driverId: integer("driver_id")
      .notNull()
      .references(() => rideUsers.id, { onDelete: "cascade" }),
    agreedFareBdt: integer("agreed_fare_bdt").notNull(),
    // Snapshot of the route so a trip still reads correctly if its request/offer is removed.
    rideType: text("ride_type", { enum: ["bike", "car", "shared"] }).notNull(),
    pickupLabel: text("pickup_label").notNull(),
    pickupLat: real("pickup_lat").notNull(),
    pickupLng: real("pickup_lng").notNull(),
    destinationLabel: text("destination_label").notNull(),
    destinationLat: real("destination_lat").notNull(),
    destinationLng: real("destination_lng").notNull(),
    distanceKm: real("distance_km").notNull(),
    scheduledAt: integer("scheduled_at"),
    status: text("status", {
      enum: ["matched", "driver_arriving", "in_progress", "completed", "cancelled"],
    })
      .notNull()
      .default("matched"),
    cancelledBy: integer("cancelled_by").references(() => rideUsers.id),
    // "no_response": an Auto-Pilot match nobody confirmed in time (system cancel, cancelledBy null).
    cancelReason: text("cancel_reason", { enum: ["no_response"] }),
    // One rating per side per trip (null = not rated yet).
    passengerRating: integer("passenger_rating"),
    driverRating: integer("driver_rating"),
    // Auto-Pilot matches must be confirmed by both people before this instant, else they auto-cancel.
    // Null = a manual match, nothing to confirm.
    confirmDeadline: integer("confirm_deadline"),
    passengerConfirmedAt: integer("passenger_confirmed_at"),
    driverConfirmedAt: integer("driver_confirmed_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    // A request can only ever become one ride: this is what makes "accept" race-safe.
    uniqueIndex("rides_request_uq").on(t.requestId),
    index("rides_passenger_idx").on(t.passengerId, t.status),
    index("rides_driver_idx").on(t.driverId, t.status),
    index("rides_confirm_idx").on(t.status, t.confirmDeadline),
    check("rides_source_chk", sql`(${t.requestId} IS NULL) <> (${t.offerId} IS NULL)`),
  ],
);

export const rideMessages = sqliteTable(
  "ride_messages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    rideId: integer("ride_id")
      .notNull()
      .references(() => rides.id, { onDelete: "cascade" }),
    senderId: integer("sender_id")
      .notNull()
      .references(() => rideUsers.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("ride_messages_ride_idx").on(t.rideId, t.id)],
);

export const rideAutoPilotRules = sqliteTable(
  "ride_auto_pilot_rules",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    driverId: integer("driver_id")
      .notNull()
      .references(() => rideUsers.id, { onDelete: "cascade" }),
    rawTranscript: text("raw_transcript").notNull(),
    summary: text("summary").notNull(),
    destinationKeywordsJson: text("destination_keywords_json").notNull().default("[]"),
    pickupKeywordsJson: text("pickup_keywords_json"),
    minFareBdt: integer("min_fare_bdt"),
    rideType: text("ride_type", { enum: ["bike", "car", "shared"] }),
    windowStartEpoch: integer("window_start_epoch"),
    windowEndEpoch: integer("window_end_epoch"),
    actionMode: text("action_mode", { enum: ["auto_accept", "auto_bid"] })
      .notNull()
      .default("auto_accept"),
    status: text("status", {
      enum: ["active", "paused", "triggered", "expired", "cancelled"],
    })
      .notNull()
      .default("active"),
    matchedRideId: integer("matched_ride_id").references(() => rides.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("ride_autopilot_driver_status_idx").on(t.driverId, t.status),
    index("ride_autopilot_status_window_idx").on(t.status, t.windowStartEpoch, t.windowEndEpoch),
  ],
);
