import { useEffect, useRef } from "react";
import { CHAT_RESYNC_MAX_PAGES } from "../../shared/schemas/chat";
import { toast } from "./toast";

// ceiling: looking for a linked message loads at most this many older pages (the same walk the
// reconnect resync is bounded by), a few hundred messages: far more than a week of a class chat
// holds in practice. Past it the message counts as gone. Revisit if rooms get busy enough that a
// notification points further back than that.
export const DEEP_LINK_MAX_PAGES = CHAT_RESYNC_MAX_PAGES;

type Request = { id: number; pages: number };

/**
 * Opens a room at a linked message (`?message=`). Once the room is ready it waits for the message to
 * be in the loaded list, loading older pages until it is, or until the loaded range is older than its
 * id, or the page budget runs out (then it is gone). A page that fails to load ends the run quietly
 * (the load already said so). Found: `reveal` scrolls to it and marks it. Gone:
 * the room stays at the bottom and a toast says so. Either way it runs once per link and then `done`
 * removes the parameter, so a refresh or resync never repeats it, and a second link to the same room
 * (the parameter set again) starts a new run.
 */
export function useMessageDeepLink({
  messageId,
  ready,
  items,
  hasOlder,
  loadingOlder,
  loadOlder,
  reveal,
  done,
}: {
  messageId: number | undefined;
  ready: boolean;
  /** The loaded messages, oldest first. */
  items: readonly { id: number }[];
  hasOlder: boolean;
  loadingOlder: boolean;
  /** Resolves false when the page failed to load (already toasted). */
  loadOlder: () => Promise<boolean>;
  /** Scrolls to and marks the message; false when it is not on screen. */
  reveal: (id: number) => boolean;
  /** The run is over: take the parameter off the address. */
  done: () => void;
}) {
  // The run in progress. A ref, not state: every step is driven by the room's own changes (it
  // loaded, an older page arrived), and the run must not restart when it ends.
  const request = useRef<Request | null>(null);
  const lastSeen = useRef<number | undefined>(undefined);

  const oldest = items[0]?.id;
  const loaded = messageId !== undefined && items.some((m) => m.id === messageId);
  useEffect(() => {
    // A new link starts a run; the parameter going away (or staying the same) does not.
    if (messageId !== lastSeen.current) {
      lastSeen.current = messageId;
      request.current = messageId === undefined ? null : { id: messageId, pages: 0 };
    }
    const run = request.current;
    if (!run || !ready) return;
    if (loaded) {
      reveal(run.id);
    } else if (
      loadingOlder ||
      (hasOlder && (oldest === undefined || oldest > run.id) && run.pages < DEEP_LINK_MAX_PAGES)
    ) {
      if (!loadingOlder) {
        run.pages += 1;
        // A failed page ends the run after the one toast it already showed: no retries, no "gone".
        void loadOlder().then((ok) => {
          if (ok || request.current !== run) return;
          request.current = null;
          done();
        });
      }
      return;
    } else {
      toast("That message is gone. Here is the room.");
    }
    request.current = null;
    done();
  }, [messageId, ready, loaded, oldest, hasOlder, loadingOlder, loadOlder, reveal, done]);
}
