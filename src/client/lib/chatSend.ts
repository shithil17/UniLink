import { ApiError, errorMessage, isOffline } from "./api";
import { chatGone, chatMuted, type ChatMuteState } from "../../shared/schemas/chat";

/** What went wrong with a send, in the terms the screen acts on. */
export type SendFailure =
  /** Never reached the server, or it failed on its side: keep the bubble, offer Retry and Discard. */
  | { kind: "unsent" }
  /** The server said no (refused, cooldown, rate limit, reply gone): toast, drop the bubble, give the text back. */
  | { kind: "refused"; message: string }
  /** 410 `message_gone`: the first attempt was saved, then deleted or expired. Drop the bubble, keep the text. */
  | { kind: "gone"; message: string }
  /** 403 `muted`: as refused, and the composer flips to its muted state. */
  | { kind: "muted"; message: string; mute: ChatMuteState }
  /** The session is gone: the app's own session handling takes over. */
  | { kind: "session" };

export function classifySendFailure(err: unknown): SendFailure {
  if (isOffline(err) || !(err instanceof ApiError)) return { kind: "unsent" };
  if (err.status === 401) return { kind: "session" };
  const gone = chatGone.safeParse(err.body);
  if (err.status === 410 && gone.success) return { kind: "gone", message: gone.data.message };
  if (err.status === 403) {
    const muted = chatMuted.safeParse(err.body);
    if (muted.success) {
      return {
        kind: "muted",
        message: muted.data.message,
        mute: { until: muted.data.until, reason: muted.data.reason },
      };
    }
    return { kind: "refused", message: errorMessage(err) };
  }
  // 400, 422 and 429 are answers about this message: sending the same text again would get the same answer.
  if (err.status >= 400 && err.status < 500) return { kind: "refused", message: errorMessage(err) };
  return { kind: "unsent" };
}

/** A fresh id for a message. A retry reuses it; a message fixed after a refusal gets a new one. */
export const newClientId = () => crypto.randomUUID();
