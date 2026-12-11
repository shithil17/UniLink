import {
  CHAT_MESSAGE_TTL_MS,
  type ChatEvent,
  type ChatMessage,
  type ChatReactionKey,
} from "../../shared/schemas/chat";

/*
 * The open chat's messages, as pure functions over a list kept oldest first (ids rise with time).
 * The React hook only wires these to the socket, the fetches and the clock.
 */

type Reactions = ChatMessage["reactions"];

/** A message the person sent that the server has not confirmed yet (or could not reach). */
export type PendingMessage = {
  clientId: string;
  body: string;
  replyToId: number | null;
  /** The quote shown while it waits, copied from the loaded original. */
  replyTo: ChatMessage["replyTo"];
  createdAt: number;
  status: "sending" | "failed";
};

export type ChatState = {
  /** Oldest first. */
  items: ChatMessage[];
  /** Pass to the list route for older messages; null when there are none. */
  nextCursor: string | null;
  pending: PendingMessage[];
  /**
   * The newest id known to be in one unbroken run with the oldest loaded rows. A successful load or
   * resync sets it; message events move it only while no resync is owed. `mergeLatest` keeps older
   * rows only when the fetched page reaches back to it, so a gap of missed messages is never hidden
   * by a row that arrived live after the socket came back.
   */
  syncedTo: number;
  /** True from the socket dropping (or opening) until the next successful resync. */
  owed: boolean;
};

export const emptyChat: ChatState = {
  items: [],
  nextCursor: null,
  pending: [],
  syncedTo: 0,
  owed: true,
};

/** A page as the list route returns it: newest first. */
export type ChatPageData = { items: ChatMessage[]; nextCursor: string | null };

const byId = (a: ChatMessage, b: ChatMessage) => a.id - b.id;
const expiresAt = (createdAt: number) => createdAt + CHAT_MESSAGE_TTL_MS;

/**
 * Adds a message, or replaces the one with the same id, keeping the list sorted. A `message` event is
 * the same for everyone, so its `myReaction` is null: a message already loaded keeps its own.
 */
export function upsertMessage(items: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const index = items.findIndex((m) => m.id === message.id);
  if (index >= 0) {
    const next = items.slice();
    next[index] = { ...message, myReaction: items[index].myReaction };
    return next;
  }
  return [...items, message].sort(byId);
}

/** Drops a message, and turns every loaded quote of it into "unavailable". */
export function removeMessage(items: ChatMessage[], id: number): ChatMessage[] {
  return items
    .filter((m) => m.id !== id)
    .map((m) => (m.replyTo?.id === id ? { ...m, replyTo: { id, message: null } } : m));
}

/**
 * Sets a message's reaction counts. My own reaction is kept, unless its count fell to nothing (then
 * it is gone for everyone, me included).
 */
export function applyReactions(
  items: ChatMessage[],
  id: number,
  reactions: Reactions,
): ChatMessage[] {
  return items.map((m) => {
    if (m.id !== id) return m;
    const mine: ChatReactionKey | null =
      m.myReaction && reactions.some((r) => r.reaction === m.myReaction) ? m.myReaction : null;
    return { ...m, reactions, myReaction: mine };
  });
}

/** Messages and quotes past their 24 hours are gone. Returns the same array when nothing expired. */
export function dropExpired(items: ChatMessage[], now: number): ChatMessage[] {
  let changed = false;
  const next: ChatMessage[] = [];
  for (const m of items) {
    if (expiresAt(m.createdAt) <= now) {
      changed = true;
      continue;
    }
    if (m.replyTo?.message && expiresAt(m.replyTo.message.createdAt) <= now) {
      changed = true;
      next.push({ ...m, replyTo: { id: m.replyTo.id, message: null } });
      continue;
    }
    next.push(m);
  }
  return changed ? next : items;
}

/** The next instant at which a message or a quote expires, or null with nothing to expire. */
export function nextExpiry(items: ChatMessage[]): number | null {
  let soonest: number | null = null;
  for (const m of items) {
    const times = [expiresAt(m.createdAt)];
    if (m.replyTo?.message) times.push(expiresAt(m.replyTo.message.createdAt));
    for (const t of times) if (soonest === null || t < soonest) soonest = t;
  }
  return soonest;
}

/** One socket event applied to the list. */
export function applyEvent(items: ChatMessage[], event: ChatEvent): ChatMessage[] {
  switch (event.type) {
    case "message":
      return upsertMessage(items, event.message);
    case "removed":
      return removeMessage(items, event.id);
    case "reactions":
      return applyReactions(items, event.id, event.reactions);
  }
}

/**
 * What a list holds after the latest page is fetched again (on every socket open and on return to the
 * foreground).
 *
 * - Rows inside the fetched id range are replaced by the fetched ones: that picks up deletions and
 *   reactions that were missed. Nothing newer than the page is kept except what `buffered` brings
 *   back: a newest message deleted while the socket was down must not stay as a ghost.
 * - Rows older than the fetched page stay only when there is no gap: the page must reach back to
 *   `syncedTo`, the newest id known to be contiguous. Otherwise they are dropped and the fetched
 *   page's cursor is used, so scrolling up never skips messages.
 * - `buffered` are the events that arrived while the fetch was in flight. They are applied last, so a
 *   message received or removed during the fetch wins over the snapshot.
 */
