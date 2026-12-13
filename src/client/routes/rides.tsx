/**
 * FRONTEND / PAGE: /rides, the Rides & Bus workspace (full screen).
 * This file only decides LAYOUT and WHICH panel to show; panels live in src/client/features/rides/components.
 */
import { createFileRoute, redirect } from "@tanstack/react-router";
import { ArrowRightLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { findLandmark, type Place } from "../../shared/rideGeo";
import type { Profile } from "../../shared/schemas/rides";
import { ActiveTripPanel } from "../features/rides/components/ActiveTripPanel";
import { DriverDashboard } from "../features/rides/components/DriverDashboard";
import { DriverOffers } from "../features/rides/components/DriverOffers";
import { PassengerOffers } from "../features/rides/components/PassengerOffers";
import { PassengerRequestPanel } from "../features/rides/components/PassengerRequestPanel";
import { RideForm, type FormType } from "../features/rides/components/RideForm";
import { RideHero } from "../features/rides/components/RideHero";
import { RideMap, type MapTarget } from "../features/rides/components/RideMap";
import { RidesHeader } from "../features/rides/components/RidesHeader";
import { VehicleSetup } from "../features/rides/components/VehicleSetup";
import { useCurrentTrips, useMyRequest } from "../features/rides/hooks";
import { meQuery } from "@/lib/queries";
import { useRoadRoute } from "../features/rides/routing";
import { RideSessionProvider } from "../features/rides/session";
import { useRideSession } from "../features/rides/session-context";

export const Route = createFileRoute("/rides")({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: RidesScreen,
});

function useIsDesktop() {
  const query = "(min-width: 1024px)";
  const [desktop, setDesktop] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    const m = window.matchMedia(query);
    const onChange = () => setDesktop(m.matches);
    m.addEventListener("change", onChange);
    return () => m.removeEventListener("change", onChange);
  }, []);
  return desktop;
}

function RidesScreen() {
  return (
    <RideSessionProvider>
      <RidesBody />
    </RideSessionProvider>
  );
}

function RidesBody() {
  const { active, loading, failed } = useRideSession();

  if (loading || failed || !active) {
    return (
      <div className="min-h-dvh bg-ride-bg p-4 pt-8">
        <div className="mx-auto max-w-xl">
          <RidesHeader />
          {loading ? (
            <p className="py-10 text-center text-sm text-ride-muted">Loading your ride profile…</p>
          ) : (
            <div className="rounded-2xl border border-ride-warn-line bg-ride-warn-bg p-4 text-sm text-ride-warn-ink">
              <p className="font-bold">Could not load your ride profile.</p>
              <p className="mt-1 text-xs">Check your connection and reload the page.</p>
            </div>
          )}
        </div>
      </div>
    );
  }
  // `key` resets all per-student screen state when the signed-in student changes.
  return <Workspace key={active.id} user={active} />;
}

const isLive = (status: string) => status !== "completed" && status !== "cancelled";
/** Must match the server's shared-ride passenger cap (rideLimits.sharedPassengerCap). */
const SHARED_CAP = 3;

