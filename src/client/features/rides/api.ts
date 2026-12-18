/**
 * FRONTEND / API: typed fetchers for /api/rides/*.
 * The server identifies the student from the session cookie; every response is validated with the
 * shared Zod schemas.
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
  updatePhoneInput,
  updateVehicleInput,
  type RideType,
} from "../../../shared/schemas/rides";

const idResult = z.object({ ok: z.literal(true), id: z.number() });
const rideIdResult = z.object({ ok: z.literal(true), rideId: z.number() });

async function call<T extends z.ZodType>(
  method: "GET" | "POST" | "PATCH",
  path: string,
  schema: T,
  body?: unknown,
): Promise<z.infer<T>> {
  let res: Response;
  try {
    res = await fetch(`/api/rides${path}`, {
      method,
      headers: {
        accept: "application/json",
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
  // profile
  me: () => call("GET", "/me", profileView),
  updateVehicle: (input: z.infer<typeof updateVehicleInput>) =>
    call("PATCH", "/me/vehicle", profileView, input),
  updatePhone: (input: z.input<typeof updatePhoneInput>) =>
    call("PATCH", "/me/phone", profileView, input),
  // (AI Auto-Pilot calls live in autopilotApi.ts.)

  // passenger
  createRequest: (input: z.input<typeof createRequestInput>) =>
    call("POST", "/requests", idResult, input),
  myRequest: () => call("GET", "/requests/mine", requestView.nullable()),
  cancelRequest: (id: number) => call("POST", `/requests/${id}/cancel`, okView),
  acceptBid: (bidId: number) => call("POST", `/bids/${bidId}/accept`, rideIdResult),
  declineBid: (bidId: number) => call("POST", `/bids/${bidId}/decline`, okView),

  // driver
  openRequests: (type?: RideType) =>
    call("GET", `/requests/open${type ? `?type=${type}` : ""}`, z.array(requestView)),
  acceptRequest: (id: number) => call("POST", `/requests/${id}/accept`, rideIdResult),
  placeBid: (id: number, input: z.input<typeof createBidInput>) =>
    call("POST", `/requests/${id}/bids`, idResult, input),
  myBids: () => call("GET", "/bids/mine", z.array(myBidView)),

  // offers
  offers: (mine: boolean) => call("GET", `/offers${mine ? "?mine=1" : ""}`, z.array(offerView)),
  createOffer: (input: z.input<typeof createOfferInput>) =>
    call("POST", "/offers", idResult, input),
  cancelOffer: (id: number) => call("POST", `/offers/${id}/cancel`, okView),
  bookSeat: (id: number) => call("POST", `/offers/${id}/book`, rideIdResult),

  // trips + chat
  currentTrips: () => call("GET", "/trips/current", z.array(tripView)),
  setTripStatus: (id: number, status: z.infer<typeof tripStatusInput>["status"]) =>
    call("POST", `/trips/${id}/status`, okView, { status }),
  confirmTrip: (id: number) => call("POST", `/trips/${id}/confirm`, tripView),
  rateTrip: (id: number, rating: number) => call("POST", `/trips/${id}/rate`, okView, { rating }),
  messages: (tripId: number, after: number) =>
    call("GET", `/trips/${tripId}/messages?after=${after}`, z.array(messageView)),
  sendMessage: (tripId: number, body: z.infer<typeof sendMessageInput>["body"]) =>
    call("POST", `/trips/${tripId}/messages`, messageView, { body }),
};
