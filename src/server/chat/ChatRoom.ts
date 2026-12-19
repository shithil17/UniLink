import { DurableObject } from "cloudflare:workers";
import {
  CHAT_SOCKET_CLOSED_CODE,
  CHAT_SOCKET_REPLACED_CODE,
  CHAT_SOCKET_PING,
  CHAT_SOCKET_PONG,
  type ChatEvent,
} from "../../shared/schemas/chat";
import { limits } from "../limits";

/** Set by the upgrade route (never by the client) with the signed-in user's id. */
export const CHAT_USER_HEADER = "x-chat-user";

const userTag = (userId: number) => `user:${userId}`;

/**
 * One chat room (a program's, or a course's for one term): it holds the sockets and fans events out, and stores nothing (messages live
 * in D1). It uses the WebSocket Hibernation API, so an idle room is evicted from memory and costs no
 * duration while its sockets stay connected. Sockets are tagged `user:<id>` so a user's can be closed.
 * The socket is server to client only: whatever a client sends is ignored.
 */
export class ChatRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered by the runtime without waking the object, so a client can detect a dead connection for free.
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(CHAT_SOCKET_PING, CHAT_SOCKET_PONG),
    );
  }

  /** The upgrade, forwarded by the Worker after it checked the session. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    const userId = Number(request.headers.get(CHAT_USER_HEADER));
    if (!Number.isSafeInteger(userId) || userId <= 0) return new Response(null, { status: 400 });

    // Past the cap, the oldest sockets of this user are closed to make room for the new one.
    const tag = userTag(userId);
    const open = this.ctx
      .getWebSockets(tag)
      .map((ws) => ({ ws, at: (ws.deserializeAttachment() as { at: number } | null)?.at ?? 0 }))
      .sort((a, b) => a.at - b.at);
    for (const { ws } of open.slice(0, Math.max(0, open.length - limits.chat.socketsPerUser + 1))) {
      this.closeQuietly(ws, CHAT_SOCKET_REPLACED_CODE, "replaced");
    }

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [tag]);
    server.serializeAttachment({ at: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** RPC: sends the event to every socket in the room. One failing socket does not stop the rest. */
  async broadcast(event: ChatEvent): Promise<void> {
    const text = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {
        this.closeQuietly(ws);
      }
    }
  }

  /** RPC: closes every socket this user has in the room. */
  async closeUser(userId: number): Promise<void> {
    for (const ws of this.ctx.getWebSockets(userTag(userId))) this.closeQuietly(ws);
  }

  // Nothing a client sends does anything (no echo, no handler). Pings never reach here: see the auto-response.
  override webSocketMessage(): void {}

  // The compatibility date is past 2026-04-07, so the runtime already completed the close handshake.
  override webSocketClose(): void {}

  override webSocketError(ws: WebSocket): void {
    this.closeQuietly(ws);
  }

  private closeQuietly(ws: WebSocket, code = CHAT_SOCKET_CLOSED_CODE, reason = "closed") {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }
}
