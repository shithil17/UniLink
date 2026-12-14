/**
 * BACKEND / AI: turns a typed or spoken command (Bangla / English / Banglish) into an AutoPilotDraft.
 *
 * One Gemini call does everything (audio -> text -> structured JSON). The model only EXTRACTS fields
 * (area ids, "kal", "sondha", hour 18 ...). All date maths (epoch ms) is done here in code, because
 * language models are unreliable at arithmetic. If Gemini is down or has no key, a built-in rule parser
 * is used for TEXT commands, so typing always works.
 */
import {
  AREA_BY_ID,
  RIDE_AREAS,
  extractSectors,
  findAreaIds,
  normalizeText,
  splitRoute,
  toAsciiDigits,
} from "../../../shared/rideAreas";
import { dhakaDate, dhakaToEpoch, formatDhaka } from "../../../shared/rideGeo";
import type {
  AutoPilotDraft,
  AutoPilotFareMode,
  AutoPilotRole,
  AutoPilotStrategy,
} from "../../../shared/schemas/autopilot";
import { RIDE_FARE_MAX, RIDE_FARE_MIN, type RideType } from "../../../shared/schemas/rides";
import { rideLimits } from "../../limits";
import { RideError } from "../../repos/rides";

export interface AiEnv {
  GEMINI_API_KEY?: string;
  /** Optional override, e.g. when Google retires the default model. */
  GEMINI_MODEL?: string;
}
export interface DraftInput {
  role: AutoPilotRole;
  text?: string;
  audio?: { base64: string; mime: string };
}

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const EXAMPLES =
  'Example: "kal sondha 6 tay Uttara 170+ bike auto accept" ba "ajke bikel 5 tay Mirpur jabo, car, sobcheye kom fare".';

// ---------------------------------------------------------------- types

interface When {
  isNow: boolean;
  /** 0 = today, 1 = tomorrow ... (Dhaka calendar). null = not said. */
  dayOffset: number | null;
  hour24: number | null;
  minute: number | null;
  /** hour24 holds a raw 1-12 clock hour with no am/pm word: resolve to the next upcoming one. */
  ambiguous: boolean;
  toleranceMin: number | null;
}

interface Extracted {
  transcript: string;
  destinationAreaIds: string[];
  pickupAreaIds: string[];
  sectors: string[];
  rideType: RideType | null;
  fareBdt: number | null;
  fareMode: AutoPilotFareMode | null;
  actionMode: "auto_accept" | "auto_bid" | null;
  strategy: AutoPilotStrategy | null;
  when: When;
}

const NO_TIME: When = {
  isNow: false,
  dayOffset: null,
  hour24: null,
  minute: null,
  ambiguous: false,
  toleranceMin: null,
};

// ---------------------------------------------------------------- built-in (rule based) parser

const DAY_WORDS: Array<[string[], number]> = [
  [["ajke", "aj", "aaj", "today", "আজ", "আজকে"], 0],
  [["kal", "kalke", "tomorrow", "কাল", "আগামীকাল"], 1],
  [["porshu", "poroshu", "parshu", "পরশু"], 2],
];
const NOW_WORDS = new Set(["ekhon", "ekhoni", "akhon", "akhoni", "now", "asap", "এখন", "এখনই"]);

type Period = "am" | "pm" | "noon" | "night";
const PERIODS: Array<[string, Period]> = [
  ["shokal", "am"],
  ["sokal", "am"],
  ["bhor", "am"],
  ["morning", "am"],
  ["সকাল", "am"],
  ["ভোর", "am"],
  ["sondha", "pm"],
  ["shondha", "pm"],
  ["sandhya", "pm"],
  ["evening", "pm"],
  ["সন্ধ্যা", "pm"],
  ["bikel", "pm"],
  ["bikal", "pm"],
  ["afternoon", "pm"],
  ["বিকেল", "pm"],
  ["dupur", "noon"],
  ["noon", "noon"],
  ["দুপুর", "noon"],
  ["raat", "night"],
  ["raate", "night"],
  ["rat", "night"],
  ["night", "night"],
  ["রাত", "night"],
];

