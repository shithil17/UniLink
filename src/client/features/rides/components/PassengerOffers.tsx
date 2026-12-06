/** FRONTEND / PASSENGER: browse rides that drivers published and book a seat at the per-seat fare. */
import { useOffers, useRideActions } from "../hooks";
import { OfferCard } from "./OfferCard";
import { SectionTitle, cardClass, primaryBtn } from "./parts";

export function PassengerOffers({ userId }: { userId: number }) {
  const offers = useOffers(userId, false);
  const { bookSeat } = useRideActions(userId);
  const list = offers.data ?? [];
  if (list.length === 0) return null;

  return (
    <section className={cardClass} aria-label="Shared ride offers">
      <div>
        <SectionTitle>Rides heading your way</SectionTitle>
        <p className="mt-1 text-xs text-ride-muted">
          Drivers going your direction share seats and split the cost. Book one tap, no bidding.
        </p>
      </div>
      {list.map((o) => (
        <OfferCard
          key={o.id}
          offer={o}
          showDriver
          action={
            <button
              type="button"
              disabled={bookSeat.isPending}
              onClick={() => bookSeat.mutate(o.id)}
              className={primaryBtn}
            >
              Book a seat · ৳{o.perSeatFareBdt}
            </button>
          }
        />
      ))}
    </section>
  );
}
