/**
 * FRONTEND / PASSENGER: the ride request form.
 * Route (pickup/destination) is owned by the page so the map and form stay in sync.
 * Fare starts at a distance-based suggestion that the passenger can raise or lower: that offer is
 * what drivers see, and they can accept it or counter-bid.
 */
import {
  Bike,
  Bus,
  Calendar,
  Car,
  Clock,
  ExternalLink,
  Loader2,
  Minus,
  Plus,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  dhakaDate,
  dhakaToEpoch,
  formatDhaka,
  roadKm,
  suggestFare,
  type Place,
  type RideKind,
} from "../../../../shared/rideGeo";
import { RIDE_FARE_MAX, RIDE_FARE_MIN } from "../../../../shared/schemas/rides";
import type { RoadRoute } from "../routing";
import { useRideActions } from "../hooks";
import { LocationField } from "./LocationField";
import { NSU_BUS_PORTAL_URL, NsuBusPanel } from "./NsuBusPanel";

export type FormType = RideKind | "nsu_bus";
type QuickDate = 0 | 1 | 2;

const VEHICLES: { id: FormType; label: string; Icon: typeof Bike; price: string }[] = [
  { id: "bike", label: "Bike", Icon: Bike, price: "৳80+" },
  { id: "car", label: "Car", Icon: Car, price: "৳220+" },
  { id: "shared", label: "Shared", Icon: Users, price: "৳60+" },
  { id: "nsu_bus", label: "NSU Bus", Icon: Bus, price: "Schedule" },
];
const DATES: { id: QuickDate; label: string }[] = [
  { id: 0, label: "Today" },
  { id: 1, label: "Tomorrow" },
  { id: 2, label: "Day After" },
];
/** Class-period start times at NSU. */
const QUICK_TIMES = ["08:00 AM", "09:40 AM", "11:20 AM", "01:00 PM", "02:40 PM", "04:20 PM"];

function to24h(hour12: number, period: "AM" | "PM") {
  return (hour12 % 12) + (period === "PM" ? 12 : 0);
}
function parseSlot(slot: string) {
  const [hm, period] = slot.split(" ");
  const [h, m] = hm.split(":").map(Number);
  return { hour24: to24h(h, period as "AM" | "PM"), minute: m };
}
const clockNow = () => Date.now();

/** The chosen pickup moment as a UTC instant (Dhaka wall clock). */
function scheduledEpoch(day: QuickDate, hour24: number, min: number, now = clockNow()) {
  const d = dhakaDate(now, day);
  return dhakaToEpoch(d.year, d.month, d.day, hour24, min);
}
const pad = (n: number) => String(n).padStart(2, "0");

interface RideFormProps {
  userId: number;
  pickup: Place | null;
  destination: Place | null;
  onPickupChange: (p: Place | null) => void;
  onDestinationChange: (p: Place | null) => void;
  /** Real road route for the chosen places (undefined while loading). */
  route?: RoadRoute;
  routeLoading?: boolean;
  /** Tells the page which ride type is selected, so the hero banner can show the matching vehicle. */
  onVehicleChange?: (v: FormType) => void;
}