function periodOf(token: string): Period | null {
  for (const [word, period] of PERIODS) {
    // eslint-disable-next-line no-control-regex
    if (/[^\x00-\x7F]/.test(word)) {
      if (token.includes(word)) return period;
    } else if (token === word || (word.length >= 5 && token.startsWith(word))) {
      return period;
    }
  }
  return null;
}

function parseWhen(text: string): When {
  const raw = toAsciiDigits(text.toLowerCase()).normalize("NFC");
  const tokens = normalizeText(text).split(" ");

  let dayOffset: number | null = null;
  for (const t of tokens) {
    for (const [words, offset] of DAY_WORDS) {
      if (dayOffset === null && words.includes(t)) dayOffset = offset;
    }
  }
  const nowWord = tokens.some((t) => NOW_WORDS.has(t));
  let period: Period | null = null;
  for (const t of tokens) {
    period = periodOf(t);
    if (period) break;
  }

  // "6 ta", "6:30 pm", "৬ টায়"  (needs a marker, so fares like "170" and sectors are never read as a time)
  let m = /(?<![\d.:])(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|টায়|টা|tay|tai|ta)(?![a-z])/.exec(raw);
  let marker: "am" | "pm" | null = null;
  if (m && (m[3] === "am" || m[3] === "pm")) marker = m[3];
  // "sondha 6", "raat 11"
  if (!m) {
    m =
      /(?<![a-z\u0980-\u09FF])(?:shokal|sokal|sondha|shondha|sandhya|evening|bikel|bikal|dupur|noon|raat|rat|night|morning|bhor|সকাল|সন্ধ্যা|বিকেল|দুপুর|রাত|ভোর)[a-z]*\s*(?:e\s*)?(\d{1,2})(?:[:.](\d{2}))?(?!\d)/.exec(
        raw,
      );
    if (m) m = [m[0], m[1], m[2], ""] as unknown as RegExpExecArray;
  }
  if (!m) return { ...NO_TIME, isNow: nowWord, dayOffset };

  const hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (hour > 24 || minute > 59) return { ...NO_TIME, isNow: nowWord, dayOffset };

  let hour24 = hour;
  let ambiguous = false;
  if (marker) {
    hour24 = marker === "pm" ? (hour % 12) + 12 : hour % 12;
  } else if (period === "am") {
    hour24 = hour % 12;
  } else if (period === "pm") {
    hour24 = hour < 12 ? hour + 12 : hour;
  } else if (period === "noon") {
    hour24 = hour >= 1 && hour <= 5 ? hour + 12 : hour;
  } else if (period === "night") {
    hour24 = hour >= 6 && hour <= 11 ? hour + 12 : hour === 12 ? 0 : hour;
    // "kal raat 12 / 1 tay" = the small hours AFTER that day ends, i.e. one calendar day later.
    if (hour24 < 5 && dayOffset !== null) dayOffset += 1;
  } else {
    ambiguous = hour >= 1 && hour <= 12;
  }
  return { isNow: false, dayOffset, hour24, minute, ambiguous, toleranceMin: null };
}

function parseFare(text: string): { fareBdt: number | null; fareMode: AutoPilotFareMode | null } {
  const s = toAsciiDigits(text.toLowerCase()).normalize("NFC");
  const N = String.raw`(?<![\d.:])(\d{2,4})(?!\d)`;
  const MONEY = String.raw`\s*(?:tk|taka|bdt|৳|টাকা)?\s*(?:er|এর)?\s*`;
  const tries: Array<[RegExp, AutoPilotFareMode | null]> = [
    [new RegExp(`${N}\\s*\\+`), "min"],
    [new RegExp(`${N}${MONEY}(?:upore|opore|beshi|minimum|min|ওপরে|উপরে|বেশি)`), "min"],
    [new RegExp(`${N}${MONEY}(?:moddhe|modhe|max|maximum|kom|মধ্যে|কম)`), "max"],
    [new RegExp(`(?:fare|fear|taka|tk|bdt|৳)\\s*${N}`), null],
    [new RegExp(`${N}\\s*(?:taka|tk|bdt|৳|টাকা)`), null],
    [new RegExp(`(?:fixed?|ফিক্স)\\D{0,12}${N}`), "fixed"],
    [new RegExp(`${N}\\D{0,12}(?:fixed?|ফিক্স)`), "fixed"],
  ];
  for (const [re, mode] of tries) {
    const m = re.exec(s);
    if (!m) continue;
    const amount = Number(m[1]);
    if (amount < RIDE_FARE_MIN || amount > RIDE_FARE_MAX) continue;
    return { fareBdt: amount, fareMode: /\b(fix|fixed)\b|ফিক্স/.test(s) ? "fixed" : mode };
  }
  return { fareBdt: null, fareMode: null };
}

