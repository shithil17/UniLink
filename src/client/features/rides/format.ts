/** FRONTEND / HELPERS: small display formatters for the Rides module. */
import { formatDhaka } from "../../../shared/rideGeo";
import type { RequestView, RideType, TripStatus } from "../../../shared/schemas/rides";

export const taka = (n: number) => `৳${n}`;

export const RIDE_TYPE_LABEL: Record<RideType, string> = {
  bike: "Bike",
  car: "Car",
  shared: "Shared",
};

export const TRIP_STATUS_LABEL: Record<TripStatus, string> = {
  matched: "Ride confirmed",
  driver_arriving: "Driver is on the way",
  in_progress: "Trip in progress",
  completed: "Trip completed",
  cancelled: "Trip cancelled",
};

/** "Now" or the scheduled Dhaka time. */
export function whenLabel(r: Pick<RequestView, "timingMode" | "scheduledAt">) {
  return r.timingMode === "schedule" && r.scheduledAt ? formatDhaka(r.scheduledAt) : "Now";
}

export function ago(epoch: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - epoch) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

export function clock(epoch: number) {
  return new Date(epoch).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Dhaka",
  });
}