function Workspace({ user }: { user: Profile }) {
  const { mode, setMode, dismissedTrips } = useRideSession();
  const desktop = useIsDesktop();
  const trips = useCurrentTrips(user.id);

  const [pickup, setPickup] = useState<Place | null>(
    () => findLandmark("NSU Main Gate, Bashundhara") ?? null,
  );
  const [destination, setDestination] = useState<Place | null>(
    () => findLandmark("Uttara Sector 11") ?? null,
  );
  const [target, setTarget] = useState<MapTarget>("destination");
  const [vehicle, setVehicle] = useState<FormType>("bike");

  const all = (trips.data ?? []).filter((t) => !dismissedTrips.includes(t.id));
  const asPassenger = all.filter((t) => t.myRole === "passenger");
  const asDriver = all.filter((t) => t.myRole === "driver");
  const mine = mode === "passenger" ? asPassenger : asDriver;
  const otherCount = (mode === "passenger" ? asDriver : asPassenger).filter((t) =>
    isLive(t.status),
  ).length;

  // An Auto-Pilot match waiting for MY confirmation (often opened from the lock-screen push) jumps to
  // the right mode once, so the 1-minute confirm banner is on screen straight away.
  const switchedFor = useRef<number | null>(null);
  const needsMe = all.find(
    (t) => t.status === "matched" && t.confirmDeadline !== null && !t.myConfirmed,
  );
  useEffect(() => {
    if (!needsMe || switchedFor.current === needsMe.id) return;
    switchedFor.current = needsMe.id;
    if (needsMe.myRole !== mode) setMode(needsMe.myRole);
  }, [needsMe, mode, setMode]);

  // Bike and car rides are one at a time; a car on shared rides can keep taking passengers up to the cap.
  const liveDriving = asDriver.filter((t) => isLive(t.status));
  const driverCanTakeMore =
    liveDriving.length === 0 ||
    (liveDriving.every((t) => t.rideType === "shared") && liveDriving.length < SHARED_CAP);

  // Keep passenger home page hidden until the trip (including Completed receipt) is dismissed with "Done"
  const hasPassengerTripScreen = asPassenger.length > 0;
  const request = useMyRequest(user.id, mode === "passenger" && !hasPassengerTripScreen);
  const planning = mode === "passenger" && !hasPassengerTripScreen && !request.data;

  const liveTrip = mine.find((t) => isLive(t.status)) ?? mine[0];
  const mapRoute: { pickup: Place | null; destination: Place | null } = planning
    ? { pickup, destination }
    : mode === "passenger" && request.data && !hasPassengerTripScreen
      ? { pickup: request.data.pickup, destination: request.data.destination }
      : liveTrip
        ? { pickup: liveTrip.pickup, destination: liveTrip.destination }
        : { pickup: null, destination: null };

  const road = useRoadRoute(mapRoute.pickup, mapRoute.destination);

  const mapProps = {
    pickup: mapRoute.pickup,
    destination: mapRoute.destination,
    route: road.data ?? null,
    routeLoading: road.isLoading,
    interactive: planning,
    target,
    onTargetChange: setTarget,
    onPick: (t: MapTarget, place: Place) => {
      if (t === "pickup") {
        setPickup(place);
        setTarget("destination");
      } else {
        setDestination(place);
      }
    },
  };

  return (
    <div className="min-h-dvh bg-ride-bg">
      <div className="pb-10 lg:grid lg:grid-cols-[5fr_6fr] lg:items-stretch lg:gap-6 lg:pb-6">
        <div className="min-w-0">
          <RidesHeader />

          <div className="space-y-4">
            {otherCount > 0 && (
              <button
                type="button"
                onClick={() => setMode(mode === "passenger" ? "driver" : "passenger")}
                className="flex w-full items-center justify-between rounded-2xl border border-ride-warn-line bg-ride-warn-bg px-4 py-2.5 text-left text-xs font-bold text-ride-warn-ink"
              >
                <span>
                  {needsMe && needsMe.myRole !== mode
                    ? `A ride as ${mode === "passenger" ? "driver" : "passenger"} needs your confirmation.`
                    : `You have an active trip as ${mode === "passenger" ? "a driver" : "a passenger"}.`}
                </span>
                <span className="flex items-center gap-1">
                  View <ArrowRightLeft className="h-3.5 w-3.5" />
                </span>
              </button>
            )}

            {mine.map((t) => (
              <ActiveTripPanel key={t.id} userId={user.id} trip={t} />
            ))}

            {mode === "passenger" ? (
              hasPassengerTripScreen ? null : request.data ? (
                <PassengerRequestPanel userId={user.id} request={request.data} />
              ) : (
                <>
                  <RideHero kind={vehicle} />
                  {!desktop && <RideMap {...mapProps} />}
                  <RideForm
                    userId={user.id}
                    pickup={pickup}
                    destination={destination}
                    onPickupChange={setPickup}
                    onDestinationChange={setDestination}
                    route={road.data}
                    routeLoading={road.isLoading}
                    onVehicleChange={setVehicle}
                  />
                  <PassengerOffers userId={user.id} />
                </>
              )
            ) : !driverCanTakeMore ? null : user.vehicleType ? (
              <>
                <DriverDashboard user={user} trips={asDriver} />
                <DriverOffers user={user} />
              </>
            ) : (
              <VehicleSetup user={user} />
            )}
          </div>
        </div>

        {desktop && (
          <aside className="min-w-0" aria-label="Map">
            <div className="sticky top-6 h-full max-h-[calc(100dvh-3rem)] min-h-[520px]">
              <RideMap {...mapProps} fill />
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