function parseRideType(text: string): RideType | null {
  const t = normalizeText(text).split(" ");
  // Bangla words take suffixes in speech ("বাইকে", "গাড়িতে"), so they match as a word prefix.
  const has = (...w: string[]) =>
    // eslint-disable-next-line no-control-regex
    w.some((x) => (/[^\x00-\x7F]/.test(x) ? t.some((tok) => tok.startsWith(x)) : t.includes(x)));
  if (has("shared", "share", "sharing", "শেয়ার")) return "shared";
  if (has("car", "cab", "গাড়ি", "কার")) return "car";
  if (has("bike", "motorcycle", "বাইক")) return "bike";
  return null;
}

function extractDeterministic(text: string): Extracted {
  const route = splitRoute(text);
  const { fareBdt, fareMode } = parseFare(text);
  const lower = text.toLowerCase().normalize("NFC");
  const words = normalizeText(text).split(" ");
  // Whole words only: "দর" (bargain) must not fire inside "দরকার" (need) or "সুন্দর".
  const actionMode =
    /\b(bid|counter)\b/.test(lower) || words.some((w) => w === "দর" || w === "দরদাম" || w === "বিড")
      ? "auto_bid"
      : /accept|একসেপ্ট/.test(lower)
        ? "auto_accept"
        : null;
  let strategy: AutoPilotStrategy | null = null;
  if (/sosta|shosta|sasroyi|cheap|lowest|kom\s*(dam|fare|bhara)|সস্তা|সবচেয়ে কম/.test(lower))
    strategy = "lowest_fare";
  else if (/rating|rated|bhalo driver|ভালো ড্রাইভার/.test(lower)) strategy = "best_rated";
  else if (/highest|beshi fare|সবচেয়ে বেশি/.test(lower)) strategy = "highest_fare";
  return {
    transcript: text,
    destinationAreaIds: route.destination,
    pickupAreaIds: route.pickup,
    sectors: extractSectors(text),
    rideType: parseRideType(text),
    fareBdt,
    fareMode,
    actionMode,
    strategy,
    when: parseWhen(text),
  };
}

// ---------------------------------------------------------------- Gemini

