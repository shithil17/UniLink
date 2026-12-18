/**
 * SHARED: Dhaka area dictionary for AI Auto-Pilot.
 * Turns words like "uttora", "Uttara", "উত্তরা" into one area id, and checks whether a ride's pickup /
 * destination belongs to that area (by name OR by distance from the area centre).
 * Coordinates are approximate area centres, good enough for matching. Add or edit areas freely.
 */
import { straightKm, type Place } from "./rideGeo";

export interface RideArea {
  id: string;
  name: string;
  lat: number;
  lng: number;
  /** A place within this many km of the centre counts as "in" the area. Keep it small: auto-accept needs precision. */
  radiusKm: number;
  aliases: string[];
}

export const RIDE_AREAS: readonly RideArea[] = [
  {
    id: "nsu",
    name: "NSU",
    lat: 23.8151,
    lng: 90.4254,
    radiusKm: 1.2,
    aliases: [
      "nsu",
      "north south",
      "north south university",
      "bashundhara",
      "basundhara",
      "bosundhora",
      "jamuna future park",
      "jfp",
      "নর্থ সাউথ",
      "এনএসইউ",
      "বসুন্ধরা",
    ],
  },
  {
    id: "uttara",
    name: "Uttara",
    lat: 23.876,
    lng: 90.388,
    radiusKm: 3.2,
    aliases: ["uttara", "uttora", "uttar", "উত্তরা"],
  },
  {
    id: "mirpur",
    name: "Mirpur",
    lat: 23.8195,
    lng: 90.3665,
    radiusKm: 3.6,
    aliases: ["mirpur", "pallabi", "mirpur dohs", "মিরপুর", "পল্লবী"],
  },
  {
    id: "gulshan",
    name: "Gulshan",
    lat: 23.7865,
    lng: 90.4155,
    radiusKm: 2.2,
    aliases: ["gulshan", "গুলশান"],
  },
  {
    id: "banani",
    name: "Banani",
    lat: 23.7937,
    lng: 90.4066,
    radiusKm: 1.5,
    aliases: ["banani", "বনানী"],
  },
  {
    id: "baridhara",
    name: "Baridhara",
    lat: 23.8014,
    lng: 90.421,
    radiusKm: 1.8,
    aliases: ["baridhara", "বারিধারা"],
  },
  {
    id: "mohakhali",
    name: "Mohakhali",
    lat: 23.7778,
    lng: 90.4003,
    radiusKm: 1.5,
    aliases: ["mohakhali", "মহাখালী"],
  },
  {
    id: "badda",
    name: "Badda",
    lat: 23.7806,
    lng: 90.4262,
    radiusKm: 2,
    aliases: ["badda", "বাড্ডা"],
  },
  {
    id: "notun-bazar",
    name: "Notun Bazar",
    lat: 23.7975,
    lng: 90.4254,
    radiusKm: 1.3,
    aliases: ["notun bazar", "natun bazar", "nuton bazar", "নতুন বাজার"],
  },
  {
    id: "khilkhet",
    name: "Khilkhet",
    lat: 23.8295,
    lng: 90.4182,
    radiusKm: 1.5,
    aliases: ["khilkhet", "খিলক্ষেত"],
  },
  {
    id: "kuril",
    name: "Kuril",
    lat: 23.8205,
    lng: 90.4212,
    radiusKm: 1.3,
    aliases: ["kuril", "কুড়িল"],
  },
  {
    id: "airport",
    name: "Airport",
    lat: 23.8433,
    lng: 90.3978,
    radiusKm: 1.8,
    aliases: ["airport", "hazrat shahjalal", "এয়ারপোর্ট", "বিমানবন্দর"],
  },
  {
    id: "agargaon",
    name: "Agargaon",
    lat: 23.7778,
    lng: 90.3801,
    radiusKm: 1.5,
    aliases: ["agargaon", "আগারগাঁও"],
  },
  {
    id: "farmgate",
    name: "Farmgate",
    lat: 23.758,
    lng: 90.3897,
    radiusKm: 1.2,
    aliases: ["farmgate", "ফার্মগেট"],
  },
  {
    id: "dhanmondi",
    name: "Dhanmondi",
    lat: 23.7561,
    lng: 90.3745,
    radiusKm: 2.2,
    aliases: ["dhanmondi", "ধানমন্ডি"],
  },
  {
    id: "mohammadpur",
    name: "Mohammadpur",
    lat: 23.758,
    lng: 90.359,
    radiusKm: 2,
    aliases: ["mohammadpur", "muhammadpur", "মোহাম্মদপুর"],
  },
  {
    id: "shahbag",
    name: "Shahbag",
    lat: 23.7389,
    lng: 90.3957,
    radiusKm: 1.3,
    aliases: ["shahbag", "shahbagh", "শাহবাগ"],
  },
  {
    id: "motijheel",
    name: "Motijheel",
    lat: 23.733,
    lng: 90.4172,
    radiusKm: 1.5,
    aliases: ["motijheel", "মতিঝিল"],
  },
  {
    id: "banasree",
    name: "Banasree",
    lat: 23.763,
    lng: 90.43,
    radiusKm: 1.6,
    aliases: ["banasree", "বনশ্রী"],
  },
  {
    id: "rampura",
    name: "Rampura",
    lat: 23.7612,
    lng: 90.4247,
    radiusKm: 1.5,
    aliases: ["rampura", "রামপুরা"],
  },
];

export const AREA_BY_ID: ReadonlyMap<string, RideArea> = new Map(RIDE_AREAS.map((a) => [a.id, a]));

// ---------------------------------------------------------------- text helpers

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";

