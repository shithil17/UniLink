/**
 * FRONTEND / PASSENGER: shown while a request is open. Live driver counter-fares appear here;
 * the passenger accepts or declines each one. (Accepting a bid confirms the ride and unlocks the trip panel.)
 */
import { Calendar, CheckCircle, Search, XCircle } from "lucide-react";
import type { RequestView } from "../../../../shared/schemas/rides";
import { RIDE_TYPE_LABEL, ago, taka, whenLabel } from "../format";
import { useRideActions } from "../hooks";
import {
  Avatar,
  Pill,
  Rating,
  RouteBox,
  SectionTitle,
  cardClass,
  outlineBtn,
  primaryBtn,
} from "./parts";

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
    <section className={cardClass + " space-y-5"} aria-label="Your ride request">
      <div className="space-y-3 text-center">
        <div className="relative mx-auto flex h-16 w-16 items-center justify-center">
          <div className="absolute inset-0 animate-ping rounded-full bg-ride-coral/20" />
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-ride-ink text-ride-card shadow-md">
            <Search className="h-6 w-6 animate-pulse" />
          </div>
        </div>
        <div>
          <h3 className="text-base font-bold text-ride-ink">
            Searching for nearby {RIDE_TYPE_LABEL[request.rideType].toLowerCase()} drivers…
          </h3>
          <p className="mt-1 text-xs text-ride-muted">
            Your fare: <strong className="text-ride-ink">{taka(request.offeredFareBdt)}</strong> ·{" "}
            {request.distanceKm} km · posted {ago(request.createdAt)}
          </p>
        </div>
      </div>

      <RouteBox
        pickup={request.pickup.label}
        destination={request.destination.label}
        extra={
          request.timingMode === "schedule" && (
            <p className="flex items-center gap-1 font-bold text-ride-warn-ink">
              <Calendar className="h-3.5 w-3.5" /> Scheduled for {whenLabel(request)}
            </p>
          )
        }
      />

      <div className="space-y-2.5">
        <SectionTitle
          right={
            <Pill tone={request.bids.length ? "ok" : "muted"}>{request.bids.length} live</Pill>
          }
        >
          Driver offers
        </SectionTitle>
        {request.bids.length === 0 ? (
          <p className="rounded-xl border border-dashed border-ride-line py-5 text-center text-xs text-ride-muted">
            No counter-offers yet. A driver can accept {taka(request.offeredFareBdt)} straight away
            or send a different fare. This screen updates by itself.
          </p>
        ) : (
          request.bids.map((bid) => {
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
                      className={`text-[10px] font-bold ${diff > 0 ? "text-ride-coral" : "text-ride-ok-ink"}`}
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
          })
        )}
      </div>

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
