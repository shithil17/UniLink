/**
 * FRONTEND / SESSION: which pre-seeded student is "logged in", and Passenger vs Driver mode.
 * Both are remembered in localStorage so a refresh keeps you where you were.
 * Swap this for real auth later: `active` should come from the signed-in user instead.
 */
import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Profile } from "../../../shared/schemas/rides";
import { ridesApi } from "./api";

export type RideMode = "passenger" | "driver";

const USER_KEY = "unilink-rides-user";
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
  profiles: Profile[];
  active: Profile | null;
  loading: boolean;
  failed: boolean;
  setActiveId: (id: number) => void;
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
  const users = useQuery({
    queryKey: ["rides", "users"],
    queryFn: ridesApi.users,
    staleTime: 60_000,
  });
  const profiles = useMemo(() => users.data ?? [], [users.data]);

  const [activeId, setActiveIdState] = useState<number | null>(() => {
    const n = Number(read(USER_KEY));
    return Number.isInteger(n) && n > 0 ? n : null;
  });
  const [mode, setModeState] = useState<RideMode>(() =>
    read(MODE_KEY) === "driver" ? "driver" : "passenger",
  );

  const active = profiles.find((p) => p.id === activeId) ?? profiles[0] ?? null;

  const [hiddenRequests, setHidden] = useState<number[]>([]);
  const [dismissedTrips, setDismissed] = useState<number[]>([]);
  const activeUserId = active?.id ?? null;
  useEffect(() => {
    if (activeUserId === null) return;
    setHidden(readIds(hiddenKey(activeUserId)));
    setDismissed(readIds(dismissedKey(activeUserId)));
  }, [activeUserId]);

  const setActiveId = useCallback((id: number) => {
    setActiveIdState(id);
    write(USER_KEY, String(id));
  }, []);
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
    profiles,
    active,
    loading: users.isPending,
    failed: users.isError,
    setActiveId,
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
