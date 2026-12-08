/** FRONTEND / SESSION: the ride session context and its hook. */
import { createContext, useContext } from "react";
import type { Profile } from "../../../shared/schemas/rides";

export type RideMode = "passenger" | "driver";

export interface RideSession {
  active: Profile | null;
  loading: boolean;
  failed: boolean;
  mode: RideMode;
  setMode: (m: RideMode) => void;
  /** Requests this driver tapped Decline on (hidden for them only; nothing is sent to the server). */
  hiddenRequests: number[];
  hideRequest: (id: number) => void;
  /** Finished trips the user already closed. */
  dismissedTrips: number[];
  dismissTrip: (id: number) => void;
}

export const Ctx = createContext<RideSession | null>(null);

export function useRideSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useRideSession must be used inside <RideSessionProvider>");
  return v;
}
