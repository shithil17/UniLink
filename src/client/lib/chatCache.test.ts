import { describe, expect, it } from "vite-plus/test";
import { CHAT_MESSAGE_TTL_MS, type ChatEvent, type ChatMessage } from "../../shared/schemas/chat";
import {
  applyReactions,
  nextReaction,
  setMine,
  settleReaction,
  chatReducer,
  createFetchOrder,
  dropExpired,
  emptyChat,
  mergeLatest,
  prependOlder,
  nextExpiry,
  removeMessage,
  upsertMessage,
  type ChatState,
  type PendingMessage,
} from "./chatCache";

const NOW = 1_800_000_000_000;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const msg = (id: number, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  clientId: uuid(id),
  username: "ann",
  body: `m${id}`,
  createdAt: NOW - 1000,
  replyTo: null,
  reactions: [],
  myReaction: null,
  ...over,
});
const ids = (items: ChatMessage[]) => items.map((m) => m.id);
const state = (items: ChatMessage[], nextCursor: string | null = null): ChatState => ({
  ...emptyChat,
  items,
  nextCursor,
  syncedTo: items.reduce((n, m) => Math.max(n, m.id), 0),
  owed: false,
});
/** A fetched page is newest first. */
const page = (idList: number[], nextCursor: string | null = null) => ({
  items: idList.map((i) => msg(i)).reverse(),
  nextCursor,
});

describe("upsertMessage", () => {
  it("inserts in id order", () => {
    expect(ids(upsertMessage([msg(1), msg(3)], msg(2)))).toEqual([1, 2, 3]);
  });

  it("replaces by id without duplicating, and keeps my own reaction", () => {
    const loaded = [msg(1, { myReaction: "love" })];
    const next = upsertMessage(loaded, msg(1, { body: "again", myReaction: null }));
    expect(next).toHaveLength(1);
    expect(next[0].body).toBe("again");
    expect(next[0].myReaction).toBe("love");
  });
});

describe("a restored old message", () => {
  const restored = { type: "message", message: msg(20) } satisfies ChatEvent;

  it("is left for the older page while older messages are unloaded, so there is no hole", () => {
    const loaded = state([msg(50), msg(60)], "50");
    expect(ids(chatReducer(loaded, { type: "event", event: restored }).items)).toEqual([50, 60]);
  });

  it("is inserted in order once everything older is loaded", () => {
    const loaded = state([msg(50), msg(60)], null);
    expect(ids(chatReducer(loaded, { type: "event", event: restored }).items)).toEqual([
      20, 50, 60,
    ]);
  });

  it("still replaces a loaded message of that id, and a newer new one is added", () => {
    const loaded = state([msg(50), msg(60)], "50");
    const live = { type: "message", message: msg(70) } satisfies ChatEvent;
    expect(ids(chatReducer(loaded, { type: "event", event: live }).items)).toEqual([50, 60, 70]);
  });
});

describe("removeMessage", () => {
  it("drops the message and makes loaded quotes of it unavailable", () => {
    const quoted = msg(2, {
      replyTo: { id: 1, message: { username: "ann", body: "m1", createdAt: NOW } },
    });
    const next = removeMessage([msg(1), quoted], 1);
    expect(ids(next)).toEqual([2]);
    expect(next[0].replyTo).toEqual({ id: 1, message: null });
  });
});

describe("applyReactions", () => {
  it("sets counts and keeps my reaction while it still counts", () => {
    const next = applyReactions([msg(1, { myReaction: "like" })], 1, [
      { reaction: "like", count: 2 },
      { reaction: "love", count: 1 },
    ]);
    expect(next[0].reactions).toHaveLength(2);
    expect(next[0].myReaction).toBe("like");
  });

  it("never clears my reaction on an event, and keeps its chip", () => {
    // Computed by the server before my tap landed: it knows nothing of mine.
    const next = applyReactions([msg(1, { myReaction: "love" })], 1, [
      { reaction: "like", count: 1 },
    ]);
    expect(next[0].myReaction).toBe("love");
    expect(next[0].reactions).toEqual([
      { reaction: "like", count: 1 },
      { reaction: "love", count: 1 },
    ]);
  });

  it("does not double count when the event already includes mine", () => {
    const next = applyReactions([msg(1, { myReaction: "like" })], 1, [
      { reaction: "like", count: 2 },
    ]);
    expect(next[0].reactions).toEqual([{ reaction: "like", count: 2 }]);
  });
});

