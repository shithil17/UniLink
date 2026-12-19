import type { ChatEvent } from "../../shared/schemas/chat";
import type { ChatRoom } from "../chat/ChatRoom";

/**
 * Pushes chat events to the sockets of a room and closes a user's sockets. Implementations
 * may throw; use `neverThrowing()` (the one place a failure is absorbed) where the caller must not
 * fail because delivery did, which is everywhere: the message or action is already saved.
 */
export interface ChatBroadcaster {
  broadcast(roomKey: string, event: ChatEvent): Promise<void>;
  /** Closes this user's sockets in each of these rooms. */
  closeUser(userId: number, roomKeys: readonly string[]): Promise<void>;
}

/** The real broadcaster: one Durable Object per room key. */
export function chatBroadcasterFromEnv(env: Pick<Env, "CHAT_ROOMS">): ChatBroadcaster {
  const room = (roomKey: string) =>
    (env.CHAT_ROOMS as DurableObjectNamespace<ChatRoom>).getByName(roomKey);
  return neverThrowing({
    async broadcast(roomKey, event) {
      await room(roomKey).broadcast(event);
    },
    async closeUser(userId, roomKeys) {
      await Promise.all(roomKeys.map((code) => room(code).closeUser(userId)));
    },
  });
}

/**
 * Wraps a broadcaster so a failure is logged (the error name only, never its message) and never
 * thrown to the caller. Implemented here once instead of at each call site.
 */
export function neverThrowing(inner: ChatBroadcaster): ChatBroadcaster {
  const guard = async (what: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      console.error(`chat ${what} failed`, err instanceof Error ? err.name : "unknown");
    }
  };
  return {
    broadcast: (roomKey, event) => guard("broadcast", () => inner.broadcast(roomKey, event)),
    closeUser: (userId, roomKeys) => guard("close", () => inner.closeUser(userId, roomKeys)),
  };
}

/** A broadcaster for tests: records every call, and throws when `failing` is set. */
export function fakeChatBroadcaster(opts: { failing?: boolean } = {}): ChatBroadcaster & {
  failing: boolean;
  broadcasts: { roomKey: string; event: ChatEvent }[];
  closed: { userId: number; roomKeys: readonly string[] }[];
} {
  const fake = {
    failing: opts.failing ?? false,
    broadcasts: [] as { roomKey: string; event: ChatEvent }[],
    closed: [] as { userId: number; roomKeys: readonly string[] }[],
    async broadcast(roomKey: string, event: ChatEvent) {
      fake.broadcasts.push({ roomKey, event });
      if (fake.failing) throw new Error("fake broadcast refused");
    },
    async closeUser(userId: number, roomKeys: readonly string[]) {
      fake.closed.push({ userId, roomKeys });
      if (fake.failing) throw new Error("fake close refused");
    },
  };
  return fake;
}
