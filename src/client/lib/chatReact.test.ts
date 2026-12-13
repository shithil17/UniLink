import { describe, expect, it } from "vite-plus/test";
import type { ChatReactionKey, ChatReactResult } from "../../shared/schemas/chat";
import { createReactions } from "./chatReact";

type Key = ChatReactionKey | null;

function setup(initial: Key = null) {
  let mine: Key = initial;
  const sent: Key[] = [];
  const settled: ChatReactResult[] = [];
  const failed: unknown[] = [];
  const gates: { resolve: (r: ChatReactResult) => void; reject: (e: unknown) => void }[] = [];
  const react = createReactions({
    mine: () => mine,
    move: (_id, r) => {
      mine = r;
    },
    put: (_id, r) => {
      sent.push(r);
      return new Promise((resolve, reject) => gates.push({ resolve, reject }));
    },
    settle: (_id, r) => settled.push(r),
    fail: (_id, e) => failed.push(e),
  });
  const answer = (i: number, r: Key) =>
    gates[i].resolve({ reactions: r ? [{ reaction: r, count: 1 }] : [], myReaction: r });
  return { react, sent, settled, failed, gates, answer, mine: () => mine };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("createReactions", () => {
  it("moves mine at once and settles on the answer", async () => {
    const t = setup();
    const done = t.react.tap(1, "like");
    expect(t.mine()).toBe("like");
    t.answer(0, "like");
    await done;
    expect(t.sent).toEqual(["like"]);
    expect(t.settled).toHaveLength(1);
  });

  it("the same one removes and another swaps", async () => {
    const t = setup("like");
    const a = t.react.tap(1, "like");
    expect(t.mine()).toBeNull();
    t.answer(0, null);
    await a;
    const b = t.react.tap(1, "love");
    expect(t.mine()).toBe("love");
    t.answer(1, "love");
    await b;
  });

  it("overlapping taps: one request at a time, last tap wins, the older answer does not settle", async () => {
    const t = setup();
    const first = t.react.tap(1, "like");
    void t.react.tap(1, "love");
    void t.react.tap(1, "wow");
    expect(t.mine()).toBe("wow");
    expect(t.sent).toEqual(["like"]);
    t.answer(0, "like");
    await tick();
    // The older answer must not overwrite the newer choice.
    expect(t.settled).toEqual([]);
    expect(t.mine()).toBe("wow");
    expect(t.sent).toEqual(["like", "wow"]);
    t.answer(1, "wow");
    await first;
    expect(t.settled).toEqual([{ reactions: [{ reaction: "wow", count: 1 }], myReaction: "wow" }]);
  });

  it("a double tap that cancels itself ends where it started", async () => {
    const t = setup();
    const first = t.react.tap(1, "like");
    void t.react.tap(1, "like");
    expect(t.mine()).toBeNull();
    t.answer(0, "like");
    await tick();
    expect(t.sent).toEqual(["like", null]);
    t.answer(1, null);
    await first;
    expect(t.mine()).toBeNull();
  });

  it("a failure rolls back to the last confirmed reaction, not the one before the tap", async () => {
    const t = setup("like");
    const first = t.react.tap(1, "love");
    void t.react.tap(1, "wow");
    t.answer(0, "love");
    await tick();
    t.gates[1].reject(new Error("offline"));
    await first;
    expect(t.mine()).toBe("love");
    expect(t.failed).toHaveLength(1);
    expect(t.settled).toEqual([]);
  });

  it("ignores a message that is not loaded", async () => {
    const react = createReactions({
      mine: () => undefined,
      move: () => {
        throw new Error("moved");
      },
      put: () => Promise.reject(new Error("sent")),
      settle: () => {},
      fail: () => {},
    });
    await react.tap(9, "like");
  });
});
