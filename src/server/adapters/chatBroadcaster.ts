import type { ChatEvent } from "../../shared/schemas/chat";
import type { ChatRoom } from "../chat/ChatRoom";

/**
 * Pushes chat events to the sockets of a program's room and closes a user's sockets. Implementations
 * may throw; use `neverThrowing()` (the one place a failure is absorbed) where the caller must not
 * fail because delivery did, which is everywhere: the message or action is already saved.
 */
export interface ChatBroadcaster {
  broadcast(programCode: string, event: ChatEvent): Promise<void>;
  /** Closes this user's sockets in each of these rooms. */
  closeUser(userId: number, programCodes: readonly string[]): Promise<void>;
}

/** The real broadcaster: one Durable Object per program code. */
export function chatBroadcasterFromEnv(env: Pick<Env, "CHAT_ROOMS">): ChatBroadcaster {
  const room = (programCode: string) =>
    (env.CHAT_ROOMS as DurableObjectNamespace<ChatRoom>).getByName(programCode);
  return neverThrowing({
    async broadcast(programCode, event) {
      await room(programCode).broadcast(event);
    },
    async closeUser(userId, programCodes) {
      await Promise.all(programCodes.map((code) => room(code).closeUser(userId)));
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
    broadcast: (programCode, event) =>
      guard("broadcast", () => inner.broadcast(programCode, event)),
    closeUser: (userId, programCodes) =>
      guard("close", () => inner.closeUser(userId, programCodes)),
  };
}

/** A broadcaster for tests: records every call, and throws when `failing` is set. */
export function fakeChatBroadcaster(opts: { failing?: boolean } = {}): ChatBroadcaster & {
  failing: boolean;
  broadcasts: { programCode: string; event: ChatEvent }[];
  closed: { userId: number; programCodes: readonly string[] }[];
} {
  const fake = {
    failing: opts.failing ?? false,
    broadcasts: [] as { programCode: string; event: ChatEvent }[],
    closed: [] as { userId: number; programCodes: readonly string[] }[],
    async broadcast(programCode: string, event: ChatEvent) {
      fake.broadcasts.push({ programCode, event });
      if (fake.failing) throw new Error("fake broadcast refused");
    },
    async closeUser(userId: number, programCodes: readonly string[]) {
      fake.closed.push({ userId, programCodes });
      if (fake.failing) throw new Error("fake close refused");
    },
  };
  return fake;
}