export function RideForm({
  userId,
  pickup,
  destination,
  onPickupChange,
  onDestinationChange,
  route,
  routeLoading = false,
  onVehicleChange,
}: RideFormProps) {
  const actions = useRideActions(userId);

  const [vehicleType, setVehicleType] = useState<FormType>("bike");
  useEffect(() => {
    onVehicleChange?.(vehicleType);
  }, [vehicleType, onVehicleChange]);
  const [requestType, setRequestType] = useState<"now" | "schedule">("now");
  const [quickDate, setQuickDate] = useState<QuickDate>(0);
  const [isCustomTime, setIsCustomTime] = useState(false);
  // Start on the first class slot that is still ahead today (or the first slot when all have passed).
  const [slot, setSlot] = useState(() => {
    const ahead = QUICK_TIMES.find((s) => {
      const t = parseSlot(s);
      return scheduledEpoch(0, t.hour24, t.minute) > clockNow();
    });
    return ahead ?? QUICK_TIMES[0];
  });
  const [hour, setHour] = useState(8);
  const [minute, setMinute] = useState(0);
  const [period, setPeriod] = useState<"AM" | "PM">("AM");

  const km = route?.km ?? (pickup && destination ? roadKm(pickup, destination) : null);
  const rideKind: RideKind | null = vehicleType === "nsu_bus" ? null : vehicleType;
  const suggested = rideKind ? suggestFare(rideKind, km ?? 0) : 0;
  const [fare, setFare] = useState(suggested);

  // A new vehicle type or route restarts the fare from the suggestion.
  const [prevFareKey, setPrevFareKey] = useState({ rideKind, km });
  if (prevFareKey.rideKind !== rideKind || prevFareKey.km !== km) {
    setPrevFareKey({ rideKind, km });
    if (rideKind) setFare(suggestFare(rideKind, km ?? 0));
  }

  const nudgeFare = (d: number) =>
    setFare((f) => Math.min(RIDE_FARE_MAX, Math.max(RIDE_FARE_MIN, (f || 0) + d)));

  const chosen = isCustomTime ? { hour24: to24h(hour, period), minute } : parseSlot(slot);
  const scheduledAt = scheduledEpoch(quickDate, chosen.hour24, chosen.minute);
  const slotInPast = useMemo(
    () => (s: string) => {
      const t = parseSlot(s);
      return scheduledEpoch(quickDate, t.hour24, t.minute) < clockNow();
    },
    [quickDate],
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    if (vehicleType === "nsu_bus") {
      window.open(NSU_BUS_PORTAL_URL, "_blank", "noopener");
      return;
    }
    if (!pickup || !destination) {
      toast.error("Choose a pickup and destination: pick a suggestion or tap the map.");
      return;
    }
    if (requestType === "schedule" && scheduledAt < clockNow()) {
      toast.error("That time has already passed. Pick a later time.");
      return;
    }
    if (!Number.isInteger(fare) || fare < RIDE_FARE_MIN || fare > RIDE_FARE_MAX) {
      toast.error(`Offer a fare between ৳${RIDE_FARE_MIN} and ৳${RIDE_FARE_MAX}.`);
      return;
    }
    actions.createRequest.mutate({
      pickup,
      destination,
      rideType: vehicleType,
      timingMode: requestType,
      scheduledAt: requestType === "schedule" ? scheduledAt : undefined,
      offeredFareBdt: fare,
    });
  }

  const isBus = vehicleType === "nsu_bus";

  return (
    <div className="rounded-3xl border border-ride-line bg-ride-card p-5 shadow-sm">
      <form onSubmit={submit} className="space-y-4">
        <LocationField
          label="Pickup Location"
          place={pickup}
          onChange={onPickupChange}
          placeholder="Enter pickup location"
        />
        <LocationField
          label="Destination"
          place={destination}
          onChange={onDestinationChange}
          placeholder="Enter destination"
        />

        <div>
          <label className="mb-2 block text-xs font-semibold text-ride-muted">
            Select Ride Type
          </label>
          <div className="grid grid-cols-4 gap-2">
            {VEHICLES.map(({ id, label, Icon, price }) => {
              const selected = vehicleType === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setVehicleType(id)}
                  aria-pressed={selected}
                  className={`flex flex-col items-center justify-center rounded-2xl border px-1 py-3 transition-all ${
                    selected
                      ? "border-ride-ink bg-ride-ink text-ride-card shadow-md"
                      : "border-ride-line bg-ride-card text-ride-muted hover:bg-ride-bg"
                  }`}
                >
                  <Icon
                    className={`mb-1 h-5 w-5 ${selected ? "text-ride-card" : "text-ride-ink"}`}
                  />
                  <span className="text-[12px] font-bold">{label}</span>
                  <span
                    className={`text-[10px] ${selected ? "text-ride-card/75" : "text-ride-faint"}`}
                  >
                    {price}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {!isBus ? (
          <div>
            <label className="mb-1 block text-xs font-semibold text-ride-muted">
              Offer Your Fare (BDT)
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Decrease fare"
                onClick={() => nudgeFare(-10)}
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-ride-chip text-ride-ink transition-all hover:bg-ride-line active:scale-95"
              >
                <Minus className="h-5 w-5" />
              </button>
              <div className="relative flex-1">
                <span className="absolute top-1/2 left-3.5 -translate-y-1/2 text-sm font-bold text-ride-muted">
                  ৳
                </span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={fare}
                  min={RIDE_FARE_MIN}
                  max={RIDE_FARE_MAX}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setFare(Number.isFinite(n) ? Math.round(n) : 0);
                  }}
                  className="w-full rounded-xl border border-ride-line bg-ride-bg py-2.5 pr-3.5 pl-8 text-center text-base font-bold text-ride-ink focus:border-ride-ink focus:outline-none"
                />
              </div>
              <button
                type="button"
                aria-label="Increase fare"
                onClick={() => nudgeFare(10)}
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-ride-chip text-ride-ink transition-all hover:bg-ride-line active:scale-95"
              >
                <Plus className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-1.5 text-[11px] text-ride-muted">
              {routeLoading
                ? "Finding the road route…"
                : km !== null
                  ? `${km} km${route?.isFallback ? " (approx.)" : " by road"} · suggested ৳${suggested}`
                  : "Choose a route to see a suggested fare"}
              {rideKind === "shared" ? " per seat" : ""}. Drivers can accept this or counter with
              their own fare.
            </p>
          </div>
        ) : (
          <NsuBusPanel />
        )}

        {!isBus && (
          <div className="pt-1">
            <div className="mb-3 flex rounded-xl bg-ride-chip p-1">
              {(
                [
                  ["now", "Ride Now"],
                  ["schedule", "Schedule Request"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setRequestType(id)}
                  className={`flex-1 rounded-lg py-2 text-xs font-bold transition-all ${
                    requestType === id ? "bg-ride-card text-ride-ink shadow-sm" : "text-ride-muted"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {requestType === "schedule" && (
              <div className="space-y-3 rounded-2xl border border-ride-line bg-ride-bg p-3.5">
                <div>
                  <label className="mb-1.5 flex items-center gap-1 text-[11px] font-bold text-ride-ink">
                    <Calendar className="h-3.5 w-3.5 text-ride-coral" /> Select Schedule Date
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {DATES.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => setQuickDate(d.id)}
                        className={`rounded-xl border py-2 text-xs font-bold transition-all ${
                          quickDate === d.id
                            ? "border-ride-ink bg-ride-ink text-ride-card"
                            : "border-ride-line bg-ride-card text-ride-muted"
                        }`}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <label className="flex items-center gap-1 text-[11px] font-bold text-ride-ink">
                      <Clock className="h-3.5 w-3.5 text-ride-coral" /> Select Schedule Time
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsCustomTime((v) => !v)}
                      className={`rounded-lg border px-2.5 py-1 text-[10px] font-bold transition-all ${
                        isCustomTime
                          ? "border-ride-coral bg-ride-coral text-ride-on-coral"
                          : "border-ride-ink/20 bg-ride-ink/10 text-ride-ink hover:bg-ride-ink/20"
                      }`}
                    >
                      {isCustomTime ? "Use Class Slots" : "Custom Time (+/-)"}
                    </button>
                  </div>

                  {!isCustomTime ? (
                    <div className="grid grid-cols-3 gap-1.5">
                      {QUICK_TIMES.map((t) => (
                        <button
                          key={t}
                          type="button"
                          disabled={slotInPast(t)}
                          onClick={() => setSlot(t)}
                          className={`rounded-xl border py-2 text-[11px] font-bold transition-all disabled:cursor-not-allowed disabled:opacity-40 ${
                            slot === t
                              ? "border-ride-ink bg-ride-ink text-ride-card"
                              : "border-ride-line bg-ride-card text-ride-muted"
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 rounded-2xl border border-ride-line bg-ride-card p-2.5">
                      <Stepper
                        label="Hour"
                        value={hour}
                        onMinus={() => setHour((h) => (h <= 1 ? 12 : h - 1))}
                        onPlus={() => setHour((h) => (h >= 12 ? 1 : h + 1))}
                      />
                      <span className="pt-3 text-lg font-bold text-ride-ink">:</span>
                      <Stepper
                        label="Minute"
                        value={minute}
                        onMinus={() => setMinute((m) => (m <= 0 ? 55 : m - 5))}
                        onPlus={() => setMinute((m) => (m >= 55 ? 0 : m + 5))}
                      />
                      <button
                        type="button"
                        onClick={() => setPeriod((p) => (p === "AM" ? "PM" : "AM"))}
                        className="mt-3 rounded-lg bg-ride-ink px-3 py-1.5 text-xs font-bold text-ride-card shadow-sm hover:bg-ride-ink-hover"
                      >
                        {period}
                      </button>
                    </div>
                  )}
                </div>
                <p className="text-[11px] font-semibold text-ride-body">
                  Pickup: {formatDhaka(scheduledAt)}
                </p>
              </div>
            )}
          </div>
        )}

        <button
          type="submit"
          disabled={actions.createRequest.isPending}
          className="mt-2 flex w-full items-center justify-center gap-2 rounded-2xl bg-ride-ink py-3.5 text-sm font-bold text-ride-card shadow-md transition-all hover:bg-ride-ink-hover disabled:opacity-60"
        >
          {actions.createRequest.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
          {isBus ? (
            <>
              Book Ticket on NSU Portal <ExternalLink className="h-4 w-4" />
            </>
          ) : requestType === "now" ? (
            "Find Ride Now"
          ) : (
            "Confirm Scheduled Ride"
          )}
        </button>
      </form>
    </div>
  );
}

function Stepper({
  label,
  value,
  onMinus,
  onPlus,
}: {
  label: string;
  value: number;
  onMinus: () => void;
  onPlus: () => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-center">
      <span className="mb-1 text-[10px] font-bold text-ride-muted">{label}</span>
      <div className="flex w-full items-center justify-center gap-1">
        <button
          type="button"
          onClick={onMinus}
          aria-label={`Decrease ${label}`}
          className="h-8 w-8 rounded-lg bg-ride-chip text-sm font-bold text-ride-ink hover:bg-ride-line"
        >
          -
        </button>
        <span className="w-8 text-center text-sm font-bold text-ride-ink">{pad(value)}</span>
        <button
          type="button"
          onClick={onPlus}
          aria-label={`Increase ${label}`}
          className="h-8 w-8 rounded-lg bg-ride-chip text-sm font-bold text-ride-ink hover:bg-ride-line"
        >
          +
        </button>
      </div>
    </div>
  );
}