function extractJsonObject(raw: string): unknown {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

function buildPrompt(role: AutoPilotRole, now: number): string {
  const d = dhakaDate(now, 0);
  const areaList = RIDE_AREAS.map((a) => `${a.id} (${a.aliases.slice(0, 3).join(", ")})`).join(
    "; ",
  );
  return [
    "You convert a short ride command into JSON for UniLink, a ride app of North South University (NSU), Dhaka.",
    `The speaker is a ${role.toUpperCase()}. The command may be Bangla, English or Banglish (Bangla in English letters), typed or spoken.`,
    `Current Asia/Dhaka date: ${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}, time ${formatDhaka(now)}.`,
    "Return ONLY one JSON object with exactly these keys:",
    '{ "transcript": string, "destinationAreas": string[], "pickupAreas": string[], "sectors": string[],',
    '  "rideType": "bike"|"car"|"shared"|null, "fareBdt": integer|null, "fareMode": "min"|"fixed"|"max"|null,',
    '  "actionMode": "auto_accept"|"auto_bid"|null,',
    '  "strategy": "best_value"|"highest_fare"|"lowest_fare"|"best_rated"|null,',
    '  "when": { "isNow": boolean, "dayOffset": integer|null, "hour24": integer|null, "minute": integer|null, "toleranceMin": integer|null } }',
    `Area ids you may use in destinationAreas / pickupAreas: ${areaList}.`,
    "Rules:",
    "- transcript = exactly what the person said, with spelling fixed (uttora -> uttara). Keep Banglish as Banglish.",
    "- 'X theke Y' / 'from X to Y' = pickup X, destination Y. If only one place is said it is the destination.",
    '- sectors = sector numbers as strings, e.g. \'sector 3, 4, 5\' -> ["3","4","5"]. Empty if no sector was said.',
    "- Time: ekhon/now -> isNow true. aj/ajke -> dayOffset 0, kal/kalke -> 1, porshu -> 2. sondha/bikel/raat mean PM, shokal means AM.",
    "  Give hour24 in 24-hour Dhaka time. '6 ta' with no period word: choose the next upcoming 6 o'clock. If no time is said: isNow false, hour24 null.",
    "- Fare: '170+', '170 er upore', 'at least 170' -> fareBdt 170, fareMode min. 'fixed 200' / '200 fix' -> fixed. '150 er moddhe', 'max 150' -> max.",
    "- 'bid' / counter-offer -> actionMode auto_bid, otherwise auto_accept.",
    "- sosta / cheapest / kom fare -> lowest_fare. best rating -> best_rated. highest / beshi fare -> highest_fare.",
    "- Never invent anything that was not said. Use null or [] for missing values.",
  ].join("\n");
}

async function callGemini(env: AiEnv, system: string, parts: unknown[]): Promise<string> {
  const key = env.GEMINI_API_KEY;
  if (!key) {
    throw new RideError(
      "ai_not_configured",
      400,
      "GEMINI_API_KEY set kora nai. Local e .dev.vars file e GEMINI_API_KEY=... dao ar dev server restart koro (production e: wrangler secret put GEMINI_API_KEY).",
    );
  }
  const model = (env.GEMINI_MODEL ?? "").trim() || DEFAULT_GEMINI_MODEL;
  let res: Response;
  try {
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        // No sampling parameters (temperature etc.): newer Gemini models ignore or reject them.
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts }],
          generationConfig: { responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(rideLimits.aiTimeoutMs),
      },
    );
  } catch (err) {
    const timedOut =
      err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new RideError(
      "ai_failed",
      400,
      timedOut
        ? "AI onek deri korche. Ektu pore abar chesta koro."
        : "AI service e connect kora gelo na.",
    );
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    console.error(`Auto-Pilot Gemini HTTP ${res.status}: ${detail}`);
    const hint =
      res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404
        ? "GEMINI_API_KEY ba GEMINI_MODEL check koro."
        : "Ektu pore abar chesta koro.";
    throw new RideError("ai_failed", 400, `AI service error (HTTP ${res.status}). ${hint}`);
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
  };
  return (data.candidates?.[0]?.content?.parts ?? [])
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("");
}

function fromLlmJson(json: unknown): Extracted | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  const strs = (v: unknown): string[] =>
    Array.isArray(v)
      ? v
          .filter((x): x is string => typeof x === "string")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      : [];
  const areaIds = (v: unknown): string[] => [
    ...new Set(
      strs(v)
        .map((s) => (AREA_BY_ID.has(s) ? s : findAreaIds(s)[0]))
        .filter((x): x is string => typeof x === "string"),
    ),
  ];
  const int = (v: unknown, min: number, max: number): number | null =>
    typeof v === "number" && Number.isFinite(v) && Math.round(v) >= min && Math.round(v) <= max
      ? Math.round(v)
      : null;
  const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null =>
    typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null;

  const w = o.when && typeof o.when === "object" ? (o.when as Record<string, unknown>) : {};
  const sectors = Array.isArray(o.sectors)
    ? o.sectors
        .map((s) =>
          typeof s === "number" || typeof s === "string" ? String(s).replace(/\D/g, "") : "",
        )
        .filter((s) => /^\d{1,2}$/.test(s))
        .map((s) => String(Number(s)))
    : [];
  const fare = int(o.fareBdt, RIDE_FARE_MIN, RIDE_FARE_MAX);
  return {
    transcript: typeof o.transcript === "string" ? o.transcript.trim() : "",
    destinationAreaIds: areaIds(o.destinationAreas),
    pickupAreaIds: areaIds(o.pickupAreas),
    sectors: [...new Set(sectors)],
    rideType: oneOf(o.rideType, ["bike", "car", "shared"] as const),
    fareBdt: fare,
    fareMode: fare === null ? null : oneOf(o.fareMode, ["min", "fixed", "max"] as const),
    actionMode: oneOf(o.actionMode, ["auto_accept", "auto_bid"] as const),
    strategy: oneOf(o.strategy, [
      "best_value",
      "highest_fare",
      "lowest_fare",
      "best_rated",
    ] as const),
    when: {
      isNow: w.isNow === true,
      dayOffset: int(w.dayOffset, 0, 7),
      hour24: int(w.hour24, 0, 23),
      minute: int(w.minute, 0, 59),
      ambiguous: false,
      toleranceMin: int(w.toleranceMin, 1, 600),
    },
  };
}

