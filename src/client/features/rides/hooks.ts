/**
 * FRONTEND / LIVE DATA: TanStack Query hooks that keep passenger and driver screens in sync.
 * "Real time" = fast polling (POLL_MS). Every mutation also invalidates all ride queries, so the
 * person who acted sees the result instantly and the other side sees it within one poll.
 * To go faster or switch to WebSockets later, change only this file.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api";
import type { MessageView, RideType } from "../../../shared/schemas/rides";
import { ridesApi } from "./api";

export const POLL_MS = 2500;
const CHAT_POLL_MS = 1500;
/** Chat drawer closed (only the unread badge needs it) or the trip is over: poll gently. */
const CHAT_IDLE_POLL_MS = 5000;
const OFFERS_POLL_MS = 6000;

export function useCurrentTrips(userId: number) {
  return useQuery({
    queryKey: ["rides", userId, "trips"],
    queryFn: () => ridesApi.currentTrips(),
    refetchInterval: POLL_MS,
  });
}

export function useMyRequest(userId: number, enabled: boolean) {
  return useQuery({
    queryKey: ["rides", userId, "my-request"],
    queryFn: () => ridesApi.myRequest(),
    refetchInterval: POLL_MS,
    enabled,
  });
}

export function useOpenRequests(userId: number, type: RideType, enabled: boolean) {
  return useQuery({
    queryKey: ["rides", userId, "open-requests", type],
    queryFn: () => ridesApi.openRequests(type),
    refetchInterval: POLL_MS,
    // Switching Bike / Car / Shared keeps the old list on screen until the new one arrives (no jump).
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useMyBids(userId: number, enabled: boolean) {
  return useQuery({
    queryKey: ["rides", userId, "my-bids"],
    queryFn: () => ridesApi.myBids(),
    refetchInterval: POLL_MS,
    enabled,
  });
}

export function useOffers(userId: number, mine: boolean, enabled = true) {
  return useQuery({
    queryKey: ["rides", userId, "offers", mine],
    queryFn: () => ridesApi.offers(mine),
    refetchInterval: OFFERS_POLL_MS,
    enabled,
  });
}

/** Chat: only fetches messages newer than the last one it already has. */
export function useTripMessages(userId: number, tripId: number, open: boolean, live = true) {
  const qc = useQueryClient();
  const key = ["rides", userId, "messages", tripId] as const;
  return useQuery({
    queryKey: key,
    queryFn: async (): Promise<MessageView[]> => {
      const prev = qc.getQueryData<MessageView[]>(key) ?? [];
      const fresh = await ridesApi.messages(tripId, prev.at(-1)?.id ?? 0);
      return fresh.length > 0 ? [...prev, ...fresh] : prev;
    },
    refetchInterval: open && live ? CHAT_POLL_MS : live ? CHAT_IDLE_POLL_MS : false,
    staleTime: 0,
  });
}

function useAction<A, R>(fn: (arg: A) => Promise<R>, success?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["rides"] });
      if (success) toast.success(success);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
}

/** Every write the Rides screens can make, bound to the active student. */
export function useRideActions(userId: number) {
  const qc = useQueryClient();
  return {
    createRequest: useAction((i: Parameters<typeof ridesApi.createRequest>[0]) =>
      ridesApi.createRequest(i),
    ),
    cancelRequest: useAction((id: number) => ridesApi.cancelRequest(id), "Request cancelled"),
    acceptBid: useAction((bidId: number) => ridesApi.acceptBid(bidId), "Ride confirmed!"),
    declineBid: useAction((bidId: number) => ridesApi.declineBid(bidId)),
    acceptRequest: useAction((id: number) => ridesApi.acceptRequest(id), "Ride confirmed!"),
    placeBid: useAction(
      (a: { id: number; counterFareBdt: number; note?: string }) =>
        ridesApi.placeBid(a.id, { counterFareBdt: a.counterFareBdt, note: a.note }),
      "Counter-fare sent",
    ),
    createOffer: useAction(
      (i: Parameters<typeof ridesApi.createOffer>[0]) => ridesApi.createOffer(i),
      "Ride offer published",
    ),
    cancelOffer: useAction((id: number) => ridesApi.cancelOffer(id), "Offer cancelled"),
    bookSeat: useAction((id: number) => ridesApi.bookSeat(id), "Seat booked!"),
    setTripStatus: useAction(
      (a: { id: number; status: Parameters<typeof ridesApi.setTripStatus>[1] }) =>
        ridesApi.setTripStatus(a.id, a.status),
    ),
    confirmTrip: useAction((id: number) => ridesApi.confirmTrip(id), "Ride confirmed!"),
    rateTrip: useAction(
      (a: { id: number; rating: number }) => ridesApi.rateTrip(a.id, a.rating),
      "Rating submitted!",
    ),
    sendMessage: useMutation({
      mutationFn: (a: { tripId: number; body: string }) => ridesApi.sendMessage(a.tripId, a.body),
      onSuccess: (_m, a) =>
        void qc.invalidateQueries({ queryKey: ["rides", userId, "messages", a.tripId] }),
      onError: (err) => toast.error(errorMessage(err)),
    }),
    updateVehicle: useAction(
      (i: Parameters<typeof ridesApi.updateVehicle>[0]) => ridesApi.updateVehicle(i),
      "Vehicle saved",
    ),
  };
}