describe("setMine and settleReaction", () => {
  const base = msg(1, { reactions: [{ reaction: "like", count: 2 }], myReaction: "like" });

  it("adds, swaps and removes mine with the counts", () => {
    const add = setMine([msg(1)], 1, "wow");
    expect(add[0]).toMatchObject({ myReaction: "wow", reactions: [{ reaction: "wow", count: 1 }] });
    const swap = setMine([base], 1, "love");
    expect(swap[0].reactions).toEqual([
      { reaction: "like", count: 1 },
      { reaction: "love", count: 1 },
    ]);
    const gone = setMine(
      [msg(1, { reactions: [{ reaction: "like", count: 1 }], myReaction: "like" })],
      1,
      null,
    );
    expect(gone[0]).toMatchObject({ myReaction: null, reactions: [] });
  });

  it("rolls back to the confirmed reaction by moving mine back", () => {
    const optimistic = setMine([base], 1, "love");
    expect(setMine(optimistic, 1, "like")[0]).toEqual(base);
  });

  it("takes the server's answer as it is", () => {
    const next = settleReaction([base], 1, {
      reactions: [{ reaction: "love", count: 3 }],
      myReaction: "love",
    });
    expect(next[0]).toMatchObject({
      myReaction: "love",
      reactions: [{ reaction: "love", count: 3 }],
    });
  });

  it("nextReaction: the same one removes, another swaps", () => {
    expect(nextReaction("like", "like")).toBeNull();
    expect(nextReaction("like", "love")).toBe("love");
    expect(nextReaction(null, "like")).toBe("like");
  });
});

describe("expiry", () => {
  it("drops messages and quotes at createdAt + 24 hours, and returns the same list otherwise", () => {
    const old = msg(1, { createdAt: NOW - CHAT_MESSAGE_TTL_MS });
    const quotes = msg(2, {
      replyTo: {
        id: 1,
        message: { username: "ann", body: "m1", createdAt: NOW - CHAT_MESSAGE_TTL_MS },
      },
    });
    const fresh = msg(3);
    const next = dropExpired([old, quotes, fresh], NOW);
    expect(ids(next)).toEqual([2, 3]);
    expect(next[0].replyTo?.message).toBeNull();
    const same = [fresh];
    expect(dropExpired(same, NOW)).toBe(same);
  });

  it("finds the next expiry across messages and quotes", () => {
    const quote = msg(2, {
      createdAt: NOW,
      replyTo: { id: 1, message: { username: "a", body: "x", createdAt: NOW - 5000 } },
    });
    expect(nextExpiry([msg(1, { createdAt: NOW - 100 }), quote])).toBe(
      NOW - 5000 + CHAT_MESSAGE_TTL_MS,
    );
    expect(nextExpiry([])).toBeNull();
  });
});

describe("mergeLatest", () => {
  it("replaces rows in the fetched range, picking up deletions and reactions", () => {
    const current = state([msg(1), msg(2), msg(3)], "c1");
    const fetched = {
      items: [msg(3, { reactions: [{ reaction: "like", count: 1 }] }), msg(1)],
      nextCursor: "f1",
    };
    const next = mergeLatest(current, fetched);
    expect(ids(next.items)).toEqual([1, 3]);
    expect(next.items[1].reactions).toHaveLength(1);
  });

  it("keeps older loaded pages when they touch the fetched page, with their cursor", () => {
    const current = state([msg(1), msg(2), msg(3), msg(4)], "older");
    const next = mergeLatest(current, page([3, 4, 5], "f"));
    expect(ids(next.items)).toEqual([1, 2, 3, 4, 5]);
    expect(next.nextCursor).toBe("older");
  });

  it("drops older pages across a gap and uses the fetched cursor", () => {
    const current = state([msg(1), msg(2)], "older");
    const next = mergeLatest(current, page([10, 11], "f"));
    expect(ids(next.items)).toEqual([10, 11]);
    expect(next.nextCursor).toBe("f");
  });

  it("drops a newest message that was deleted while the socket was down", () => {
    const next = mergeLatest(state([msg(1), msg(2), msg(9)]), page([1, 2]));
    expect(ids(next.items)).toEqual([1, 2]);
  });

  it("does not take a live row after a reconnect for proof that nothing was missed", () => {
    const loaded = state(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => msg(i)),
      "older",
    );
    const dropped = chatReducer(loaded, { type: "desync" });
    const live = chatReducer(dropped, {
      type: "event",
      event: { type: "message", message: msg(100) },
    });
    expect(ids(live.items)).toContain(100);
    const next = chatReducer(live, {
      type: "resync",
      page: page([60, 70, 80, 90, 100], "f"),
      buffered: [],
    });
    expect(ids(next.items)).toEqual([60, 70, 80, 90, 100]);
    expect(next.nextCursor).toBe("f");
    expect(next.owed).toBe(false);
  });

  it("follows live messages while nothing is owed, so older rows survive the next resync", () => {
    const live = chatReducer(state([msg(1), msg(2)], "older"), {
      type: "event",
      event: { type: "message", message: msg(3) },
    });
    const next = mergeLatest(live, page([3], "f"));
    expect(ids(next.items)).toEqual([1, 2, 3]);
    expect(next.nextCursor).toBe("older");
  });

  it("lets an event received during the fetch win over the snapshot", () => {
    const next = mergeLatest(state([msg(1)]), page([1, 2, 3]), [
      { type: "removed", id: 2 },
      { type: "message", message: msg(4) },
    ]);
    expect(ids(next.items)).toEqual([1, 3, 4]);
  });

  it("empties the list when the room is empty now", () => {
    expect(mergeLatest(state([msg(1)], "x"), { items: [], nextCursor: null })).toMatchObject({
      items: [],
      nextCursor: null,
    });
  });
});

