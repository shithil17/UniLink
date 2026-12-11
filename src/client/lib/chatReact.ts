import type { ChatReactionKey, ChatReactResult } from "../../shared/schemas/chat";
import { nextReaction } from "./chatCache";

/**
 * Taps on reactions, one request in flight per message. A tap moves my reaction at once; while a
 * request is out, further taps on that message only change what is wanted, and when the answer comes
 * the last wanted choice is sent next (so last tap wins and requests cannot overtake each other). The
 * server's answer settles the counts only when nothing newer is wanted. A failure puts mine back to
 * the last confirmed reaction, and the caller toasts.
 */
export function createReactions(deps: {
  /** My reaction on this message as the screen shows it, or undefined when it is not loaded. */
  mine: (id: number) => ChatReactionKey | null | undefined;
  /** Moves my reaction on screen (an optimistic tap, or a rollback). */
  move: (id: number, reaction: ChatReactionKey | null) => void;
  put: (id: number, reaction: ChatReactionKey | null) => Promise<ChatReactResult>;
  /** The server's answer, when it is the last word. */
  settle: (id: number, result: ChatReactResult) => void;
  /** The request failed; mine has been put back to `confirmed`. */
  fail: (id: number, err: unknown) => void;
}) {
  const busy = new Map<
    number,
    { wanted: ChatReactionKey | null; confirmed: ChatReactionKey | null }
  >();

  async function tap(id: number, tapped: ChatReactionKey): Promise<void> {
    const running = busy.get(id);
    const current = running ? running.wanted : deps.mine(id);
    if (current === undefined) return;
    const wanted = nextReaction(current, tapped);
    deps.move(id, wanted);
    if (running) {
      running.wanted = wanted;
      return;
    }
    const entry = { wanted, confirmed: current };
    busy.set(id, entry);
    try {
      for (;;) {
        const sent = entry.wanted;
        let result: ChatReactResult;
        try {
          result = await deps.put(id, sent);
        } catch (err) {
          deps.move(id, entry.confirmed);
          deps.fail(id, err);
          return;
        }
        entry.confirmed = result.myReaction;
        if (entry.wanted === sent) {
          deps.settle(id, result);
          return;
        }
      }
    } finally {
      busy.delete(id);
    }
  }

  return { tap };
}
