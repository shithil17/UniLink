/**
 * FRONTEND / API: typed fetchers for /api/rides/*.
 * Every call sends the active student's id in the X-Ride-User header (the backend's identity seam)
 * and validates the response with the shared Zod schemas.
 */
import { z } from "zod";
import { ApiError, OfflineError } from "@/lib/api";
import {
  createBidInput,
  createOfferInput,
  createRequestInput,
  messageView,
  myBidView,
  offerView,
  okView,
  profileView,
  requestView,
  sendMessageInput,
  tripStatusInput,
  tripView,
  updateVehicleInput,
  type RideType,
} from "../../../shared/schemas/rides";

const idResult = z.object({ ok: z.literal(true), id: z.number() });
const rideIdResult = z.object({ ok: z.literal(true), rideId: z.number() });

async function call<T extends z.ZodType>(
  method: "GET" | "POST" | "PATCH",
  path: string,
  userId: number | null,
  schema: T,
  body?: unknown,
): Promise<z.infer<T>> {
  let res: Response;
  try {
    res = await fetch(`/api/rides${path}`, {
      method,
      headers: {
        accept: "application/json",
        ...(userId === null ? {} : { "x-ride-user": String(userId) }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    if (err instanceof TypeError) throw new OfflineError();
    throw err;
  }
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, json);
  return schema.parse(json);
}

export const ridesApi = {
  // profiles
  users: () => call("GET", "/users", null, z.array(profileView)),
  updateVehicle: (u: number, input: z.infer<typeof updateVehicleInput>) =>
    call("PATCH", "/me/vehicle", u, profileView, input),

  // passenger
  createRequest: (u: number, input: z.input<typeof createRequestInput>) =>
    call("POST", "/requests", u, idResult, input),
  myRequest: (u: number) => call("GET", "/requests/mine", u, requestView.nullable()),
  cancelRequest: (u: number, id: number) => call("POST", `/requests/${id}/cancel`, u, okView),
  acceptBid: (u: number, bidId: number) => call("POST", `/bids/${bidId}/accept`, u, rideIdResult),
  declineBid: (u: number, bidId: number) => call("POST", `/bids/${bidId}/decline`, u, okView),

  // driver
  openRequests: (u: number, type?: RideType) =>
    call("GET", `/requests/open${type ? `?type=${type}` : ""}`, u, z.array(requestView)),
  acceptRequest: (u: number, id: number) => call("POST", `/requests/${id}/accept`, u, rideIdResult),
  placeBid: (u: number, id: number, input: z.input<typeof createBidInput>) =>
    call("POST", `/requests/${id}/bids`, u, idResult, input),
  myBids: (u: number) => call("GET", "/bids/mine", u, z.array(myBidView)),

  // offers
  offers: (u: number, mine: boolean) =>
    call("GET", `/offers${mine ? "?mine=1" : ""}`, u, z.array(offerView)),
  createOffer: (u: number, input: z.input<typeof createOfferInput>) =>
    call("POST", "/offers", u, idResult, input),
  cancelOffer: (u: number, id: number) => call("POST", `/offers/${id}/cancel`, u, okView),
  bookSeat: (u: number, id: number) => call("POST", `/offers/${id}/book`, u, rideIdResult),

  // trips + chat
  currentTrips: (u: number) => call("GET", "/trips/current", u, z.array(tripView)),
  setTripStatus: (u: number, id: number, status: z.infer<typeof tripStatusInput>["status"]) =>
    call("POST", `/trips/${id}/status`, u, okView, { status }),
  rateTrip: (u: number, id: number, rating: number) =>
    call("POST", `/trips/${id}/rate`, u, okView, { rating }),
  messages: (u: number, tripId: number, after: number) =>
    call("GET", `/trips/${tripId}/messages?after=${after}`, u, z.array(messageView)),
  sendMessage: (u: number, tripId: number, body: z.infer<typeof sendMessageInput>["body"]) =>
    call("POST", `/trips/${tripId}/messages`, u, messageView, { body }),
};
