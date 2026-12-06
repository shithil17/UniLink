/**
 * FRONTEND / DRIVER: live feed of open passenger requests.
 * Each request: Accept the passenger's fare outright, or send a counter-fare (bid) and wait.
 * Also lists the driver's own bids with their live status (pending / accepted / declined).
 */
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
import { useEffect, useState } from "react";
import type {
  Profile,
  RequestView,
  RideType,
  TripView,
  VehicleKind,
} from "../../../../shared/schemas/rides";
import { RIDE_FARE_MAX, RIDE_FARE_MIN, RIDE_NOTE_MAX } from "../../../../shared/schemas/rides";
import { RIDE_TYPE_LABEL, ago, taka, whenLabel } from "../format";
import { useMyBids, useOpenRequests, useRideActions } from "../hooks";
import { useRideSession } from "../session";
import {
  Pill,
  Rating,
  RouteBox,
  SectionTitle,
  cardClass,
  inputClass,
  outlineBtn,
  primaryBtn,
} from "./parts";
import { VehicleSetup, readGarage, saveToGarage } from "./VehicleSetup";

const FILTERS: { id: RideType; label: string; Icon: typeof Bike }[] = [
  { id: "bike", label: "Bike", Icon: Bike },
  { id: "car", label: "Car", Icon: Car },
  { id: "shared", label: "Shared", Icon: Users },
];
const SHARED_CAP = 3; // keep in step with rideLimits.sharedPassengerCap on the server

/** Which ride types a vehicle may serve (mirrors servedTypes() on the server). */
const serves = (v: Profile["vehicleType"], t: RideType) =>
  v === "bike" ? t === "bike" : v === "car" ? t !== "bike" : false;

