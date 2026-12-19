import {
  Bike,
  Calendar,
  Car,
  CheckCircle,
  Loader2,
  Minus,
  Plus,
  Send,
  Tag,
  User,
  Users,
  XCircle,
} from "lucide-react";
/** FRONTEND / DRIVER: live request feed (accept / counter-offer / hide), my counter-fares and vehicle switch. */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type {
  Profile,
  RequestView,
  RideType,
  TripView,
  VehicleKind,
} from "../../../../shared/schemas/rides";
import { RIDE_FARE_MAX, RIDE_FARE_MIN, RIDE_NOTE_MAX } from "../../../../shared/schemas/rides";
import { RIDE_TYPE_LABEL, ago, taka, whenLabel } from "../format";
import { readGarage, saveToGarage } from "../garage";
import { useMyBids, useOpenRequests, useRideActions } from "../hooks";
import { useRideSession } from "../session-context";
import { Pill, Rating, RouteBox, SectionTitle, cardClass } from "./parts";
import { VehicleSetup } from "./VehicleSetup";

const FILTERS: { id: RideType; label: string; Icon: typeof Bike }[] = [
  { id: "bike", label: "Bike", Icon: Bike },
  { id: "car", label: "Car", Icon: Car },
  { id: "shared", label: "Shared", Icon: Users },
];
const SHARED_CAP = 3;

const serves = (v: Profile["vehicleType"], t: RideType) =>
  v === "bike" ? t === "bike" : v === "car" ? t !== "bike" : false;

