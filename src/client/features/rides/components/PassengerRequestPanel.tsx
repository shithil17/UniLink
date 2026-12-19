/**
 * FRONTEND / PASSENGER: Clean searching screen while a ride request is open.
 * Shows only the searching animation banner, compact route/fare, live offers (only when received), and cancel button.
 */
import { Calendar, CheckCircle, XCircle } from "lucide-react";
import type { RequestView } from "../../../../shared/schemas/rides";
import { RIDE_TYPE_LABEL, ago, taka, whenLabel } from "../format";
import { useRideActions } from "../hooks";
import { TripStageAnimation } from "./TripStageAnimation";
import { Avatar, Pill, Rating, SectionTitle, cardClass, outlineBtn, primaryBtn } from "./parts";

export function PassengerRequestPanel({
  userId,
  request,
}: {
  userId: number;
  request: RequestView;
}) {
  const actions = useRideActions(userId);
  const busy = actions.acceptBid.isPending || actions.declineBid.isPending;

  return (
    <section className={cardClass + " space-y-4"} aria-label="Your ride request">
      <TripStageAnimation
        stage="searching"
        rideType={request.rideType}
        title={`Finding ${RIDE_TYPE_LABEL[request.rideType]} Riders...`}
        badgeText={`${request.distanceKm} km · ${ago(request.createdAt)}`}
        subtitle="Broadcasting your request to nearby NSU riders"
      />

      {/* Compact Route & Offered Fare */}
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-ride-line bg-ride-card p-3">
        <div className="min-w-0 flex-1 space-y-1.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 shrink-0 rounded-full bg-ride-accent" />
            <p className="truncate font-semibold text-ride-ink">{request.pickup.label}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 shrink-0 rounded-full bg-ride-coral" />
            <p className="truncate font-semibold text-ride-ink">{request.destination.label}</p>
          </div>
          {request.timingMode === "schedule" && (
            <p className="flex items-center gap-1 pl-4 text-[11px] font-bold text-ride-warn-ink">
              <Calendar className="h-3 w-3" /> {whenLabel(request)}
            </p>
          )}
        </div>

        <div className="shrink-0 rounded-xl bg-ride-bg px-3 py-2 text-right">
          <p className="text-[10px] font-bold tracking-wider text-ride-muted uppercase">
            Your Offer
          </p>
          <p className="text-base font-extrabold text-ride-ink">{taka(request.offeredFareBdt)}</p>
        </div>
      </div>

      {/* Show Driver Offers ONLY when at least 1 offer arrives */}
      {request.bids.length > 0 && (
        <div className="space-y-2.5">
          <SectionTitle right={<Pill tone="ok">{request.bids.length} live</Pill>}>
            Driver offers
          </SectionTitle>
          {request.bids.map((bid) => {
            const diff = bid.counterFareBdt - request.offeredFareBdt;
            return (
              <div
                key={bid.id}
                className="space-y-3 rounded-2xl border border-ride-line bg-ride-bg p-3.5"
              >
                <div className="flex items-center gap-3">
                  <Avatar name={bid.driver.name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-ride-ink">
                      {bid.driver.name} <Rating value={bid.driver.rating} />
                    </p>
                    <p className="truncate text-[11px] text-ride-muted">
                      {bid.driver.vehicleModel} · {bid.driver.plateNumber}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-lg font-bold text-ride-ink">{taka(bid.counterFareBdt)}</p>
                    <p
                      className={`text-[10px] font-bold ${
                        diff > 0 ? "text-ride-coral" : "text-ride-ok-ink"
                      }`}
                    >
                      {diff === 0 ? "your fare" : `${diff > 0 ? "+" : "-"}${taka(Math.abs(diff))}`}
                    </p>
                  </div>
                </div>
                {bid.note && (
                  <p className="rounded-lg bg-ride-card px-2.5 py-1.5 text-xs text-ride-body">
                    “{bid.note}”
                  </p>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => actions.declineBid.mutate(bid.id)}
                    className={outlineBtn}
                  >
                    <XCircle className="h-4 w-4" /> Decline
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => actions.acceptBid.mutate(bid.id)}
                    className={primaryBtn}
                  >
                    <CheckCircle className="h-4 w-4" /> Accept
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <button
        type="button"
        disabled={actions.cancelRequest.isPending}
        onClick={() => actions.cancelRequest.mutate(request.id)}
        className={outlineBtn + " py-3"}
      >
        <XCircle className="h-4 w-4" /> Cancel Request
      </button>
    </section>
  );
}
