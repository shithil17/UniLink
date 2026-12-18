import { z } from "zod";
import {
  autoPilotActionMode,
  autoPilotStatus,
  RIDE_FARE_MAX,
  RIDE_FARE_MIN,
  rideType,
} from "./rides";

/**
 * SHARED: Zod schemas for AI Auto-Pilot v2 (driver AND passenger).
 * Flow: text/voice -> POST /autopilot/preview -> AutoPilotDraft (nothing saved yet)
 *       -> person taps Confirm -> POST /autopilot { draft } -> AutoPilotRule.
 */

export const autoPilotRole = z.enum(["driver", "passenger"]);
/** driver: min = "at least ৳X", fixed = "bid exactly ৳X". passenger: max = "not more than ৳X". */
export const autoPilotFareMode = z.enum(["min", "fixed", "max"]);
/**
 * driver:    best_value (fare per km) | highest_fare
 * passenger: lowest_fare | best_rated | best_value (cheap AND well rated)
 */
export const autoPilotStrategy = z.enum([
  "best_value",
  "highest_fare",
  "lowest_fare",
  "best_rated",
]);

export type AutoPilotRole = z.infer<typeof autoPilotRole>;
export type AutoPilotFareMode = z.infer<typeof autoPilotFareMode>;
export type AutoPilotStrategy = z.infer<typeof autoPilotStrategy>;

const epoch = z.number().int().nonnegative();

export const autoPilotDraft = z.object({
  role: autoPilotRole,
  transcript: z.string().trim().min(1).max(500),
  summary: z.string().trim().min(1).max(240),
  destinationAreaIds: z.array(z.string().max(40)).max(8),
  pickupAreaIds: z.array(z.string().max(40)).max(8),
  sectors: z.array(z.string().regex(/^\d{1,2}$/)).max(12),
  rideType: rideType.nullable(),
  fareMode: autoPilotFareMode.nullable(),
  fareBdt: z.number().int().min(RIDE_FARE_MIN).max(RIDE_FARE_MAX).nullable(),
  actionMode: autoPilotActionMode,
  strategy: autoPilotStrategy,
  /** passenger only: when the ride should happen (null + isNow = ride now). */
  scheduledAt: epoch.nullable(),
  isNow: z.boolean(),
  /** driver only: which ride times this rule may pick. */
  windowStartEpoch: epoch.nullable(),
  windowEndEpoch: epoch.nullable(),
  warnings: z.array(z.string().max(200)).max(8),
});
export type AutoPilotDraft = z.infer<typeof autoPilotDraft>;

export const previewAutoPilotBody = z.object({
  role: autoPilotRole,
  text: z.string().trim().min(2, "Command likho (kom pokkhe 2 ta okkhor).").max(500),
});
export const createAutoPilotBody = z.object({
  draft: autoPilotDraft.refine(
    (d) =>
      d.windowStartEpoch === null ||
      d.windowEndEpoch === null ||
      d.windowStartEpoch <= d.windowEndEpoch,
    { message: "Time window ta ulta. Abar preview koro." },
  ),
});

export const autoPilotRule = z.object({
  id: z.number(),
  role: autoPilotRole,
  summary: z.string(),
  transcript: z.string(),
  status: autoPilotStatus,
  actionMode: autoPilotActionMode,
  strategy: autoPilotStrategy,
  destinationAreas: z.array(z.string()),
  pickupAreas: z.array(z.string()),
  sectors: z.array(z.string()),
  rideType: rideType.nullable(),
  fareMode: autoPilotFareMode.nullable(),
  fareBdt: z.number().nullable(),
  maxFareBdt: z.number().nullable(),
  isNow: z.boolean(),
  scheduledAt: epoch.nullable(),
  windowStartEpoch: epoch.nullable(),
  windowEndEpoch: epoch.nullable(),
  requestId: z.number().nullable(),
  matchedRideId: z.number().nullable(),
  note: z.string().nullable(),
  createdAt: epoch,
  updatedAt: epoch,
});
export type AutoPilotRule = z.infer<typeof autoPilotRule>;