export function mergeLatest(
  current: ChatState,
  fetched: ChatPageData,
  buffered: ChatEvent[] = [],
): ChatState {
  const page = fetched.items.slice().sort(byId);
  const newest = buffered.reduce(
    (n, e) => (e.type === "message" ? Math.max(n, e.message.id) : n),
    page.length > 0 ? page[page.length - 1].id : 0,
  );
  // An empty room now: nothing is in range and nothing older can exist.
  if (page.length === 0) {
    return {
      ...current,
      items: buffered.reduce(applyEvent, []),
      nextCursor: null,
      syncedTo: newest,
      owed: false,
    };
  }
  const min = page[0].id;
  const touches = min <= current.syncedTo;
  const older = touches ? current.items.filter((m) => m.id < min) : [];
  // Kept older rows bring their own cursor; with none, the fetched page is now the oldest.
  const nextCursor = older.length > 0 ? current.nextCursor : fetched.nextCursor;
  return {
    ...current,
    items: buffered.reduce(applyEvent, [...older, ...page]),
    nextCursor,
    syncedTo: newest,
    owed: false,
  };
}

/**
 * Prepends an older page (newest first, as fetched) in front of what is loaded. `buffered` are the
 * events that arrived while it was in flight: they are replayed over the rows of that page only, so
 * a removal during the fetch does not come back, and a new message is not added twice.
 */
export function prependOlder(
  current: ChatState,
  fetched: ChatPageData,
  buffered: ChatEvent[] = [],
): ChatState {
  const ids = new Set(fetched.items.map((m) => m.id));
  const replayed = buffered.reduce(
    (rows, e) => (e.type === "message" && !ids.has(e.message.id) ? rows : applyEvent(rows, e)),
    fetched.items,
  );
  let items = current.items;
  for (const m of replayed) {
    if (!items.some((x) => x.id === m.id)) items = [...items, m];
  }
  return { ...current, items: items.slice().sort(byId), nextCursor: fetched.nextCursor };
}

/** Removes the pending bubble a real message with the same client id now stands for. */
const settle = (pending: PendingMessage[], clientId: string) =>
  pending.filter((p) => p.clientId !== clientId);

export type ChatAction =
  | { type: "loaded"; page: ChatPageData }
  | { type: "older"; page: ChatPageData; buffered: ChatEvent[]; cursor: string }
  /** The socket dropped or opened: a resync is owed, and events stop extending the contiguous run. */
  | { type: "desync" }
  | { type: "resync"; page: ChatPageData; buffered: ChatEvent[] }
  | { type: "event"; event: ChatEvent }
  /** The send's HTTP answer: the saved message. */
  | { type: "sent"; message: ChatMessage }
  | { type: "pendingAdd"; pending: PendingMessage }
  | { type: "pendingStatus"; clientId: string; status: PendingMessage["status"] }
  | { type: "pendingRemove"; clientId: string }
  | { type: "expire"; now: number }
  | { type: "reset" };

/** A new message extends the contiguous run, but only while no resync is owed. */
function advance(state: ChatState, event: ChatEvent): number {
  if (state.owed || event.type !== "message") return state.syncedTo;
  return Math.max(state.syncedTo, event.message.id);
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "reset":
      return emptyChat;
    case "loaded":
      return {
        items: action.page.items.slice().sort(byId),
        nextCursor: action.page.nextCursor,
        pending: state.pending,
        syncedTo: action.page.items.reduce((n, m) => Math.max(n, m.id), 0),
        owed: false,
      };
    case "desync":
      return state.owed ? state : { ...state, owed: true };
    case "older":
      // A resync reset the list since this page was asked for: its cursor no longer fits.
      if (state.nextCursor !== action.cursor) return state;
      return prependOlder(state, action.page, action.buffered);
    case "resync": {
      const merged = mergeLatest(state, action.page, action.buffered);
      // A message that arrived during the fetch may be one of my own pending ones.
      const pending = merged.items.reduce((p, m) => settle(p, m.clientId), state.pending);
      return { ...merged, pending };
    }
    case "event": {
      const items = applyEvent(state.items, action.event);
      const pending =
        action.event.type === "message"
          ? settle(state.pending, action.event.message.clientId)
          : state.pending;
      return { ...state, items, pending, syncedTo: advance(state, action.event) };
    }
    case "sent":
      return {
        ...state,
        items: upsertMessage(state.items, action.message),
        pending: settle(state.pending, action.message.clientId),
        syncedTo: advance(state, { type: "message", message: action.message }),
      };
    case "pendingAdd":
      return {
        ...state,
        pending: [...settle(state.pending, action.pending.clientId), action.pending],
      };
    case "pendingStatus":
      return {
        ...state,
        pending: state.pending.map((p) =>
          p.clientId === action.clientId ? { ...p, status: action.status } : p,
        ),
      };
    case "pendingRemove":
      return { ...state, pending: settle(state.pending, action.clientId) };
    case "expire": {
      const items = dropExpired(state.items, action.now);
      return items === state.items ? state : { ...state, items };
    }
  }
}

/**
 * Orders overlapping fetches of the latest page: `start()` numbers a fetch as it begins, and
 * `accept(n)` says whether its answer may still be applied, which it may not once a fetch that
 * began later has been.
 */
export function createFetchOrder() {
  let started = 0;
  let applied = 0;
  return {
    start: () => ++started,
    accept(n: number) {
      if (n < applied) return false;
      applied = n;
      return true;
    },
  };
}