const pending = (n: number, over: Partial<PendingMessage> = {}): PendingMessage => ({
  clientId: uuid(n),
  body: "hello",
  replyToId: null,
  replyTo: null,
  createdAt: NOW,
  status: "sending",
  ...over,
});

describe("createFetchOrder", () => {
  it("refuses an answer from a fetch that started before one already applied", () => {
    const order = createFetchOrder();
    const first = order.start();
    const second = order.start();
    expect(order.accept(second)).toBe(true);
    expect(order.accept(first)).toBe(false);
    expect(order.accept(order.start())).toBe(true);
  });
});

describe("older pages", () => {
  const events: ChatEvent[] = [
    { type: "removed", id: 3 },
    { type: "message", message: msg(99) },
  ];

  it("replays a removal that arrived during the fetch, without adding a brand-new message", () => {
    const current = { ...state([msg(10), msg(11)], "c") };
    const next = prependOlder(current, page([2, 3, 4], "c2"), events);
    expect(ids(next.items)).toEqual([2, 4, 10, 11]);
  });

  it("makes a quote of the removed message unavailable in the fetched rows", () => {
    const quoted = msg(4, {
      replyTo: { id: 3, message: { username: "a", body: "x", createdAt: NOW } },
    });
    const next = prependOlder(
      state([msg(10)], "c"),
      { items: [quoted, msg(3)], nextCursor: null },
      [{ type: "removed", id: 3 }],
    );
    expect(next.items.find((m) => m.id === 4)?.replyTo?.message).toBeNull();
  });

  it("ignores a page asked for before a resync reset the list", () => {
    const current = state([msg(10)], "new-cursor");
    const next = chatReducer(current, {
      type: "older",
      page: page([1, 2], null),
      buffered: [],
      cursor: "old-cursor",
    });
    expect(next).toBe(current);
  });
});

describe("chatReducer pending messages", () => {
  it("shows one message whichever of the socket event and the HTTP answer comes first", () => {
    const sent = msg(7, { clientId: uuid(1) });
    const base = chatReducer(emptyChat, { type: "pendingAdd", pending: pending(1) });
    const socketFirst = chatReducer(
      chatReducer(base, { type: "event", event: { type: "message", message: sent } }),
      { type: "sent", message: sent },
    );
    const httpFirst = chatReducer(chatReducer(base, { type: "sent", message: sent }), {
      type: "event",
      event: { type: "message", message: sent },
    });
    for (const result of [socketFirst, httpFirst]) {
      expect(ids(result.items)).toEqual([7]);
      expect(result.pending).toEqual([]);
    }
  });

  it("settles a pending bubble whose message arrived during a resync", () => {
    const base = chatReducer(emptyChat, { type: "pendingAdd", pending: pending(1) });
    const next = chatReducer(base, {
      type: "resync",
      page: { items: [msg(5, { clientId: uuid(1) })], nextCursor: null },
      buffered: [],
    });
    expect(next.pending).toEqual([]);
  });

  it("marks a pending bubble failed and removes it", () => {
    const base = chatReducer(emptyChat, { type: "pendingAdd", pending: pending(1) });
    const failed = chatReducer(base, {
      type: "pendingStatus",
      clientId: uuid(1),
      status: "failed",
    });
    expect(failed.pending[0].status).toBe("failed");
    expect(chatReducer(failed, { type: "pendingRemove", clientId: uuid(1) }).pending).toEqual([]);
  });

  it("a message event for a loaded message keeps my reaction", () => {
    const loaded = chatReducer(emptyChat, {
      type: "loaded",
      page: { items: [msg(1, { myReaction: "wow" })], nextCursor: null },
    });
    const next = chatReducer(loaded, {
      type: "event",
      event: { type: "message", message: msg(1) },
    });
    expect(next.items[0].myReaction).toBe("wow");
  });
});
