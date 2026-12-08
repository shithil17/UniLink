/**
 * FRONTEND / TRIP: unlocked once a ride is confirmed, for BOTH the passenger and the driver.
 * Shows the agreed fare, the partner's stored name + phone (one-tap Call, Copy), the live status,
 * driver controls (on my way -> start -> complete), cancel, post-ride rating, and the in-app chat.
 */
import { Check, CheckCircle2, Copy, MapPin, Phone, Star, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { formatDhaka } from "../../../../shared/rideGeo";
import type { TripStatus, TripView } from "../../../../shared/schemas/rides";
import { RIDE_TYPE_LABEL, TRIP_STATUS_LABEL, taka } from "../format";
import { useRideActions } from "../hooks";
import { useRideSession } from "../session-context";
import { Avatar, Pill, Rating, RouteBox, cardClass, outlineBtn, primaryBtn } from "./parts";
import { TripChat } from "./TripChat";

const STEPS: { status: TripStatus; label: string }[] = [
  { status: "matched", label: "Confirmed" },
  { status: "driver_arriving", label: "On the way" },
  { status: "in_progress", label: "In trip" },
  { status: "completed", label: "Done" },
];

/** What the driver can do next from each status. */
const NEXT: Partial<
  Record<TripStatus, { to: "driver_arriving" | "in_progress" | "completed"; label: string }>
> = {
  matched: { to: "driver_arriving", label: "I'm on my way" },
  driver_arriving: { to: "in_progress", label: "Start trip (passenger on board)" },
  in_progress: { to: "completed", label: "Complete trip" },
};

const RATING_LABELS = ["", "Poor", "Fair", "Good", "Great", "Excellent"];

const ratingKey = (tripId: number, userId: number) => `unilink-ride-rating-${tripId}-${userId}`;

function readSavedRating(tripId: number, userId: number): number | null {
  try {
    const raw = localStorage.getItem(ratingKey(tripId, userId));
    const n = raw ? Number(raw) : NaN;
    return n >= 1 && n <= 5 ? n : null;
  } catch {
    return null;
  }
}

export function ActiveTripPanel({ userId, trip }: { userId: number; trip: TripView }) {
  const actions = useRideActions(userId);
  const { dismissTrip } = useRideSession();
  const isDriver = trip.myRole === "driver";
  const partner = isDriver ? trip.passenger : trip.driver;
  const finished = trip.status === "completed" || trip.status === "cancelled";
  const canCancel = trip.status === "matched" || trip.status === "driver_arriving";
  const next = isDriver ? NEXT[trip.status] : undefined;
  const stepIndex = STEPS.findIndex((s) => s.status === trip.status);

  const [savedRating, setSavedRating] = useState<number | null>(() =>
    readSavedRating(trip.id, userId),
  );
  const [selectedStars, setSelectedStars] = useState<number>(0);
  const [hoverStars, setHoverStars] = useState<number>(0);

  async function copyPhone() {
    try {
      await navigator.clipboard.writeText(partner.phone);
      toast.success("Number copied");
    } catch {
      toast.error(`Could not copy. The number is ${partner.phone}`);
    }
  }

  function cancel() {
    if (window.confirm("Cancel this ride? The other person will be told.")) {
      actions.setTripStatus.mutate({ id: trip.id, status: "cancelled" });
    }
  }

  function submitRating() {
    if (selectedStars < 1 || actions.rateTrip.isPending) return;
    actions.rateTrip.mutate(
      { id: trip.id, rating: selectedStars },
      {
        onSuccess: () => {
          try {
            localStorage.setItem(ratingKey(trip.id, userId), String(selectedStars));
          } catch {
            // Ignore storage errors
          }
          setSavedRating(selectedStars);
        },
      },
    );
  }

  const activeStars = hoverStars || selectedStars;

  return (
    <section className={cardClass} aria-label="Active trip">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-bold tracking-widest text-ride-coral">
            ACTIVE TRIP · #{trip.id}
          </p>
          <h2 className="text-xl font-bold text-ride-ink">{TRIP_STATUS_LABEL[trip.status]}</h2>
        </div>
        <Pill tone={trip.status === "cancelled" ? "muted" : "ok"}>
          {RIDE_TYPE_LABEL[trip.rideType]}
        </Pill>
      </div>

      {/* Progress */}
      {trip.status !== "cancelled" && (
        <ol className="flex items-center gap-1" aria-label="Trip progress">
          {STEPS.map((s, i) => {
            const done = i <= stepIndex;
            return (
              <li key={s.status} className="flex flex-1 flex-col items-center gap-1">
                <span
                  className={`h-1.5 w-full rounded-full ${done ? "bg-ride-ink" : "bg-ride-line"}`}
                  aria-current={i === stepIndex ? "step" : undefined}
                />
                <span
                  className={`text-[10px] font-bold ${done ? "text-ride-ink" : "text-ride-faint"}`}
                >
                  {s.label}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {trip.status === "cancelled" && (
        <div className="rounded-xl border border-ride-warn-line bg-ride-warn-bg px-3 py-2 text-xs font-semibold text-ride-warn-ink">
          {trip.cancelledBy === userId
            ? "You cancelled this ride."
            : `${partner.name} cancelled this ride.`}
        </div>
      )}

      <RouteBox
        pickup={trip.pickup.label}
        destination={trip.destination.label}
        extra={
          trip.scheduledAt ? (
            <p>
              <strong className="text-ride-ink">When:</strong> {formatDhaka(trip.scheduledAt)}
            </p>
          ) : null
        }
      />

      <div className="flex items-center justify-between rounded-xl bg-ride-bg px-3 py-2.5">
        <span className="text-xs font-semibold text-ride-muted">
          Agreed fare{trip.rideType === "shared" ? " (per seat)" : ""}
        </span>
        <span className="text-lg font-bold text-ride-ink">{taka(trip.agreedFareBdt)}</span>
      </div>

      {/* Contact: partner's stored name + phone */}
      <div className="space-y-3 rounded-2xl border border-ride-line p-3.5">
        <div className="flex items-center gap-3">
          <Avatar name={partner.name} size={42} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-ride-ink">
              {partner.name} <Rating value={partner.rating} />
            </p>
            <p className="text-[11px] text-ride-muted">
              {isDriver
                ? "Your passenger"
                : trip.driver.vehicleModel
                  ? `${trip.driver.vehicleModel} · ${trip.driver.plateNumber ?? ""}`
                  : "Your driver"}
            </p>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 rounded-xl bg-ride-bg px-3 py-2">
          <span className="font-mono text-sm font-bold tracking-wide text-ride-ink">
            {partner.phone}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={copyPhone}
              aria-label="Copy phone number"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-ride-line bg-ride-card text-ride-ink transition-all hover:bg-ride-chip active:scale-95"
            >
              <Copy className="h-4 w-4" />
            </button>
            <a
              href={`tel:${partner.phone}`}
              className="flex h-9 items-center gap-1.5 rounded-lg bg-ride-ink px-3 text-xs font-bold text-ride-card transition-all hover:bg-ride-ink-hover active:scale-95"
            >
              <Phone className="h-4 w-4" /> Call
            </a>
          </div>
        </div>
      </div>

      {/* Post-ride rating */}
      {trip.status === "completed" && (
        <div className="space-y-2.5 rounded-2xl border border-ride-line bg-ride-bg p-3.5 text-center">
          {savedRating ? (
            <div className="space-y-1 py-1">
              <p className="text-xs font-bold text-ride-ink">Thanks for rating {partner.name}!</p>
              <div className="flex items-center justify-center gap-1">
                {[1, 2, 3, 4, 5].map((n) => (
                  <Star
                    key={n}
                    className={`h-5 w-5 ${n <= savedRating ? "fill-amber-400 text-amber-400" : "text-ride-line"}`}
                  />
                ))}
              </div>
            </div>
          ) : (
            <>
              <div>
                <p className="text-xs font-bold text-ride-ink">
                  Rate your {isDriver ? "passenger" : "driver"} ({partner.name})
                </p>
                <p className="text-[11px] text-ride-muted">
                  {activeStars > 0 ? RATING_LABELS[activeStars] : "Tap a star to rate this trip"}
                </p>
              </div>
              <div
                className="flex items-center justify-center gap-1.5"
                onMouseLeave={() => setHoverStars(0)}
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-label={`Rate ${n} out of 5`}
                    onMouseEnter={() => setHoverStars(n)}
                    onClick={() => setSelectedStars(n)}
                    className="rounded-lg p-1 transition-transform hover:scale-110 active:scale-95"
                  >
                    <Star
                      className={`h-7 w-7 transition-colors ${
                        n <= activeStars ? "fill-amber-400 text-amber-400" : "text-ride-faint"
                      }`}
                    />
                  </button>
                ))}
              </div>
              {selectedStars > 0 && (
                <button
                  type="button"
                  disabled={actions.rateTrip.isPending}
                  onClick={submitRating}
                  className={primaryBtn + " py-2 text-xs"}
                >
                  {actions.rateTrip.isPending
                    ? "Submitting..."
                    : `Submit ${selectedStars}-star rating`}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Driver controls / passenger waiting hint */}
      {next && (
        <button
          type="button"
          disabled={actions.setTripStatus.isPending}
          onClick={() => actions.setTripStatus.mutate({ id: trip.id, status: next.to })}
          className={primaryBtn + " py-3 text-sm"}
        >
          <Check className="h-4 w-4" /> {next.label}
        </button>
      )}
      {!isDriver && !finished && (
        <p className="flex items-center gap-1.5 text-xs text-ride-muted">
          <MapPin className="h-3.5 w-3.5 text-ride-coral" />
          {trip.status === "matched" && "Your driver will tell you when they are on the way."}
          {trip.status === "driver_arriving" && "Your driver is heading to the pickup point."}
          {trip.status === "in_progress" && "Enjoy the ride. The driver will mark it complete."}
        </p>
      )}
      {canCancel && (
        <button
          type="button"
          onClick={cancel}
          disabled={actions.setTripStatus.isPending}
          className={outlineBtn}
        >
          <XCircle className="h-4 w-4" /> Cancel ride
        </button>
      )}

      {trip.status !== "cancelled" && (
        <TripChat userId={userId} tripId={trip.id} canSend={!finished} />
      )}

      {finished && (
        <button
          type="button"
          onClick={() => dismissTrip(trip.id)}
          className={primaryBtn + " py-3 text-sm"}
        >
          <CheckCircle2 className="h-4 w-4" /> {trip.status === "completed" ? "Done" : "Close"}
        </button>
      )}
    </section>
  );
}