/** Model answer first, built-in parser fills whatever the model left empty. */
function merge(llm: Extracted | null, det: Extracted): Extracted {
  if (!llm) return det;
  const llmHasTime = llm.when.isNow || llm.when.hour24 !== null || llm.when.dayOffset !== null;
  const fromLlmFare = llm.fareBdt !== null;
  return {
    transcript: llm.transcript || det.transcript,
    destinationAreaIds: llm.destinationAreaIds.length
      ? llm.destinationAreaIds
      : det.destinationAreaIds,
    pickupAreaIds: llm.pickupAreaIds.length ? llm.pickupAreaIds : det.pickupAreaIds,
    sectors: llm.sectors.length ? llm.sectors : det.sectors,
    rideType: llm.rideType ?? det.rideType,
    fareBdt: fromLlmFare ? llm.fareBdt : det.fareBdt,
    fareMode: fromLlmFare ? (llm.fareMode ?? det.fareMode) : det.fareMode,
    actionMode: llm.actionMode ?? det.actionMode,
    strategy: llm.strategy ?? det.strategy,
    when: llmHasTime ? llm.when : det.when,
  };
}

// ---------------------------------------------------------------- time resolution (all maths in code)

interface Resolved {
  at: number | null;
  dayWindow: [number, number] | null;
  isNow: boolean;
  warnings: string[];
}

export function resolveWhen(w: When, now: number): Resolved {
  const warnings: string[] = [];
  if (w.hour24 === null) {
    if (w.dayOffset === null) return { at: null, dayWindow: null, isNow: w.isNow, warnings };
    const d = dhakaDate(now, w.dayOffset);
    return {
      at: null,
      dayWindow: [
        dhakaToEpoch(d.year, d.month, d.day, 0, 0),
        dhakaToEpoch(d.year, d.month, d.day, 23, 59),
      ],
      isNow: false,
      warnings,
    };
  }
  const minute = w.minute ?? 0;
  let hour = w.hour24;
  if (w.ambiguous) {
    const h12 = hour % 12;
    if (w.dayOffset === null) {
      // Next upcoming occurrence of that clock time (AM or PM).
      const candidates: number[] = [];
      for (const off of [0, 1]) {
        const d = dhakaDate(now, off);
        for (const h of [h12, h12 + 12])
          candidates.push(dhakaToEpoch(d.year, d.month, d.day, h, minute));
      }
      const at = candidates.find((c) => c > now + 2 * 60_000) ?? candidates[candidates.length - 1];
      warnings.push(
        `AM/PM bolo nai, tai pore je somoy ashbe sheta dhora holo: ${formatDhaka(at)}.`,
      );
      return { at, dayWindow: null, isNow: false, warnings };
    }
    hour = hour === 12 ? 12 : hour >= 5 && hour <= 11 ? hour : hour + 12; // 1-4 -> PM, 5-11 -> AM
    warnings.push(
      "AM/PM bolo nai, tai dhore nilam. Thik na hole 'sokal' ba 'sondha' likhe abar try koro.",
    );
  }
  const d = dhakaDate(now, w.dayOffset ?? 0);
  let at = dhakaToEpoch(d.year, d.month, d.day, hour, minute);
  if (w.dayOffset === null && at < now - 5 * 60_000) {
    const next = dhakaDate(now, 1);
    at = dhakaToEpoch(next.year, next.month, next.day, hour, minute);
    warnings.push("Ajker oi somoy chole gese, tai kal er jonno dhora holo.");
  }
  return { at, dayWindow: null, isNow: false, warnings };
}

