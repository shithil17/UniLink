import {
  CHAT_REACTION_KEYS,
  type ChatAttachment,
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
  /** The uploaded files it carries. A retry sends their ids again, so it never needs the files twice. */
  attachments: ChatAttachment[];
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
   * resync sets it; message events move it only while no resync is owed. A resync walks back over
   * held older rows only when the fetched page reaches back to it (`resyncWalkTarget`), so a gap of
   * missed messages is never hidden by a row that arrived live after the socket came back.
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

/**
 * Adds a message, or replaces the one with the same id, keeping the list sorted. A `message` event is
 * the same for everyone, so its `myReaction` is null: a message already loaded keeps its own.
 */
export function upsertMessage(
  items: ChatMessage[],
  message: ChatMessage,
  hasOlder = false,
): ChatMessage[] {
  const index = items.findIndex((m) => m.id === message.id);
  if (index >= 0) {
    const next = items.slice();
    next[index] = { ...message, myReaction: items[index].myReaction };
    return next;
  }
  // A message restored from before the oldest loaded one (a mod's reversal) while older ones are still
  // unloaded would sit apart from the rest with a hole between. It arrives with the older page instead.
  if (hasOlder && items.length > 0 && message.id < items[0].id) return items;
  return [...items, message].sort(byId);
}

/** Drops a message, and turns every loaded quote of it into "unavailable". */
export function removeMessage(items: ChatMessage[], id: number): ChatMessage[] {
  return items
    .filter((m) => m.id !== id)
    .map((m) => (m.replyTo?.id === id ? { ...m, replyTo: { id, message: null } } : m));
}

const inPickerOrder = (reactions: Reactions): Reactions =>
  reactions
    .slice()
    .sort(
      (a, b) => CHAT_REACTION_KEYS.indexOf(a.reaction) - CHAT_REACTION_KEYS.indexOf(b.reaction),
    );

/**
 * Sets a message's reaction counts from an event (counts only, computed by the server at some
 * moment). My own reaction is never cleared by an event: one computed before my tap landed would
 * wipe it wrongly, and the response or the next resync is what settles it. When the counts lack my
 * reaction it is added as one, so my chip never vanishes. (A reaction of mine removed on another
 * device stays shown until the next resync.)
 */
export function applyReactions(
  items: ChatMessage[],
  id: number,
  reactions: Reactions,
): ChatMessage[] {
  return items.map((m) => {
    if (m.id !== id) return m;
    const mine = m.myReaction;
    const counts =
      mine && !reactions.some((r) => r.reaction === mine)
        ? inPickerOrder([...reactions, { reaction: mine, count: 1 }])
        : reactions;
    return { ...m, reactions: counts };
  });
}

/** What a tap on `tapped` asks for: the same one removes mine, another swaps it. */
export const nextReaction = (
  mine: ChatReactionKey | null,
  tapped: ChatReactionKey,
): ChatReactionKey | null => (mine === tapped ? null : tapped);

/**
 * Moves my reaction to `to` before the server has answered: one off the old count, one on the new.
 * Also the rollback (move back to the last confirmed one).
 */
export function setMine(
  items: ChatMessage[],
  id: number,
  to: ChatReactionKey | null,
): ChatMessage[] {
  return items.map((m) => {
    if (m.id !== id || m.myReaction === to) return m;
    const counts = new Map(m.reactions.map((r) => [r.reaction, r.count]));
    if (m.myReaction) {
      const left = (counts.get(m.myReaction) ?? 1) - 1;
      if (left > 0) counts.set(m.myReaction, left);
      else counts.delete(m.myReaction);
    }
    if (to) counts.set(to, (counts.get(to) ?? 0) + 1);
    return {
      ...m,
      myReaction: to,
      reactions: inPickerOrder([...counts].map(([reaction, count]) => ({ reaction, count }))),
    };
  });
}

/** The server's answer for one message: its counts and my reaction, taken as they are. */
export function settleReaction(
  items: ChatMessage[],
  id: number,
  result: { reactions: Reactions; myReaction: ChatReactionKey | null },
): ChatMessage[] {
  return items.map((m) => (m.id === id ? { ...m, ...result } : m));
}

/** Messages and quotes past their own expiry are gone. Returns the same array when nothing expired. */
export function dropExpired(items: ChatMessage[], now: number): ChatMessage[] {
  let changed = false;
  const next: ChatMessage[] = [];
  for (const m of items) {
    if (m.expiresAt <= now) {
      changed = true;
      continue;
    }
    if (m.replyTo?.message && m.replyTo.message.expiresAt <= now) {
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
    const times = [m.expiresAt];
    if (m.replyTo?.message) times.push(m.replyTo.message.expiresAt);
    for (const t of times) if (soonest === null || t < soonest) soonest = t;
  }
  return soonest;
}

/** One socket event applied to the list. `hasOlder` says older messages are still unloaded. */
export function applyEvent(
  items: ChatMessage[],
  event: ChatEvent,
  hasOlder = false,
): ChatMessage[] {
  switch (event.type) {
    case "message":
      return upsertMessage(items, event.message, hasOlder);
    case "removed":
      return removeMessage(items, event.id);
    case "reactions":
      return applyReactions(items, event.id, event.reactions);
  }
}

/**
 * The oldest row held that a resync must walk back to re-confirm, or null when the latest page already
 * settles every held row: no older row is held, the room has nothing older (`nextCursor` null), or the
 * page does not reach back to `syncedTo` (a gap, so older rows are dropped, not kept).
 */
export function resyncWalkTarget(current: ChatState, first: ChatPageData): number | null {
  if (first.items.length === 0 || first.nextCursor === null) return null;
  const min = first.items.reduce((n, m) => Math.min(n, m.id), Infinity);
  if (min > current.syncedTo) return null;
  const held = current.items.reduce((n, m) => Math.min(n, m.id), Infinity);
  return held < min ? held : null;
}

/**
 * Extends a freshly fetched latest page with older pages until it covers the oldest row held (see
 * `resyncWalkTarget`), the history ends, or `maxPages` older pages were read. The result is one page,
 * newest first, whose cursor continues from the last page read. A failed fetch throws, so the caller
 * applies nothing, exactly like a failed resync.
 */
export async function walkResync(
  current: ChatState,
  first: ChatPageData,
  fetchOlder: (cursor: string) => Promise<ChatPageData>,
  maxPages: number,
): Promise<ChatPageData> {
  const target = resyncWalkTarget(current, first);
  if (target === null) return first;
  let items = first.items;
  let cursor = first.nextCursor;
  let oldest = items.reduce((n, m) => Math.min(n, m.id), Infinity);
  for (let read = 0; cursor !== null && oldest > target && read < maxPages; read++) {
    const older = await fetchOlder(cursor);
    items = [...items, ...older.items];
    cursor = older.nextCursor;
    oldest = items.reduce((n, m) => Math.min(n, m.id), Infinity);
  }
  return { items, nextCursor: cursor };
}

/**
 * What a list holds after the latest page is fetched again (on every socket open and on return to the
 * foreground). `fetched` is the latest page, already extended back over the held rows by `walkResync`,
 * so every row it holds was confirmed by the server just now.
 *
 * - Rows inside the fetched id range are replaced by the fetched ones: that picks up deletions and
 *   reactions that were missed. Nothing newer than the page is kept except what `buffered` brings
 *   back: a newest message deleted while the socket was down must not stay as a ghost.
 * - Rows older than the fetched page are dropped, never kept on trust: either the walk covered them,
 *   or the room has nothing older, or the walk stopped at its page cap or a gap (then the fetched
 *   cursor continues from the last page read, so scrolling up never skips messages).
 * - `buffered` are the events that arrived while the fetches were in flight. They are applied last, so
 *   a message received or removed during them wins over the snapshot.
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
  const nextCursor = page.length === 0 ? null : fetched.nextCursor;
  return {
    ...current,
    items: buffered.reduce((rows, e) => applyEvent(rows, e, nextCursor !== null), page),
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
  /** My reaction moved before the server answered, or back after a failure. */
  | { type: "react"; id: number; reaction: ChatReactionKey | null }
  /** The server's answer to my last reaction request. */
  | {
      type: "reacted";
      id: number;
      result: { reactions: Reactions; myReaction: ChatReactionKey | null };
    }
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
      const items = applyEvent(state.items, action.event, state.nextCursor !== null);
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
    case "react":
      return { ...state, items: setMine(state.items, action.id, action.reaction) };
    case "reacted":
      return { ...state, items: settleReaction(state.items, action.id, action.result) };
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
