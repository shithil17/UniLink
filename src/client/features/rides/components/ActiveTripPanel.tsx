/**
 * FRONTEND / TRIP: active trip view, "Soft Teal Breeze" (the ride-accent tokens in index.css).
 * Auto-Pilot matches show a 1-minute confirm banner first (see ConfirmBanner); the server cancels the
 * ride if either person does not confirm in time.
 */
import { BellRing, Check, CheckCircle2, Copy, Phone, Star, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { formatDhaka } from "../../../../shared/rideGeo";
import type { TripStatus, TripView } from "../../../../shared/schemas/rides";
import { RIDE_TYPE_LABEL, TRIP_STATUS_LABEL, taka } from "../format";
import { useRideActions } from "../hooks";
import { useRideSession } from "../session-context";
import { Rating, cardClass } from "./parts";
import { TripChatButtonWithDrawer } from "./TripChatDrawer";
import { TripStageAnimation } from "./TripStageAnimation";

const STEPS: { status: TripStatus; label: string }[] = [
  { status: "matched", label: "Confirmed" },
  { status: "driver_arriving", label: "On the way" },
  { status: "in_progress", label: "In trip" },
  { status: "completed", label: "Done" },
];

const NEXT: Partial<
  Record<TripStatus, { to: "driver_arriving" | "in_progress" | "completed"; label: string }>
> = {
  matched: { to: "driver_arriving", label: "I'm on my way" },
  driver_arriving: { to: "in_progress", label: "Start trip (passenger on board)" },
  in_progress: { to: "completed", label: "Complete trip" },
};

const RATING_LABELS = ["", "Poor", "Fair", "Good", "Great", "Excellent"];

/** Whole seconds left until `deadline`, ticking once a second (0 when passed). */
function useSecondsLeft(deadline: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [deadline]);
  return deadline === null ? 0 : Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function ActiveTripPanel({ userId, trip }: { userId: number; trip: TripView }) {
  const actions = useRideActions(userId);
  const { dismissTrip } = useRideSession();
  const isDriver = trip.myRole === "driver";
  const partner = isDriver ? trip.passenger : trip.driver;
  const finished = trip.status === "completed" || trip.status === "cancelled";
  const canCancel = trip.status === "matched" || trip.status === "driver_arriving";
  const awaitingConfirm =
    trip.status === "matched" &&
    trip.confirmDeadline !== null &&
    (!trip.myConfirmed || !trip.partnerConfirmed);
  const next = isDriver && !awaitingConfirm ? NEXT[trip.status] : undefined;
  const stepIndex = STEPS.findIndex((s) => s.status === trip.status);

  const hasPhone = Boolean(
    partner.phone && partner.phone.trim() && partner.phone.trim().toLowerCase() !== "not set",
  );
  const dialNumber = hasPhone ? partner.phone.replace(/[^\d+]/g, "") : "";

  const savedRating = trip.myRating;
  const [selectedStars, setSelectedStars] = useState<number>(0);
  const [hoverStars, setHoverStars] = useState<number>(0);

  async function copyPhone() {
    if (!hasPhone) return;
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
    actions.rateTrip.mutate({ id: trip.id, rating: selectedStars });
  }

  function stageSubtitle(): string {
    if (trip.status === "cancelled") {
      if (trip.cancelReason === "no_response")
        return "Auto-Pilot match cancelled: it was not confirmed by both of you within 1 minute.";
      return trip.cancelledBy === userId
        ? "You cancelled this ride."
        : `${partner.name} cancelled this ride.`;
    }
    if (awaitingConfirm) return "Auto-Pilot matched this ride. Both of you confirm to lock it in.";
    if (isDriver) {
      if (trip.status === "matched") return "Tap below when you're heading to the pickup point.";
      if (trip.status === "driver_arriving") return "Pick up your passenger and start the trip.";
      if (trip.status === "in_progress") return "On the road — tap Complete trip upon arrival.";
      return "Trip completed! Rate your passenger below.";
    }
    if (trip.status === "matched") return "Ride confirmed! Your driver is getting ready.";
    if (trip.status === "driver_arriving") return "Your driver is arriving at the pickup point.";
    if (trip.status === "in_progress") return "Enjoy the ride! Heading to your destination.";
    return "You've arrived! Hope you had a safe ride.";
  }

  const activeStars = hoverStars || selectedStars;

  return (
    <section className={cardClass + " space-y-3.5"} aria-label="Active trip">
      <TripStageAnimation
        stage={trip.status}
        rideType={trip.rideType}
        title={TRIP_STATUS_LABEL[trip.status]}
        badgeText={`${RIDE_TYPE_LABEL[trip.rideType]} · #${trip.id}`}
        subtitle={stageSubtitle()}
      />

      {awaitingConfirm && trip.confirmDeadline !== null && (
        <ConfirmBanner
          deadline={trip.confirmDeadline}
          myConfirmed={trip.myConfirmed}
          partnerName={partner.name}
          busy={actions.confirmTrip.isPending || actions.setTripStatus.isPending}
          onConfirm={() => actions.confirmTrip.mutate(trip.id)}
          onDecline={() => actions.setTripStatus.mutate({ id: trip.id, status: "cancelled" })}
        />
      )}

      {trip.status !== "cancelled" && (
        <ol className="flex items-center gap-1.5 px-1" aria-label="Trip progress">
          {STEPS.map((s, i) => {
            const done = i <= stepIndex;
            const current = i === stepIndex;
            return (
              <li key={s.status} className="flex flex-1 flex-col items-center gap-1">
                <span
                  className={`h-1.5 w-full rounded-full transition-colors ${
                    done ? "bg-ride-accent" : "bg-track"
                  }`}
                  aria-current={current ? "step" : undefined}
                />
                <span
                  className={`text-[10px] font-bold ${
                    current ? "text-ride-accent" : done ? "text-ink" : "text-faint"
                  }`}
                >
                  {s.label}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      <div className="space-y-3 rounded-2xl border border-ride-accent-line bg-ride-accent-soft/80 p-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-ride-accent-soft-2 text-base font-extrabold text-ride-accent ring-1 ring-ride-accent/15">
            {partner.name.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-ink">
              {partner.name} <Rating value={partner.rating} />
            </p>
            <p className="truncate text-[11px] font-medium text-soft">
              {isDriver
                ? "Your passenger"
                : trip.driver.vehicleModel
                  ? `${trip.driver.vehicleModel}${trip.driver.plateNumber ? ` · ${trip.driver.plateNumber}` : ""}`
                  : "Your driver"}
            </p>
            <p className="mt-0.5 font-mono text-[11px] font-semibold text-ride-accent">
              {hasPhone ? partner.phone : "Phone not added"}
            </p>
          </div>
          {hasPhone && (
            <button
              type="button"
              onClick={copyPhone}
              aria-label="Copy phone number"
              title="Copy number"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-ride-accent-line bg-surface text-ride-accent transition-all hover:bg-ride-accent-soft-2 active:scale-95"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          {hasPhone ? (
            <a
              href={`tel:${dialNumber}`}
              className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-ride-accent px-3.5 text-xs font-bold text-ride-on-accent transition-all hover:bg-ride-accent-hover active:scale-95"
            >
              <Phone className="h-4 w-4" />
              <span>Call SIM</span>
            </a>
          ) : (
            <button
              type="button"
              disabled
              title="Phone number not added"
              className="flex h-10 cursor-not-allowed items-center justify-center gap-1.5 rounded-xl border border-ride-accent-line bg-surface px-3.5 text-xs font-bold text-faint opacity-70"
            >
              <Phone className="h-4 w-4" />
              <span>No Phone</span>
            </button>
          )}

          {trip.status !== "cancelled" && (
            <TripChatButtonWithDrawer
              userId={userId}
              tripId={trip.id}
              partnerName={partner.name}
              canSend={!finished}
            />
          )}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-tint p-3.5">
        <div className="min-w-0 flex-1 space-y-1.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 shrink-0 rounded-full bg-ride-accent" />
            <p className="truncate font-semibold text-ink">{trip.pickup.label}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 shrink-0 rounded-full bg-brand" />
            <p className="truncate font-semibold text-ink">{trip.destination.label}</p>
          </div>
          {trip.scheduledAt && (
            <p className="pl-4 text-[11px] text-soft">
              Scheduled: <strong className="text-ink">{formatDhaka(trip.scheduledAt)}</strong>
            </p>
          )}
        </div>

        <div className="shrink-0 rounded-xl bg-ride-accent-soft px-3.5 py-2 text-right text-ride-accent ring-1 ring-ride-accent-line">
          <p className="text-[10px] font-bold tracking-wider uppercase opacity-80">
            {trip.rideType === "shared" ? "Per seat" : "Fare"}
          </p>
          <p className="text-base font-extrabold">{taka(trip.agreedFareBdt)}</p>
        </div>
      </div>

      {trip.status === "completed" && (
        <div className="space-y-2.5 rounded-2xl border border-ride-accent-line bg-ride-accent-soft/55 p-3.5 text-center">
          {savedRating ? (
            <div className="space-y-1 py-1">
              <p className="text-xs font-bold text-ink">Thanks for rating {partner.name}!</p>
              <div className="flex items-center justify-center gap-1">
                {[1, 2, 3, 4, 5].map((n) => (
                  <Star
                    key={n}
                    className={`h-5 w-5 ${
                      n <= savedRating ? "fill-ride-star text-ride-star" : "text-line"
                    }`}
                  />
                ))}
              </div>
            </div>
          ) : (
            <>
              <div>
                <p className="text-xs font-bold text-ink">
                  Rate your {isDriver ? "passenger" : "driver"} ({partner.name})
                </p>
                <p className="text-[11px] text-soft">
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
                        n <= activeStars ? "fill-ride-star text-ride-star" : "text-faint/40"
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
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-ride-accent py-2.5 text-xs font-bold text-ride-on-accent transition-all hover:bg-ride-accent-hover active:scale-95 disabled:opacity-50"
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

      <div className="space-y-2 pt-0.5">
        {next && (
          <button
            type="button"
            disabled={actions.setTripStatus.isPending}
            onClick={() => actions.setTripStatus.mutate({ id: trip.id, status: next.to })}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-ride-accent py-3 text-sm font-bold text-ride-on-accent shadow-xs transition-all hover:bg-ride-accent-hover active:scale-95 disabled:opacity-50"
          >
            <Check className="h-4 w-4" /> {next.label}
          </button>
        )}

        {canCancel && !(awaitingConfirm && !trip.myConfirmed) && (
          <button
            type="button"
            onClick={cancel}
            disabled={actions.setTripStatus.isPending}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-danger-soft bg-danger-soft/55 py-2.5 text-xs font-bold text-danger transition-all hover:bg-danger-soft active:scale-95 disabled:opacity-50"
          >
            <XCircle className="h-4 w-4" /> Cancel ride
          </button>
        )}

        {finished && (
          <button
            type="button"
            onClick={() => dismissTrip(trip.id)}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-ride-accent py-3 text-sm font-bold text-ride-on-accent shadow-xs transition-all hover:bg-ride-accent-hover active:scale-95"
          >
            <CheckCircle2 className="h-4 w-4" /> {trip.status === "completed" ? "Done" : "Close"}
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * The ride-app style accept timer for an Auto-Pilot match. Both phones also got a lock-screen push.
 * Reserved height and width-stable buttons, so the countdown never shifts the layout.
 */
function ConfirmBanner({
  deadline,
  myConfirmed,
  partnerName,
  busy,
  onConfirm,
  onDecline,
}: {
  deadline: number;
  myConfirmed: boolean;
  partnerName: string;
  busy: boolean;
  onConfirm: () => void;
  onDecline: () => void;
}) {
  const left = useSecondsLeft(deadline);
  const total = 60;
  const pct = Math.min(100, Math.round((left / total) * 100));
  return (
    <div
      role="region"
      aria-label="Confirm Auto-Pilot ride"
      className="space-y-2.5 rounded-2xl border border-ride-warn-line bg-ride-warn-bg p-3.5 text-ride-warn-ink"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-bold">
          <BellRing className="h-4 w-4 shrink-0" />
          {myConfirmed ? `Waiting for ${partnerName} to confirm` : "Confirm this Auto-Pilot ride"}
        </p>
        <span className="w-12 shrink-0 rounded-full bg-ride-card px-2 py-0.5 text-center font-mono text-xs font-extrabold tabular-nums">
          {left > 0 ? `0:${String(left).padStart(2, "0")}` : "0:00"}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-ride-card" aria-hidden>
        <div
          className="h-full rounded-full bg-ride-warn-ink transition-[width] duration-1000 ease-linear"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="text-[11px] font-medium">
        {left === 0
          ? "Time is up. Closing this ride…"
          : myConfirmed
            ? "If they don't confirm in time, the ride cancels and Auto-Pilot keeps looking for you."
            : "If you don't confirm in time, the ride cancels automatically."}
      </p>
      {!myConfirmed && left > 0 && (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onDecline}
            className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-ride-warn-line bg-ride-card text-xs font-bold text-ride-ink transition-all active:scale-95 disabled:opacity-50"
          >
            <XCircle className="h-4 w-4" /> Decline
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-ride-accent text-xs font-bold text-ride-on-accent transition-all hover:bg-ride-accent-hover active:scale-95 disabled:opacity-50"
          >
            <Check className="h-4 w-4" /> Confirm ride
          </button>
        </div>
      )}
    </div>
  );
}
