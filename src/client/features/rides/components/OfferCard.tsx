/** FRONTEND: one proactive ride offer (driver supply). Used by passengers (Book) and drivers (Cancel). */
import { Bike, Car, Clock, Users } from "lucide-react";
import type { ReactNode } from "react";
import { formatDhaka } from "../../../../shared/rideGeo";
import type { OfferView } from "../../../../shared/schemas/rides";
import { taka } from "../format";
import { Pill, Rating } from "./parts";

export function OfferCard({
  offer,
  showDriver,
  action,
}: {
  offer: OfferView;
  showDriver: boolean;
  action: ReactNode;
}) {
  const Icon = offer.vehicleType === "bike" ? Bike : Car;
  return (
    <div className="space-y-2.5 rounded-2xl border border-ride-line bg-ride-bg p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-bold text-ride-ink">
            {offer.origin.label} → {offer.destination.label}
          </p>
          <p className="mt-0.5 flex items-center gap-1 text-[11px] text-ride-muted">
            <Clock className="h-3 w-3" /> {formatDhaka(offer.departureAt)} · {offer.distanceKm} km
          </p>
        </div>
        <div className="text-right">
          <p className="text-lg font-bold text-ride-ink">{taka(offer.perSeatFareBdt)}</p>
          <p className="text-[10px] font-semibold text-ride-muted">per seat</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-ride-body">
        <Pill tone="muted">
          <span className="inline-flex items-center gap-1">
            <Icon className="h-3 w-3" /> {offer.vehicleType}
          </span>
        </Pill>
        <Pill tone={offer.seatsAvailable > 0 ? "ok" : "warn"}>
          <span className="inline-flex items-center gap-1">
            <Users className="h-3 w-3" /> {offer.seatsAvailable}/{offer.seatsTotal} seats left
          </span>
        </Pill>
        {showDriver && (
          <span className="font-semibold text-ride-ink">
            {offer.driver.name} <Rating value={offer.driver.rating} /> · {offer.driver.vehicleModel}
          </span>
        )}
      </div>
      {offer.note && <p className="text-xs text-ride-body">“{offer.note}”</p>}
      {action}
    </div>
  );
}