// ---------------------------------------------------------------- draft

const areaNames = (ids: string[]) => ids.map((id) => AREA_BY_ID.get(id)?.name ?? id);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function describe(f: {
  role: AutoPilotRole;
  dest: string[];
  pickup: string[];
  sectors: string[];
  rideType: RideType | null;
  fareBdt: number | null;
  fareMode: AutoPilotFareMode | null;
  actionMode: string;
  strategy: AutoPilotStrategy;
  timeLabel: string;
}): string {
  const to = [
    areaNames(f.dest).join(", "),
    f.sectors.length ? `sector ${f.sectors.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const from = f.pickup.length ? areaNames(f.pickup).join(", ") : "";
  const fare =
    f.fareBdt === null
      ? ""
      : f.fareMode === "fixed"
        ? `fixed ৳${f.fareBdt}`
        : f.fareMode === "max"
          ? `max ৳${f.fareBdt}`
          : `≥ ৳${f.fareBdt}`;
  const strategies: Record<AutoPilotStrategy, string> = {
    lowest_fare: "cheapest bid",
    best_rated: "best rated driver",
    best_value: "best value",
    highest_fare: "highest fare",
  };
  const head =
    f.role === "driver"
      ? `${f.actionMode === "auto_bid" ? "Auto-bid" : "Auto-accept"}: ${f.rideType ?? "any"} ride`
      : `Book ${f.rideType ?? "bike"} ride`;
  return [
    head + (from ? ` from ${from}` : "") + (to ? ` to ${to}` : ""),
    fare,
    f.timeLabel,
    strategies[f.strategy],
  ]
    .filter(Boolean)
    .join(" · ");
}

function toDraft(
  role: AutoPilotRole,
  ex: Extracted,
  transcript: string,
  now: number,
): AutoPilotDraft {
  const warnings: string[] = [];
  const dest = ex.destinationAreaIds.filter((id) => AREA_BY_ID.has(id));
  let pickup = ex.pickupAreaIds.filter((id) => AREA_BY_ID.has(id));
  const w = resolveWhen(ex.when, now);
  warnings.push(...w.warnings);

  const nothing =
    dest.length === 0 &&
    pickup.length === 0 &&
    ex.sectors.length === 0 &&
    ex.fareBdt === null &&
    ex.rideType === null &&
    w.at === null &&
    w.dayWindow === null &&
    !w.isNow;
  if (nothing) throw new RideError("not_understood", 400, `Command ta bujhte parlam. ${EXAMPLES}`);

  const PAST_MSG =
    "Oi somoy ta already chole gese. Bhobishyoter somoy bolo (e.g. 'kal sondha 6 tay').";
  if (w.at !== null && w.at < now - 60_000) throw new RideError("past_time", 400, PAST_MSG);

  // ----- fare
  const fareBdt = ex.fareBdt;
  const fareMode: AutoPilotFareMode | null =
    fareBdt === null
      ? null
      : role === "passenger"
        ? "max"
        : ex.fareMode === "fixed"
          ? "fixed"
          : "min";

  // ----- action + strategy (normalised per role)
  let actionMode: "auto_accept" | "auto_bid" =
    role === "passenger" ? "auto_accept" : (ex.actionMode ?? "auto_accept");
  if (role === "driver" && actionMode === "auto_bid" && fareBdt === null) {
    actionMode = "auto_accept";
    warnings.push("Bid korte fare lagbe (e.g. '200 fixed'), tai auto-accept dhora holo.");
  }
  let strategy: AutoPilotStrategy;
  if (role === "driver") strategy = ex.strategy === "highest_fare" ? "highest_fare" : "best_value";
  else
    strategy = ex.strategy === null || ex.strategy === "highest_fare" ? "lowest_fare" : ex.strategy;

  // ----- time
  let scheduledAt: number | null = null;
  let isNow = false;
  let windowStart: number | null = null;
  let windowEnd: number | null = null;
  let timeLabel = "";
  if (role === "driver") {
    if (w.at !== null) {
      const tol = clamp(ex.when.toleranceMin ?? 30, 5, 180) * 60_000;
      windowStart = w.at - tol;
      windowEnd = w.at + tol;
      timeLabel = formatDhaka(w.at);
    } else if (w.dayWindow) {
      if (w.dayWindow[1] < now) throw new RideError("past_time", 400, PAST_MSG);
      [windowStart, windowEnd] = w.dayWindow;
      timeLabel = `${formatDhaka(w.dayWindow[0]).split(",")[0]} (any time)`;
    }
  } else {
    if (dest.length === 0) {
      throw new RideError(
        "no_destination",
        400,
        "Kothay jabe seta bolo (e.g. Uttara, Mirpur, Gulshan).",
      );
    }
    if (w.dayWindow) {
      throw new RideError("need_time", 400, "Kon somoy e jabe bolo (e.g. 'kal shokal 8 tay').");
    }
    // This is the NSU app: when no pickup is said, the pickup is NSU.
    if (pickup.length === 0) {
      if (dest[0] === "nsu") {
        throw new RideError("no_pickup", 400, "Kotha theke jabe bolo (e.g. 'Uttara theke NSU').");
      }
      pickup = ["nsu"];
    }
    if (pickup[0] === dest[0]) {
      throw new RideError("same_place", 400, "Pickup ar destination ek jayga. Alada jayga bolo.");
    }
    if (w.at !== null) {
      scheduledAt = w.at;
      timeLabel = formatDhaka(w.at);
    } else {
      isNow = true;
      timeLabel = "now";
      if (!w.isNow) warnings.push("Somoy bolo nai, tai ekhoni-r jonno dhora holo.");
    }
  }

  const summary = describe({
    role,
    dest,
    pickup,
    sectors: ex.sectors,
    rideType: ex.rideType,
    fareBdt,
    fareMode,
    actionMode,
    strategy,
    timeLabel,
  });
  return {
    role,
    transcript: transcript.slice(0, 500),
    summary: summary.slice(0, 240),
    destinationAreaIds: dest,
    pickupAreaIds: pickup,
    sectors: ex.sectors,
    rideType: ex.rideType,
    fareMode,
    fareBdt,
    actionMode,
    strategy,
    scheduledAt,
    isNow,
    windowStartEpoch: windowStart,
    windowEndEpoch: windowEnd,
    warnings,
  };
}

// ---------------------------------------------------------------- public

/** Text or audio in, a reviewable draft out. Nothing is saved here. */
export async function buildDraft(
  env: AiEnv,
  input: DraftInput,
  now: number,
): Promise<AutoPilotDraft> {
  const system = buildPrompt(input.role, now);
  let transcript = input.text?.trim() ?? "";
  let llm: Extracted | null = null;

  if (input.audio) {
    const answer = await callGemini(env, system, [
      { inline_data: { mime_type: input.audio.mime, data: input.audio.base64 } },
      { text: "Transcribe this audio command and return the JSON." },
    ]);
    llm = fromLlmJson(extractJsonObject(answer));
    transcript = llm?.transcript ?? "";
    if (!transcript) {
      throw new RideError(
        "not_understood",
        400,
        "Voice ta bujhte parlam. Abar clear kore bolo, ba type koro.",
      );
    }
  } else {
    if (transcript.length < 2)
      throw new RideError("invalid", 400, "Command likho (kom pokkhe 2 ta okkhor).");
    try {
      llm = fromLlmJson(extractJsonObject(await callGemini(env, system, [{ text: transcript }])));
    } catch (err) {
      console.warn(
        "Auto-Pilot: Gemini unavailable, using built-in parser:",
        err instanceof Error ? err.message : err,
      );
    }
  }
  return toDraft(input.role, merge(llm, extractDeterministic(transcript)), transcript, now);
}

/** Uint8Array -> base64 without blowing the call stack on big recordings. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** Exposed for tests: the built-in parser alone (no network). */
export function parseWithBuiltIn(role: AutoPilotRole, text: string, now: number): AutoPilotDraft {
  return toDraft(role, extractDeterministic(text), text, now);
}