export function DriverDashboard({ user, trips }: { user: Profile; trips: TripView[] }) {
  const { hiddenRequests, hideRequest } = useRideSession();
  const [type, setType] = useState<RideType>(user.vehicleType === "car" ? "car" : "bike");
  const [editingVehicle, setEditingVehicle] = useState<VehicleKind | null>(null);

  useEffect(() => {
    if (
      (user.vehicleType === "bike" || user.vehicleType === "car") &&
      user.vehicleModel &&
      user.plateNumber
    ) {
      saveToGarage(user.id, user.vehicleType, {
        vehicleModel: user.vehicleModel,
        plateNumber: user.plateNumber,
      });
    }
  }, [user.id, user.vehicleType, user.vehicleModel, user.plateNumber]);

  const activeType: RideType = serves(user.vehicleType, type)
    ? type
    : user.vehicleType === "car"
      ? "car"
      : "bike";

  const canServeType = serves(user.vehicleType, activeType);

  const feed = useOpenRequests(user.id, activeType, canServeType && !editingVehicle);
  const bids = useMyBids(user.id, !editingVehicle);
  const actions = useRideActions(user.id);

  function handleSwitchVehicle(kind: VehicleKind) {
    if (user.vehicleType === kind || actions.updateVehicle.isPending) return;
    const saved = readGarage(user.id)[kind];
    if (saved) {
      actions.updateVehicle.mutate({ vehicleType: kind, ...saved });
    } else {
      setEditingVehicle(kind);
    }
  }

  if (editingVehicle) {
    return (
      <VehicleSetup
        user={user}
        initialType={editingVehicle}
        onDone={() => setEditingVehicle(null)}
      />
    );
  }

  const active = trips.filter((t) => t.status !== "completed" && t.status !== "cancelled");
  const cap =
    activeType === "shared" || active.some((t) => t.rideType === "shared") ? SHARED_CAP : 1;
  const canAccept =
    active.length === 0 ||
    (activeType === "shared" &&
      active.every((t) => t.rideType === "shared") &&
      active.length < SHARED_CAP);

  const requests = (feed.data ?? []).filter((r) => !hiddenRequests.includes(r.id));
  const pendingBids = (bids.data ?? []).filter((b) => b.status !== "accepted");

  return (
    <section className={cardClass} aria-label="Driver dashboard">
      <div className="flex flex-col justify-between gap-3 border-b border-line pb-3 sm:flex-row sm:items-start">
        <div>
          <p className="text-[10px] font-bold tracking-widest text-ride-accent">DRIVER DASHBOARD</p>
          <h2 className="text-xl font-bold text-ink">Incoming Requests</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-soft">
            <span>
              Active: <strong className="text-ink capitalize">{user.vehicleType}</strong>
              {user.vehicleModel ? ` · ${user.vehicleModel}` : ""}
            </span>
            <button
              type="button"
              onClick={() => setEditingVehicle(user.vehicleType === "car" ? "car" : "bike")}
              className="rounded-full bg-ride-accent-soft px-2.5 py-0.5 text-[11px] font-bold text-ride-accent hover:opacity-85"
            >
              Edit
            </button>
          </div>
        </div>

        <div className="flex flex-col items-start gap-2 sm:items-end">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold tracking-wider text-faint uppercase">
              Req Type
            </span>
            <div className="flex rounded-xl bg-tint p-1" role="tablist" aria-label="Ride type">
              {FILTERS.map(({ id, label, Icon }) => {
                const ok = serves(user.vehicleType, id);
                return (
                  <button
                    key={id}
                    role="tab"
                    aria-selected={activeType === id}
                    disabled={!ok}
                    title={
                      ok
                        ? undefined
                        : `A ${user.vehicleType} can't serve ${label.toLowerCase()} rides`
                    }
                    onClick={() => setType(id)}
                    className={`flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold transition-all disabled:cursor-not-allowed disabled:opacity-35 ${
                      activeType === id
                        ? "bg-surface text-ride-accent shadow-xs"
                        : "text-faint hover:text-ink"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" /> {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold tracking-wider text-faint uppercase">
              Vehicle
            </span>
            <div className="flex rounded-xl bg-tint p-1" role="group" aria-label="Switch vehicle">
              {(
                [
                  ["bike", "Bike", Bike],
                  ["car", "Car", Car],
                ] as const
              ).map(([id, label, Icon]) => {
                const activeVehicle = user.vehicleType === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={activeVehicle}
                    disabled={actions.updateVehicle.isPending}
                    onClick={() => handleSwitchVehicle(id)}
                    className={`flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-bold transition-all disabled:opacity-50 ${
                      activeVehicle
                        ? "bg-surface text-ride-accent shadow-xs"
                        : "text-faint hover:text-ink"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" /> {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between rounded-2xl border border-line bg-tint p-3 text-xs">
        <span className="font-medium text-soft">
          Active Passengers:{" "}
          <strong className="text-ink">
            {active.length} / {cap}
          </strong>
        </span>
        <span className="rounded-full bg-ride-accent-soft px-2.5 py-1 text-[11px] font-bold text-ride-accent">
          {cap > 1 ? `Shared (${SHARED_CAP} Seats Limit)` : "1 Passenger Limit"}
        </span>
      </div>

      {pendingBids.length > 0 && (
        <div className="space-y-2">
          <SectionTitle>Your counter-fares</SectionTitle>
          {pendingBids.map((b) => (
            <div
              key={b.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-line bg-tint px-3 py-2 text-xs"
            >
              <div className="min-w-0">
                <p className="truncate font-bold text-ink">
                  {b.request.pickup.label} → {b.request.destination.label}
                </p>
                <p className="text-soft">
                  Passenger offered {taka(b.request.offeredFareBdt)} · you asked{" "}
                  {taka(b.counterFareBdt)}
                </p>
              </div>
              <Pill tone={b.status === "pending" ? "warn" : "muted"}>
                {b.status === "pending" ? "Waiting" : "Declined"}
              </Pill>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-3">
        <SectionTitle
          right={<span className="text-[10px] font-semibold text-faint">updates live</span>}
        >
          Live Requests Feed
        </SectionTitle>
        {!canServeType ? (
          <p className="py-6 text-center text-xs text-soft">
            Your {user.vehicleType} serves {user.vehicleType === "bike" ? "bike" : "car and shared"}{" "}
            rides only.
          </p>
        ) : feed.isPending ? (
          <p className="flex items-center justify-center gap-2 py-6 text-xs text-soft">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading requests…
          </p>
        ) : requests.length === 0 ? (
          <p className="py-6 text-center text-xs text-soft">
            No incoming requests for {RIDE_TYPE_LABEL[activeType].toUpperCase()} mode right now.
          </p>
        ) : (
          requests.map((req) => (
            <RequestCard
              key={req.id}
              req={req}
              canAccept={canAccept}
              onAccept={() => actions.acceptRequest.mutate(req.id)}
              onDecline={() => hideRequest(req.id)}
              onBid={(counterFareBdt, note) =>
                actions.placeBid.mutate({ id: req.id, counterFareBdt, note })
              }
              busy={actions.acceptRequest.isPending || actions.placeBid.isPending}
            />
          ))
        )}
      </div>
    </section>
  );
}

function RequestCard({
  req,
  canAccept,
  busy,
  onAccept,
  onDecline,
  onBid,
}: {
  req: RequestView;
  canAccept: boolean;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
  onBid: (fare: number, note?: string) => void;
}) {
  const [bidOpen, setBidOpen] = useState(false);
  const [fare, setFare] = useState(req.myBid?.counterFareBdt ?? req.offeredFareBdt + 20);
  const [note, setNote] = useState("");
  const declinedByPassenger = req.myBid?.status === "declined";
  const nudge = (d: number) =>
    setFare((f) => Math.min(RIDE_FARE_MAX, Math.max(RIDE_FARE_MIN, (f || 0) + d)));
  const fareOk = Number.isInteger(fare) && fare >= RIDE_FARE_MIN && fare <= RIDE_FARE_MAX;

  return (
    <div className="relative space-y-3 overflow-hidden rounded-2xl border border-ride-accent-line bg-ride-accent-soft/75 p-4 shadow-2xs">
      <div className="absolute top-0 left-0 h-full w-1 bg-ride-accent" />

      <div className="flex items-center justify-between text-xs">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-ride-accent-soft-2 text-ride-accent">
            <User className="h-4 w-4" />
          </div>
          <div>
            <span className="text-sm font-bold text-ink">{req.passenger.name}</span>{" "}
            <span className="ml-1">
              <Rating value={req.passenger.rating} />
            </span>
          </div>
        </div>
        <span className="rounded-full bg-ride-accent-soft-2 px-2.5 py-1 text-[10px] font-extrabold tracking-wider text-ride-accent uppercase">
          {req.rideType} · {req.timingMode}
        </span>
      </div>

      {req.timingMode === "schedule" && (
        <div className="flex items-center gap-1.5 rounded-xl bg-ride-warn-bg px-3 py-1.5 text-xs font-semibold text-ride-warn-ink">
          <Calendar className="h-3.5 w-3.5" />
          <span>Scheduled For: {whenLabel(req)}</span>
        </div>
      )}

      <RouteBox pickup={req.pickup.label} destination={req.destination.label} />

      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-medium text-soft">
          Offered Fare · {req.distanceKm} km · {ago(req.createdAt)}
        </span>
        <span className="rounded-lg bg-surface px-2.5 py-1 text-base font-extrabold text-ride-accent ring-1 ring-ride-accent-line">
          {taka(req.offeredFareBdt)}
        </span>
      </div>

      {req.myBid && (
        <div
          className={`flex items-center justify-between rounded-xl px-3 py-1.5 text-xs font-semibold ${
            declinedByPassenger ? "bg-tint text-soft" : "bg-ride-warn-bg text-ride-warn-ink"
          }`}
        >
          <span>Your counter: {taka(req.myBid.counterFareBdt)}</span>
          <span>{declinedByPassenger ? "Declined by passenger" : "Waiting for passenger…"}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 border-t border-ride-accent-line pt-3">
        <button
          type="button"
          onClick={onDecline}
          className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-ride-accent-line bg-surface px-4 text-xs font-bold text-ink transition-all hover:bg-tint active:scale-95"
        >
          <XCircle className="h-4 w-4 text-danger" /> Decline
        </button>
        <button
          type="button"
          onClick={onAccept}
          disabled={!canAccept || busy}
          title={canAccept ? undefined : "You are at your passenger limit"}
          className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-ride-accent px-4 text-xs font-bold text-ride-on-accent transition-all hover:bg-ride-accent-hover active:scale-95 disabled:opacity-40"
        >
          <CheckCircle className="h-4 w-4" /> Accept
        </button>
      </div>

      {!declinedByPassenger && (
        <>
          <button
            type="button"
            onClick={() => setBidOpen((v) => !v)}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-ride-accent-line bg-surface py-2 text-xs font-bold text-ink transition-all hover:bg-tint"
          >
            <Tag className="h-3.5 w-3.5 text-ride-accent" />{" "}
            {req.myBid ? "Change my counter-fare" : "Counter-offer a different fare"}
          </button>
          {bidOpen && (
            <div className="space-y-2.5 rounded-xl border border-ride-accent-line bg-surface p-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Lower fare"
                  onClick={() => nudge(-10)}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-tint text-ink active:scale-95"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <div className="relative flex-1">
                  <span className="absolute top-1/2 left-3 -translate-y-1/2 text-sm font-bold text-faint">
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
                    aria-label="Counter fare in BDT"
                    className="h-10 w-full rounded-xl border border-line bg-tint pr-3 pl-8 text-center text-base font-bold text-ink focus:border-ride-accent focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  aria-label="Raise fare"
                  onClick={() => nudge(10)}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-tint text-ink active:scale-95"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={RIDE_NOTE_MAX}
                placeholder='Optional note (e.g. "Black helmet, 5 min away")'
                aria-label="Counter-offer note"
                className="h-10 w-full rounded-xl border border-line bg-tint px-3 text-base text-ink placeholder:text-faint sm:text-xs focus:border-ride-accent focus:outline-none"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!fareOk) {
                    toast.error(`Fare must be between ৳${RIDE_FARE_MIN} and ৳${RIDE_FARE_MAX}.`);
                    return;
                  }
                  onBid(fare, note.trim() || undefined);
                  setBidOpen(false);
                }}
                className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-ride-accent text-xs font-bold text-ride-on-accent transition-all hover:bg-ride-accent-hover active:scale-95 disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" /> Send counter-offer
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
