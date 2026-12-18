import { z } from "zod";

/**
 * SHARED: Zod schemas for the Rides & Bus module.
 * One definition, used by the Hono validators (server) AND the typed fetchers (client).
 * Input schemas = what the client sends. View schemas = what the API returns.
 */

// ---------- Rules shared by client forms and server validation ----------
export const RIDE_FARE_MIN = 10;
export const RIDE_FARE_MAX = 5000;
export const RIDE_NOTE_MAX = 120;
export const RIDE_MESSAGE_MAX = 500;
export const RIDE_VOICE_PREFIX = "__voice__:";
export const RIDE_VOICE_MAX = 320_000;
export const RIDE_VOICE_MAX_SEC = 20;
export const RIDE_OFFER_MAX_SEATS = { bike: 1, car: 4 } as const;
/** How far ahead a ride can be scheduled. */
export const RIDE_SCHEDULE_MAX_DAYS = 7;

// ---------- Enums ----------
export const rideType = z.enum(["bike", "car", "shared"]);
export const timingMode = z.enum(["now", "schedule"]);
export const vehicleKind = z.enum(["bike", "car"]);
export const requestStatus = z.enum(["pending", "matched", "cancelled", "expired"]);
export const bidStatus = z.enum(["pending", "accepted", "declined"]);
export const offerStatus = z.enum(["open", "full", "cancelled", "completed"]);
export const tripStatus = z.enum([
  "matched",
  "driver_arriving",
  "in_progress",
  "completed",
  "cancelled",
]);
export const autoPilotActionMode = z.enum(["auto_accept", "auto_bid"]);
export const autoPilotStatus = z.enum(["active", "paused", "triggered", "expired", "cancelled"]);

export type RideType = z.infer<typeof rideType>;
export type VehicleKind = z.infer<typeof vehicleKind>;
export type TripStatus = z.infer<typeof tripStatus>;

