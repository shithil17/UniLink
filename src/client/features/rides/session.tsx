/**
 * FRONTEND / SESSION: the signed-in student's ride profile, and Passenger vs Driver mode.
 * Mode and per-user hidden/dismissed lists are remembered in localStorage so a refresh keeps you
 * where you were.
 */
import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { Profile } from "../../../shared/schemas/rides";
import { ridesApi } from "./api";

export type RideMode = "passenger" | "driver";

const MODE_KEY = "unilink-rides-mode";
const hiddenKey = (userId: number) => `unilink-rides-hidden-${userId}`;
const dismissedKey = (userId: number) => `unilink-rides-dismissed-${userId}`;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the choice still works for this visit.
  }
}
function readIds(key: string): number[] {
  try {
    const parsed: unknown = JSON.parse(read(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === "number") : [];
  } catch {
    return [];
  }
}

interface RideSession {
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

const Ctx = createContext<RideSession | null>(null);

export function RideSessionProvider({ children }: { children: ReactNode }) {
  const me = useQuery({
    queryKey: ["rides", "me"],
    queryFn: ridesApi.me,
    staleTime: 60_000,
  });
  const [mode, setModeState] = useState<RideMode>(() =>
    read(MODE_KEY) === "driver" ? "driver" : "passenger",
  );

  const active = me.data ?? null;

  const [hiddenRequests, setHidden] = useState<number[]>([]);
  const [dismissedTrips, setDismissed] = useState<number[]>([]);
  const activeUserId = active?.id ?? null;
  useEffect(() => {
    if (activeUserId === null) return;
    setHidden(readIds(hiddenKey(activeUserId)));
    setDismissed(readIds(dismissedKey(activeUserId)));
  }, [activeUserId]);

  const setMode = useCallback((m: RideMode) => {
    setModeState(m);
    write(MODE_KEY, m);
  }, []);
  const hideRequest = useCallback(
    (id: number) => {
      if (activeUserId === null) return;
      setHidden((prev) => {
        const next = [...prev, id].slice(-200);
        write(hiddenKey(activeUserId), JSON.stringify(next));
        return next;
      });
    },
    [activeUserId],
  );
  const dismissTrip = useCallback(
    (id: number) => {
      if (activeUserId === null) return;
      setDismissed((prev) => {
        const next = [...prev, id].slice(-50);
        write(dismissedKey(activeUserId), JSON.stringify(next));
        return next;
      });
    },
    [activeUserId],
  );

  const value: RideSession = {
    active,
    loading: me.isPending,
    failed: me.isError,
    mode,
    setMode,
    hiddenRequests,
    hideRequest,
    dismissedTrips,
    dismissTrip,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useRideSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useRideSession must be used inside <RideSessionProvider>");
  return v;
}
