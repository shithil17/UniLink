/**
 * FRONTEND / DRIVER: publish a Ride Offer (seat sharing) and manage the ones already published.
 * Passengers see open offers on their screen and can book a seat at the per-seat fare.
 */
import { Minus, Plus, Share2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { TimeField } from "@/components/ui/time-field";
import {
  dhakaDate,
  dhakaToEpoch,
  roadKm,
  suggestFare,
  type Place,
} from "../../../../shared/rideGeo";
import {
  RIDE_FARE_MAX,
  RIDE_FARE_MIN,
  RIDE_NOTE_MAX,
  RIDE_OFFER_MAX_SEATS,
  type Profile,
} from "../../../../shared/schemas/rides";
import { useOffers, useRideActions } from "../hooks";
import { LocationField } from "./LocationField";
import { OfferCard } from "./OfferCard";
import { SectionTitle, cardClass, inputClass, outlineBtn, primaryBtn } from "./parts";

const NSU_GATE: Place = { label: "NSU Main Gate, Bashundhara", lat: 23.8151, lng: 90.4254 };
const DAYS = ["Today", "Tomorrow", "Day After"];
const LEAVE_SOON_MS = 10 * 60 * 1000;

/** "HH:MM" one hour from now in Dhaka, for the time input's starting value. */
function defaultTime() {
  const d = new Date(Date.now() + 6 * 3600_000 + 3600_000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

export function DriverOffers({ user }: { user: Profile }) {
  const vehicle = user.vehicleType ?? "bike";
  const maxSeats = RIDE_OFFER_MAX_SEATS[vehicle];
  const mine = useOffers(user.id, true);
  const actions = useRideActions(user.id);

  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState<Place | null>(NSU_GATE);
  const [destination, setDestination] = useState<Place | null>(null);
  const [leaveNow, setLeaveNow] = useState(true);
  const [day, setDay] = useState(0);
  const [time, setTime] = useState(defaultTime);
  const [seats, setSeats] = useState(Math.min(maxSeats, vehicle === "car" ? 3 : 1));
  const [fare, setFare] = useState<number | null>(null);
  const [note, setNote] = useState("");

  const km = origin && destination ? roadKm(origin, destination) : null;
  const suggested = suggestFare(vehicle === "bike" ? "bike" : "shared", km ?? 0);
  const perSeat = fare ?? suggested;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!origin || !destination) {
      toast.error("Choose where you start and where you are going.");
      return;
    }
    if (!Number.isInteger(perSeat) || perSeat < RIDE_FARE_MIN || perSeat > RIDE_FARE_MAX) {
      toast.error(`Fare per seat must be between ৳${RIDE_FARE_MIN} and ৳${RIDE_FARE_MAX}.`);
      return;
    }
    let departureAt = Date.now() + LEAVE_SOON_MS;
    if (!leaveNow) {
      if (!/^\d{2}:\d{2}$/.test(time)) {
        toast.error("Pick a departure time.");
        return;
      }
      const [h, m] = time.split(":").map(Number);
      const d = dhakaDate(Date.now(), day);
      departureAt = dhakaToEpoch(d.year, d.month, d.day, h, m);
      if (departureAt < Date.now()) {
        toast.error("That departure time has already passed.");
        return;
      }
    }
    actions.createOffer.mutate(
      {
        origin,
        destination,
        vehicleType: vehicle,
        seatsTotal: seats,
        departureAt,
        perSeatFareBdt: perSeat,
        note: note.trim() || undefined,
      },
      {
        onSuccess: () => {
          setOpen(false);
          setDestination(null);
          setFare(null);
          setNote("");
        },
      },
    );
  }

  const list = mine.data ?? [];

  return (
    <section className={cardClass} aria-label="Ride offers">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-bold tracking-widest text-ride-coral">SHARE A RIDE</p>
          <h2 className="text-xl font-bold text-ride-ink">Your ride offers</h2>
          <p className="mt-1 text-xs text-ride-muted">
            Heading somewhere? Publish it and let students book a seat.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex shrink-0 items-center gap-1.5 rounded-xl bg-ride-ink px-3 py-2 text-xs font-bold text-ride-card hover:bg-ride-ink-hover"
        >
          <Share2 className="h-4 w-4" /> {open ? "Close" : "Offer a ride"}
        </button>
      </div>

      {open && (
        <form
          onSubmit={submit}
          className="space-y-3 rounded-2xl border border-ride-line bg-ride-bg p-3.5"
        >
          <LocationField
            label="From"
            place={origin}
            onChange={setOrigin}
            placeholder="Where do you start?"
          />
          <LocationField
            label="To"
            place={destination}
            onChange={setDestination}
            placeholder="Where are you going?"
          />

          <div className="flex rounded-xl bg-ride-chip p-1">
            {(
              [
                [true, "Leaving now"],
                [false, "Schedule"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => setLeaveNow(v)}
                className={`flex-1 rounded-lg py-2 text-xs font-bold ${leaveNow === v ? "bg-ride-card text-ride-ink shadow-sm" : "text-ride-muted"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {!leaveNow && (
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <div className="grid grid-cols-3 gap-1.5">
                {DAYS.map((label, i) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setDay(i)}
                    className={`rounded-xl border py-2 text-[11px] font-bold ${day === i ? "border-ride-ink bg-ride-ink text-ride-card" : "border-ride-line bg-ride-card text-ride-muted"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <TimeField value={time} onChange={setTime} label="Departure time" className="w-32" />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-ride-muted">
                Seats offered
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Fewer seats"
                  onClick={() => setSeats((s) => Math.max(1, s - 1))}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-ride-chip text-ride-ink"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <span className="w-6 text-center text-sm font-bold text-ride-ink">{seats}</span>
                <button
                  type="button"
                  aria-label="More seats"
                  onClick={() => setSeats((s) => Math.min(maxSeats, s + 1))}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-ride-chip text-ride-ink"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-ride-muted">
                Fare per seat (৳)
              </label>
              <input
                type="number"
                inputMode="numeric"
                min={RIDE_FARE_MIN}
                max={RIDE_FARE_MAX}
                value={perSeat}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setFare(Number.isFinite(n) ? Math.round(n) : 0);
                }}
                className={inputClass + " font-bold"}
              />
            </div>
          </div>
          <p className="text-[11px] text-ride-muted">
            {km !== null
              ? `${km} km · suggested ৳${suggested} per seat`
              : "Pick a route to see a suggested fare."}{" "}
            Your {vehicle} fits up to {maxSeats} passenger{maxSeats > 1 ? "s" : ""}.
          </p>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={RIDE_NOTE_MAX}
            placeholder="Optional note (e.g. leaving from Gate 2)"
            className={inputClass + " sm:text-xs"}
          />
          <button
            type="submit"
            disabled={actions.createOffer.isPending}
            className={primaryBtn + " py-3 text-sm"}
          >
            Publish ride offer
          </button>
        </form>
      )}

      {list.length > 0 && (
        <div className="space-y-2.5">
          <SectionTitle>Published</SectionTitle>
          {list.map((o) => (
            <OfferCard
              key={o.id}
              offer={o}
              showDriver={false}
              action={
                o.seatsAvailable === o.seatsTotal ? (
                  <button
                    type="button"
                    disabled={actions.cancelOffer.isPending}
                    onClick={() => actions.cancelOffer.mutate(o.id)}
                    className={outlineBtn}
                  >
                    Cancel offer
                  </button>
                ) : (
                  <p className="text-[11px] font-semibold text-ride-ok-ink">
                    {o.seatsTotal - o.seatsAvailable} passenger(s) booked. Find them in your active
                    trips above.
                  </p>
                )
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}
