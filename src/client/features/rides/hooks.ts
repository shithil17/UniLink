/**
 * FRONTEND / LIVE DATA: TanStack Query hooks that keep passenger and driver screens in sync.
 * "Real time" = fast polling (POLL_MS). Every mutation also invalidates all ride queries, so the
 * person who acted sees the result instantly and the other side sees it within one poll.
 * To go faster or switch to WebSockets later, change only this file.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api";
import type { MessageView, RideType } from "../../../shared/schemas/rides";
import { ridesApi } from "./api";

export const POLL_MS = 2500;
const CHAT_POLL_MS = 1500;
const OFFERS_POLL_MS = 6000;

export function useCurrentTrips(userId: number) {
  return useQuery({
    queryKey: ["rides", userId, "trips"],
    queryFn: () => ridesApi.currentTrips(userId),
    refetchInterval: POLL_MS,
  });
}

export function useMyRequest(userId: number, enabled: boolean) {
  return useQuery({
    queryKey: ["rides", userId, "my-request"],
    queryFn: () => ridesApi.myRequest(userId),
    refetchInterval: POLL_MS,
    enabled,
  });
}

export function useOpenRequests(userId: number, type: RideType, enabled: boolean) {
  return useQuery({
    queryKey: ["rides", userId, "open-requests", type],
    queryFn: () => ridesApi.openRequests(userId, type),
    refetchInterval: POLL_MS,
    enabled,
  });
}

export function useMyBids(userId: number, enabled: boolean) {
  return useQuery({
    queryKey: ["rides", userId, "my-bids"],
    queryFn: () => ridesApi.myBids(userId),
    refetchInterval: POLL_MS,
    enabled,
  });
}

export function useOffers(userId: number, mine: boolean, enabled = true) {
  return useQuery({
    queryKey: ["rides", userId, "offers", mine],
    queryFn: () => ridesApi.offers(userId, mine),
    refetchInterval: OFFERS_POLL_MS,
    enabled,
  });
}

/** Chat: only fetches messages newer than the last one it already has. */
export function useTripMessages(userId: number, tripId: number, open: boolean) {
  const qc = useQueryClient();
  const key = ["rides", userId, "messages", tripId] as const;
  return useQuery({
    queryKey: key,
    queryFn: async (): Promise<MessageView[]> => {
      const prev = qc.getQueryData<MessageView[]>(key) ?? [];
      const fresh = await ridesApi.messages(userId, tripId, prev.at(-1)?.id ?? 0);
      return fresh.length > 0 ? [...prev, ...fresh] : prev;
    },
    refetchInterval: open ? CHAT_POLL_MS : false,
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
    createRequest: useAction((i: Parameters<typeof ridesApi.createRequest>[1]) =>
      ridesApi.createRequest(userId, i),
    ),
    cancelRequest: useAction(
      (id: number) => ridesApi.cancelRequest(userId, id),
      "Request cancelled",
    ),
    acceptBid: useAction((bidId: number) => ridesApi.acceptBid(userId, bidId), "Ride confirmed!"),
    declineBid: useAction((bidId: number) => ridesApi.declineBid(userId, bidId)),
    acceptRequest: useAction((id: number) => ridesApi.acceptRequest(userId, id), "Ride confirmed!"),
    placeBid: useAction(
      (a: { id: number; counterFareBdt: number; note?: string }) =>
        ridesApi.placeBid(userId, a.id, { counterFareBdt: a.counterFareBdt, note: a.note }),
      "Counter-fare sent",
    ),
    createOffer: useAction(
      (i: Parameters<typeof ridesApi.createOffer>[1]) => ridesApi.createOffer(userId, i),
      "Ride offer published",
    ),
    cancelOffer: useAction((id: number) => ridesApi.cancelOffer(userId, id), "Offer cancelled"),
    bookSeat: useAction((id: number) => ridesApi.bookSeat(userId, id), "Seat booked!"),
    setTripStatus: useAction(
      (a: { id: number; status: Parameters<typeof ridesApi.setTripStatus>[2] }) =>
        ridesApi.setTripStatus(userId, a.id, a.status),
    ),
    rateTrip: useAction(
      (a: { id: number; rating: number }) => ridesApi.rateTrip(userId, a.id, a.rating),
      "Rating submitted!",
    ),
    sendMessage: useMutation({
      mutationFn: (a: { tripId: number; body: string }) =>
        ridesApi.sendMessage(userId, a.tripId, a.body),
      onSuccess: (_m, a) =>
        void qc.invalidateQueries({ queryKey: ["rides", userId, "messages", a.tripId] }),
      onError: (err) => toast.error(errorMessage(err)),
    }),
    updateVehicle: useAction(
      (i: Parameters<typeof ridesApi.updateVehicle>[1]) => ridesApi.updateVehicle(userId, i),
      "Vehicle saved",
    ),
  };
}