export function DriverDashboard({ user, trips }: { user: Profile; trips: TripView[] }) {
  const { hiddenRequests, hideRequest } = useRideSession();
  const [type, setType] = useState<RideType>(user.vehicleType === "car" ? "car" : "bike");
  const [editingVehicle, setEditingVehicle] = useState<VehicleKind | null>(null);

  // Keep the currently active vehicle synced in the local garage so switching back is 1-tap.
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

  useEffect(() => {
    if (!serves(user.vehicleType, type)) {
      setType(user.vehicleType === "car" ? "car" : "bike");
    }
  }, [user.vehicleType, type]);

  const canServeType = serves(user.vehicleType, type);

  const feed = useOpenRequests(user.id, type, canServeType && !editingVehicle);
  const bids = useMyBids(user.id, !editingVehicle);
  const actions = useRideActions(user.id);

  function handleSwitchVehicle(kind: VehicleKind) {
    if (user.vehicleType === kind || actions.updateVehicle.isPending) return;
    const saved = readGarage(user.id)[kind];
    if (saved) {
      // Already registered once -> instant switch!
      actions.updateVehicle.mutate({ vehicleType: kind, ...saved });
    } else {
      // Not registered yet -> open one-time setup form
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
  const cap = type === "shared" || active.some((t) => t.rideType === "shared") ? SHARED_CAP : 1;
  const canAccept =
    active.length === 0 ||
    (type === "shared" &&
      active.every((t) => t.rideType === "shared") &&
      active.length < SHARED_CAP);

  const requests = (feed.data ?? []).filter((r) => !hiddenRequests.includes(r.id));
  const pendingBids = (bids.data ?? []).filter((b) => b.status !== "accepted");

  return (
    <section className={cardClass} aria-label="Driver dashboard">
      <div className="flex flex-col justify-between gap-3 border-b border-ride-line pb-3 sm:flex-row sm:items-start">
        <div>
          <p className="text-[10px] font-bold tracking-widest text-ride-coral">DRIVER DASHBOARD</p>
          <h2 className="text-xl font-bold text-ride-ink">Incoming Requests</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ride-muted">
            <span>
              Active: <strong className="text-ride-ink capitalize">{user.vehicleType}</strong>
              {user.vehicleModel ? ` · ${user.vehicleModel}` : ""}
            </span>
            <button
              type="button"
              onClick={() => setEditingVehicle(user.vehicleType === "car" ? "car" : "bike")}
              className="rounded-full bg-ride-chip px-2.5 py-0.5 text-[11px] font-bold text-ride-coral hover:opacity-85"
            >
              Edit
            </button>
          </div>
        </div>

        <div className="flex flex-col items-start gap-2 sm:items-end">
          {/* Request type filter */}
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold tracking-wider text-ride-muted uppercase">
              Req Type
            </span>
            <div className="flex rounded-xl bg-ride-chip p-1" role="tablist" aria-label="Ride type">
              {FILTERS.map(({ id, label, Icon }) => {
                const ok = serves(user.vehicleType, id);
                return (
                  <button
                    key={id}
                    role="tab"
                    aria-selected={type === id}
                    disabled={!ok}
                    title={
                      ok
                        ? undefined
                        : `A ${user.vehicleType} can't serve ${label.toLowerCase()} rides`
                    }
                    onClick={() => setType(id)}
                    className={`flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold transition-all disabled:cursor-not-allowed disabled:opacity-35 ${
                      type === id
                        ? "bg-ride-ink text-ride-card shadow-sm"
                        : "text-ride-muted hover:text-ride-ink"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" /> {label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Vehicle type switcher */}
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold tracking-wider text-ride-muted uppercase">
              Vehicle
            </span>
            <div
              className="flex rounded-xl bg-ride-chip p-1"
              role="group"
              aria-label="Switch vehicle"
            >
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
                        ? "bg-ride-ink text-ride-card shadow-sm"
                        : "text-ride-muted hover:text-ride-ink"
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

      <div className="flex items-center justify-between rounded-2xl border border-ride-line bg-ride-bg p-3 text-xs">
        <span className="font-medium text-ride-muted">
          Active Passengers:{" "}
          <strong className="text-ride-ink">
            {active.length} / {cap}
          </strong>
        </span>
        <span className="rounded-full bg-ride-ink/10 px-2.5 py-1 text-[11px] font-bold text-ride-ink">
          {cap > 1 ? `Shared (${SHARED_CAP} Seats Limit)` : "1 Passenger Limit"}
        </span>
      </div>

      {pendingBids.length > 0 && (
        <div className="space-y-2">
          <SectionTitle>Your counter-fares</SectionTitle>
          {pendingBids.map((b) => (
            <div
              key={b.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-ride-line bg-ride-bg px-3 py-2 text-xs"
            >
              <div className="min-w-0">
                <p className="truncate font-bold text-ride-ink">
                  {b.request.pickup.label} → {b.request.destination.label}
                </p>
                <p className="text-ride-muted">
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
          right={<span className="text-[10px] font-semibold text-ride-faint">updates live</span>}
        >
          Live Requests Feed
        </SectionTitle>
        {!canServeType ? (
          <p className="py-6 text-center text-xs text-ride-muted">
            Your {user.vehicleType} serves {user.vehicleType === "bike" ? "bike" : "car and shared"}{" "}
            rides only.
          </p>
        ) : feed.isPending ? (
          <p className="flex items-center justify-center gap-2 py-6 text-xs text-ride-muted">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading requests…
          </p>
        ) : requests.length === 0 ? (
          <p className="py-6 text-center text-xs text-ride-muted">
            No incoming requests for {RIDE_TYPE_LABEL[type].toUpperCase()} mode right now.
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
    setFare((f) => Math.min(RIDE_FARE_MAX, Math.max(RIDE_FARE_MIN, f + d)));

  return (
    <div className="relative space-y-3 overflow-hidden rounded-2xl border border-ride-line bg-ride-bg p-4 shadow-sm">
      <div className="absolute top-0 left-0 h-full w-1.5 bg-ride-coral" />

      <div className="flex items-center justify-between text-xs">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-ride-ink/10 text-ride-ink">
            <User className="h-4 w-4" />
          </div>
          <div>
            <span className="text-sm font-bold text-ride-ink">{req.passenger.name}</span>{" "}
            <span className="ml-1">
              <Rating value={req.passenger.rating} />
            </span>
          </div>
        </div>
        <Pill tone={req.timingMode === "schedule" ? "warn" : "coral"}>
          {req.rideType} • {req.timingMode}
        </Pill>
      </div>

      {req.timingMode === "schedule" && (
        <div className="flex items-center gap-1.5 rounded-xl border border-ride-warn-line bg-ride-warn-bg px-3 py-1.5 text-xs font-semibold text-ride-warn-ink">
          <Calendar className="h-3.5 w-3.5" />
          <span>Scheduled For: {whenLabel(req)}</span>
        </div>
      )}

      <RouteBox pickup={req.pickup.label} destination={req.destination.label} />

      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-semibold text-ride-muted">
          Offered Fare:{" "}
          <span className="font-normal">
            {req.distanceKm} km · {ago(req.createdAt)}
          </span>
        </span>
        <span className="text-base font-bold text-ride-ink">{taka(req.offeredFareBdt)}</span>
      </div>

      {req.myBid && (
        <div
          className={`flex items-center justify-between rounded-xl px-3 py-1.5 text-xs font-semibold ${
            declinedByPassenger
              ? "bg-ride-chip text-ride-muted"
              : "border border-ride-warn-line bg-ride-warn-bg text-ride-warn-ink"
          }`}
        >
          <span>Your counter: {taka(req.myBid.counterFareBdt)}</span>
          <span>{declinedByPassenger ? "Declined by passenger" : "Waiting for passenger…"}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 border-t border-ride-line pt-3">
        <button type="button" onClick={onDecline} className={outlineBtn}>
          <XCircle className="h-4 w-4" /> Decline
        </button>
        <button
          type="button"
          onClick={onAccept}
          disabled={!canAccept || busy}
          title={canAccept ? undefined : "You are at your passenger limit"}
          className={primaryBtn}
        >
          <CheckCircle className="h-4 w-4" /> Accept
        </button>
      </div>

      {!declinedByPassenger && (
        <>
          <button
            type="button"
            onClick={() => setBidOpen((v) => !v)}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-ride-line bg-ride-card py-2 text-xs font-bold text-ride-ink transition-all hover:bg-ride-chip"
          >
            <Tag className="h-4 w-4" />{" "}
            {req.myBid ? "Change my counter-fare" : "Counter-offer a different fare"}
          </button>
          {bidOpen && (
            <div className="space-y-2.5 rounded-xl border border-ride-line bg-ride-card p-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Lower fare"
                  onClick={() => nudge(-10)}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-ride-chip text-ride-ink active:scale-95"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <div className="relative flex-1">
                  <span className="absolute top-1/2 left-3 -translate-y-1/2 text-sm font-bold text-ride-muted">
                    ৳
                  </span>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={fare}
                    onChange={(e) => setFare(Math.round(Number(e.target.value)))}
                    aria-label="Counter fare in BDT"
                    className={inputClass + " pl-8 text-center font-bold"}
                  />
                </div>
                <button
                  type="button"
                  aria-label="Raise fare"
                  onClick={() => nudge(10)}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-ride-chip text-ride-ink active:scale-95"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={RIDE_NOTE_MAX}
                placeholder="Optional note (e.g. “Black helmet, 5 min away”)"
                className={inputClass + " text-xs"}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onBid(fare, note.trim() || undefined);
                  setBidOpen(false);
                }}
                className={primaryBtn}
              >
                <Send className="h-4 w-4" /> Send counter-fare {taka(fare)}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