/**
 * Bangla digits -> 0-9, everything else untouched (keeps symbols like "+" for fare parsing).
 * Also NFC-normalises, so "য়" typed as one code point (U+09DF, some keyboards and voice input) and as
 * য + nukta (what this file and most keyboards use) compare equal.
 */
export function toAsciiDigits(input: string): string {
  let out = "";
  for (const ch of input.normalize("NFC")) {
    const i = BN_DIGITS.indexOf(ch);
    out += i >= 0 ? String(i) : ch;
  }
  return out;
}

/** Lowercase, Bangla digits -> ASCII, punctuation -> spaces. Bangla letters and vowel signs are kept. */
export function normalizeText(input: string): string {
  return toAsciiDigits(input.toLowerCase())
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// eslint-disable-next-line no-control-regex
const hasNonAscii = (s: string) => /[^\x00-\x7F]/.test(s);
// Aliases are normalised once (they never change), not on every match.
const NORMALIZED_ALIASES = new Map<string, string>();
const normAlias = (raw: string) => {
  let v = NORMALIZED_ALIASES.get(raw);
  if (v === undefined) {
    v = normalizeText(raw);
    NORMALIZED_ALIASES.set(raw, v);
  }
  return v;
};

/** Does the (already normalized) text mention this area by name? Word-based, so "sector 1" never hits "sector 11". */
function mentionsArea(norm: string, area: RideArea): boolean {
  const tokens = norm.split(" ");
  return area.aliases.some((raw) => {
    const alias = normAlias(raw);
    if (!alias) return false;
    if (hasNonAscii(alias)) return norm.includes(alias); // Bangla words take suffixes: উত্তরায়
    if (alias.includes(" ")) return ` ${norm} `.includes(` ${alias} `);
    // "uttarate", "uttarar" (Banglish suffixes) still count for names of 5+ letters.
    return tokens.some((t) => t === alias || (alias.length >= 5 && t.startsWith(alias)));
  });
}

/** All areas mentioned in a piece of text, in dictionary order. */
export function findAreaIds(text: string): string[] {
  const norm = normalizeText(text);
  return RIDE_AREAS.filter((a) => mentionsArea(norm, a)).map((a) => a.id);
}

/**
 * Splits "NSU theke Uttara", "from Mirpur to NSU" into pickup areas and destination areas.
 * With no connector word: NSU + another area means NSU is the pickup, otherwise everything is a destination.
 */
export function splitRoute(text: string): { pickup: string[]; destination: string[] } {
  const norm = ` ${normalizeText(text)} `;
  const theke = / (theke|থেকে) /.exec(norm);
  if (theke) {
    return {
      pickup: findAreaIds(norm.slice(0, theke.index)),
      destination: findAreaIds(norm.slice(theke.index + theke[0].length)),
    };
  }
  const to = / to /.exec(norm);
  if (to) {
    return {
      pickup: findAreaIds(norm.slice(0, to.index).replace(/^ from /, " ")),
      destination: findAreaIds(norm.slice(to.index + to[0].length)),
    };
  }
  const all = findAreaIds(norm);
  if (all.length > 1 && all.includes("nsu")) {
    return { pickup: ["nsu"], destination: all.filter((id) => id !== "nsu") };
  }
  return { pickup: [], destination: all };
}

const SECTOR_WORDS = new Set(["sector", "sectors", "sec", "সেক্টর"]);
const CONNECTORS = new Set([
  "and",
  "o",
  "ar",
  "ba",
  "no",
  "number",
  "nong",
  "নং",
  "এবং",
  "ও",
  "আর",
]);
const NOT_A_SECTOR_AFTER = new Set([
  "ta",
  "tay",
  "tai",
  "pm",
  "am",
  "টা",
  "টায়",
  "taka",
  "tk",
  "bdt",
  "টাকা",
]);

/** "sector 3, 4, 5" / "3 4 5 no sector" / "সেক্টর ৩" -> ["3","4","5"]. */
export function extractSectors(text: string): string[] {
  const t = normalizeText(text).split(" ");
  const isNum = (x: string | undefined): x is string => x !== undefined && /^\d{1,2}$/.test(x);
  const found: string[] = [];
  for (let i = 0; i < t.length; i++) {
    if (!SECTOR_WORDS.has(t[i])) continue;
    let any = false;
    for (let j = i + 1; j < t.length && (isNum(t[j]) || CONNECTORS.has(t[j])); j++) {
      if (!isNum(t[j])) continue;
      if (NOT_A_SECTOR_AFTER.has(t[j + 1] ?? "")) break; // "sector 3 6 ta" -> 6 is a time
      found.push(String(Number(t[j])));
      any = true;
    }
    if (any) continue;
    for (let k = i - 1; k >= 0 && (isNum(t[k]) || CONNECTORS.has(t[k])); k--) {
      if (isNum(t[k])) found.push(String(Number(t[k])));
    }
  }
  return [...new Set(found)].sort((a, b) => Number(a) - Number(b));
}

/**
 * Is this place inside ANY of the areas, and (when sectors are given) in one of those sectors?
 * Empty areas + empty sectors = no condition = always true.
 */
export function placeMatchesAreas(
  areaIds: readonly string[],
  sectors: readonly string[],
  place: Place,
): boolean {
  if (areaIds.length > 0) {
    const norm = normalizeText(place.label);
    const inArea = areaIds.some((id) => {
      const area = AREA_BY_ID.get(id);
      return (
        area !== undefined && (mentionsArea(norm, area) || straightKm(area, place) <= area.radiusKm)
      );
    });
    if (!inArea) return false;
  }
  if (sectors.length > 0) {
    const labelSectors = extractSectors(place.label);
    if (!labelSectors.some((s) => sectors.includes(s))) return false;
  }
  return true;
}
