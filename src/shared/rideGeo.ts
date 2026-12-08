/**
 * SHARED: places, distance and fare maths for the Rides & Bus module.
 * Used by the client (map, fare suggestion) and the server (re-computes distance, validates fare),
 * so both always agree. Coordinates are approximate landmark centres, good enough for fares.
 */

export interface Place {
  label: string;
  lat: number;
  lng: number;
}

/** Landmarks around NSU and the main commuter corridors. Add or edit entries freely. */
export const LANDMARKS: readonly Place[] = [
  // NSU & Bashundhara
  { label: "NSU Main Gate, Bashundhara", lat: 23.8151, lng: 90.4254 },
  { label: "NSU Library", lat: 23.8155, lng: 90.4258 },
  { label: "Bashundhara Gate 2", lat: 23.8187, lng: 90.4296 },
  { label: "Jamuna Future Park", lat: 23.8133, lng: 90.424 },
  { label: "Kuril Bishwa Road", lat: 23.8205, lng: 90.4212 },
  { label: "Khilkhet", lat: 23.8295, lng: 90.4182 },
  // Uttara
  { label: "Uttara Sector 11", lat: 23.8697, lng: 90.399 },
  { label: "Uttara Sector 18", lat: 23.8895, lng: 90.376 },
  { label: "Uttara House Building", lat: 23.8759, lng: 90.3795 },
  { label: "Airport", lat: 23.8433, lng: 90.3978 },
  // Gulshan, Banani, Badda
  { label: "Gulshan 1", lat: 23.7806, lng: 90.4166 },
  { label: "Gulshan 2", lat: 23.7925, lng: 90.4143 },
  { label: "Banani Road 11", lat: 23.7937, lng: 90.4066 },
  { label: "Mohakhali", lat: 23.7778, lng: 90.4003 },
  { label: "Badda", lat: 23.7806, lng: 90.4262 },
  { label: "Notun Bazar", lat: 23.7975, lng: 90.4254 },
  // Mirpur & west
  { label: "Mirpur 10", lat: 23.8069, lng: 90.3687 },
  { label: "Mirpur DOHS", lat: 23.8315, lng: 90.3647 },
  { label: "Agargaon", lat: 23.7778, lng: 90.3801 },
  { label: "Farmgate", lat: 23.758, lng: 90.3897 },
  // Dhanmondi & city
  { label: "Dhanmondi 27", lat: 23.7561, lng: 90.3745 },
  { label: "Mohammadpur Bus Stand", lat: 23.758, lng: 90.359 },
  { label: "Shahbag", lat: 23.7389, lng: 90.3957 },
  { label: "Motijheel", lat: 23.733, lng: 90.4172 },
  { label: "Banasree", lat: 23.763, lng: 90.43 },
];

export const MAP_CENTER = { lat: 23.8151, lng: 90.4254 } as const;

const EARTH_RADIUS_KM = 6371;
/** Roads are longer than the straight line; this is a typical Dhaka detour factor. */
const ROAD_FACTOR = 1.3;

function rad(deg: number) {
  return (deg * Math.PI) / 180;
}

/** Straight-line distance in km (haversine). */
export function straightKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

/** Estimated road distance in km, one decimal. */
export function roadKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  return Math.round(straightKm(a, b) * ROAD_FACTOR * 10) / 10;
}

export type RideKind = "bike" | "car" | "shared";

/** BDT = base + perKm * km, never below `min`, rounded to the nearest ৳5. */
export const FARE_RULES: Record<RideKind, { base: number; perKm: number; min: number }> = {
  bike: { base: 30, perKm: 10, min: 80 },
  car: { base: 80, perKm: 25, min: 220 },
  shared: { base: 20, perKm: 7, min: 60 }, // per seat
};

export function suggestFare(kind: RideKind, km: number) {
  const r = FARE_RULES[kind];
  const raw = Math.max(r.min, r.base + r.perKm * km);
  return Math.round(raw / 5) * 5;
}

/** Find a landmark from typed text (exact, case-insensitive). */
export function findLandmark(text: string): Place | undefined {
  const t = text.trim().toLowerCase();
  return LANDMARKS.find((p) => p.label.toLowerCase() === t);
}

/** Nearest landmark label for a tapped map point, or a coordinate label when nothing is close. */
export function labelForPoint(lat: number, lng: number): string {
  let best: Place | undefined;
  let bestKm = Infinity;
  for (const p of LANDMARKS) {
    const km = straightKm(p, { lat, lng });
    if (km < bestKm) {
      best = p;
      bestKm = km;
    }
  }
  if (best && bestKm <= 0.6) return `Near ${best.label}`;
  return `Pinned (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
}

// ---- Asia/Dhaka time helpers (UTC+6, no daylight saving) ----

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

/** UTC epoch ms for a Dhaka wall-clock time. `month` is 1-12. */
export function dhakaToEpoch(
  year: number,
  month: number,
  day: number,
  hour24: number,
  minute: number,
) {
  return Date.UTC(year, month - 1, day, hour24, minute) - DHAKA_OFFSET_MS;
}

/** Y/M/D of "now + addDays" in Dhaka. */
export function dhakaDate(now: number, addDays = 0) {
  const d = new Date(now + DHAKA_OFFSET_MS + addDays * 86_400_000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/** "Wed 2 Dec, 9:40 AM" in Dhaka time. */
export function formatDhaka(epoch: number) {
  const d = new Date(epoch + DHAKA_OFFSET_MS);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${days[d.getUTCDay()]} ${d.getUTCDate()} ${months[d.getUTCMonth()]}, ${h12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