const fare = z.number().int().min(RIDE_FARE_MIN).max(RIDE_FARE_MAX);
const place = z.object({
  label: z.string().trim().min(2).max(80),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
const epoch = z.number().int().nonnegative();

// ---------- Inputs (client -> server) ----------
export const createRequestInput = z
  .object({
    pickup: place,
    destination: place,
    rideType,
    timingMode,
    scheduledAt: epoch.optional(),
    offeredFareBdt: fare,
  })
  .refine((v) => v.timingMode === "now" || v.scheduledAt !== undefined, {
    message: "Pick a date and time for a scheduled ride.",
    path: ["scheduledAt"],
  });

export const createBidInput = z.object({
  counterFareBdt: fare,
  note: z.string().trim().max(RIDE_NOTE_MAX).optional(),
});

export const createOfferInput = z.object({
  origin: place,
  destination: place,
  vehicleType: vehicleKind,
  seatsTotal: z.number().int().min(1).max(4),
  departureAt: epoch,
  perSeatFareBdt: fare,
  note: z.string().trim().max(RIDE_NOTE_MAX).optional(),
});

export const updateVehicleInput = z.object({
  vehicleType: vehicleKind,
  vehicleModel: z.string().trim().min(2).max(40),
  plateNumber: z.string().trim().min(4).max(30),
});

/**
 * Bangladeshi mobile number. Spaces, dashes and a +88 / 88 prefix are accepted and stripped, so the
 * stored value is always 11 digits starting 01 (e.g. 01712345678).
 */
export const RIDE_PHONE_RE = /^01[3-9]\d{8}$/;
export const updatePhoneInput = z.object({
  phone: z
    .string()
    .trim()
    .transform((v) => v.replace(/[\s-]/g, "").replace(/^\+?88(?=01)/, ""))
    .refine((v) => RIDE_PHONE_RE.test(v), {
      message: "Enter a valid Bangladeshi mobile number, e.g. 01712345678.",
    }),
});

export const tripStatusInput = z.object({
  status: z.enum(["driver_arriving", "in_progress", "completed", "cancelled"]),
});
export const rateTripInput = z.object({
  rating: z.number().int().min(1).max(5),
});

const VOICE_BODY_RE =
  /^__voice__:\d{1,2}:data:audio\/[a-z0-9.+-]+(?:;\s*[a-z0-9.=+-]+)*;base64,[A-Za-z0-9+/=]+$/i;

export const sendMessageInput = z.object({
  body: z
    .string()
    .trim()
    .min(1)
    .refine(
      (v) =>
        v.startsWith(RIDE_VOICE_PREFIX)
          ? v.length <= RIDE_VOICE_MAX && VOICE_BODY_RE.test(v)
          : v.length <= RIDE_MESSAGE_MAX,
      { message: "Message is too long or invalid audio format." },
    ),
});

export const updateAutoPilotStatusInput = z.object({
  status: z.enum(["active", "paused", "cancelled"]),
});

// ---------- Views (server -> client) ----------
export const profileView = z.object({
  id: z.number(),
  name: z.string(),
  studentId: z.string(),
  email: z.string(),
  phone: z.string(),
  vehicleType: vehicleKind.nullable(),
  vehicleModel: z.string().nullable(),
  plateNumber: z.string().nullable(),
  rating: z.number(),
});

const personView = z.object({ id: z.number(), name: z.string(), rating: z.number() });
const driverView = personView.extend({
  vehicleType: vehicleKind.nullable(),
  vehicleModel: z.string().nullable(),
  plateNumber: z.string().nullable(),
});
/** Only ever sent to the other side of a CONFIRMED ride. */
const contactView = driverView.extend({ phone: z.string() });

export const bidView = z.object({
  id: z.number(),
  requestId: z.number(),
  driver: driverView,
  counterFareBdt: z.number(),
  note: z.string().nullable(),
  status: bidStatus,
  createdAt: epoch,
});

export const requestView = z.object({
  id: z.number(),
  passenger: personView,
  pickup: place,
  destination: place,
  distanceKm: z.number(),
  rideType,
  timingMode,
  scheduledAt: epoch.nullable(),
  offeredFareBdt: z.number(),
  status: requestStatus,
  createdAt: epoch,
  expiresAt: epoch,
  /** The calling driver's own bid on this request, if any (driver feed). */
  myBid: bidView.nullable(),
  /** All bids on this request (passenger's own request only; empty elsewhere). */
  bids: z.array(bidView),
});

export const myBidView = bidView.extend({ request: requestView });

export const offerView = z.object({
  id: z.number(),
  driver: driverView,
  origin: place,
  destination: place,
  distanceKm: z.number(),
  vehicleType: vehicleKind,
  seatsTotal: z.number(),
  seatsAvailable: z.number(),
  departureAt: epoch,
  perSeatFareBdt: z.number(),
  note: z.string().nullable(),
  status: offerStatus,
});

export const tripView = z.object({
  id: z.number(),
  requestId: z.number().nullable(),
  offerId: z.number().nullable(),
  myRole: z.enum(["passenger", "driver"]),
  rideType,
  pickup: place,
  destination: place,
  distanceKm: z.number(),
  scheduledAt: epoch.nullable(),
  agreedFareBdt: z.number(),
  status: tripStatus,
  cancelledBy: z.number().nullable(),
  /** "no_response": an Auto-Pilot match that was not confirmed in time. */
  cancelReason: z.enum(["no_response"]).nullable(),
  /** Auto-Pilot matches only: both people must confirm before this instant. Null = nothing to confirm. */
  confirmDeadline: epoch.nullable(),
  myConfirmed: z.boolean(),
  partnerConfirmed: z.boolean(),
  /** The rating the viewer already gave this trip (null = not rated yet). */
  myRating: z.number().int().min(1).max(5).nullable(),
  passenger: contactView.pick({ id: true, name: true, rating: true, phone: true }),
  driver: contactView,
  createdAt: epoch,
  updatedAt: epoch,
});

export const messageView = z.object({
  id: z.number(),
  rideId: z.number(),
  senderId: z.number(),
  body: z.string(),
  createdAt: epoch,
});

export const okView = z.object({ ok: z.literal(true) });

export type Profile = z.infer<typeof profileView>;
export type RequestView = z.infer<typeof requestView>;
export type OfferView = z.infer<typeof offerView>;
export type TripView = z.infer<typeof tripView>;
export type MessageView = z.infer<typeof messageView>;
export type CreateRequestInput = z.infer<typeof createRequestInput>;
export type CreateOfferInput = z.infer<typeof createOfferInput>;
