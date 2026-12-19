import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  chatReactInput,
  chatRoomQuery,
  chatSendInput,
  type chatGone,
  type chatMuted,
  type chatRefused,
  type chatReactResult,
  type chatRoomList,
  type chatRoomsBrowse,
  type chatSendResult,
} from "../../../shared/schemas/chat";
import { pageQuery } from "../../../shared/schemas/common";
import { chatBroadcasterFromEnv } from "../../adapters/chatBroadcaster";
import { CHAT_USER_HEADER } from "../../chat/ChatRoom";
import { getDb } from "../../db/client";
import { limits } from "../../limits";
import { requireRole, requireUser } from "../../middleware/auth";
import { rateLimit, rateLimitedResponse } from "../../middleware/rateLimit";
import type { AppEnv, SessionUser } from "../../middleware/types";
import { validateJson, validateQuery } from "../../validate";
import { authorDeleteHandlers } from "../postKit/routes";
import { softDeleteTargets } from "../../softDelete";
import {
  announceChatMessage,
  announceNewMessage,
  announceReactions,
  browseRooms,
  CHAT_MESSAGE,
  listOwnRooms,
  listRoom,
  reactToMessage,
  recheckSocketSession,
  resolveRoom,
  sendMessage,
  type Room,
  type ReactOutcome,
  type SendOutcome,
} from "./service";

const user = (c: Context<AppEnv>): SessionUser => c.get("user") as SessionUser;

const noRoom = (c: Context) =>
  c.json({ error: "no_room", message: "Pick a program to open its chat." }, 400);

// The same body for a course room the user is not in and one that does not exist.
const roomNotFound = (c: Context) =>
  c.json({ error: "not_found", message: "That chat room is not available." }, 404);

/** The room a request names, or the response to send instead. */
async function roomOf(
  c: Context<AppEnv>,
  query: { program?: string; course?: string },
): Promise<Room | Response> {
  const room = await resolveRoom(getDb(c.env.DB), user(c), query);
  if (room === "no_room") return noRoom(c);
  if (room === "not_found") return roomNotFound(c);
  return room;
}

const mutedResponse = (c: Context, m: Extract<SendOutcome | ReactOutcome, { kind: "muted" }>) =>
  c.json(
    {
      error: "muted",
      message: "You're muted in chat, so you can't send messages or react right now.",
      until: m.until,
      reason: m.reason,
    } satisfies z.infer<typeof chatMuted>,
    403,
  );

const cooldownResponse = (c: Context, retryAfterMs: number) => {
  c.header("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
  return c.json(
    { error: "cooldown", message: "You can send messages again shortly. Try again later." },
    429,
  );
};

/**
 * Chat, mounted at /api/chat. A student's program room always comes from their own student ID; the
 * `program` query is honoured for mods and admins only, and `course` opens a course room of the
 * current term for a student who has the course in their routine, or for a mod or admin. The logic lives in `service.ts`, so the live
 * delivery and the moderation actions can call it too.
 */
export const chatRoutes = new Hono<AppEnv>()
  /**
   * The live socket, `GET /socket?program=`. It sits before `requireUser` because the checks run in a
   * fixed order: an upgrade request (426), the Origin (403), then the session, ban and forced password
   * change, the room (a student's own program; `program` is for mods and admins only), the connect
   * rate limit, and only then the Durable Object, with the user id set here and never by the client.
   * WebSockets ignore CORS, so the Origin check is what stops another site opening a socket with a
   * signed-in visitor's cookie.
   *
   * ceiling: a socket outlives the session it was opened with (sessions last 30 days). Logout,
   * password change, ban, release key and role change close the user's sockets, and the client only
   * keeps a socket while the chat is open and visible, so an expired session ends at the next
   * reconnect. Revisit if a socket should be cut at the session's own expiry.
   */
  .get(
    "/socket",
    async (c, next) => {
      if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
        return c.json({ error: "upgrade_required", message: "Open this as a WebSocket." }, 426);
      }
      const origin = c.req.header("Origin");
      let originHost: string | null = null;
      try {
        originHost = origin ? new URL(origin).host : null;
      } catch {
        // A malformed Origin is refused below.
      }
      if (originHost === null || originHost !== new URL(c.req.url).host) {
        return c.json({ error: "forbidden", message: "That origin is not allowed." }, 403);
      }
      await next();
    },
    requireUser,
    async (c) => {
      const me = user(c);
      const parsed = chatRoomQuery.safeParse({
        program: c.req.query("program"),
        course: c.req.query("course"),
      });
      if (!parsed.success) return roomNotFound(c);
      const room = await roomOf(c, parsed.data);
      if (room instanceof Response) return room;
      const hit = await rateLimit(
        getDb(c.env.DB),
        `chat:connect:${me.id}`,
        limits.chat.connect.limit,
        limits.chat.connect.windowMs,
      );
      if (!hit.allowed) return rateLimitedResponse(c, hit);
      const headers = new Headers(c.req.raw.headers);
      headers.set(CHAT_USER_HEADER, String(me.id));
      const res = await c.env.CHAT_ROOMS.getByName(room.key).fetch(
        new Request(c.req.raw, { headers }),
      );
      // A ban or logout can land between the session check above and the accept: its close ran before
      // this socket existed. Look again now that it is open.
      if (res.status === 101) {
        await recheckSocketSession(getDb(c.env.DB), chatBroadcasterFromEnv(c.env), me, room);
      }
      return res;
    },
  )

  .use(requireUser)

  // The caller's own rooms, for the chat list.
  .get("/rooms", async (c) =>
    c.json({
      rooms: await listOwnRooms(getDb(c.env.DB), user(c)),
    } satisfies z.infer<typeof chatRoomList>),
  )

  // Every program, and the current-term course rooms with a recent message, for the mod and admin picker.
  .get("/rooms/browse", requireRole("mod"), async (c) =>
    c.json((await browseRooms(getDb(c.env.DB))) satisfies z.infer<typeof chatRoomsBrowse>),
  )

  // The latest page, newest first; older ones by cursor.
  .get("/messages", validateQuery(pageQuery.extend(chatRoomQuery.shape)), async (c) => {
    const { cursor, limit, program, course } = c.req.valid("query");
    const room = await roomOf(c, { program, course });
    if (room instanceof Response) return room;
    const page = await listRoom(getDb(c.env.DB), user(c), room, { cursor, limit });
    if (!page) {
      return c.json({ error: "invalid_request", message: "That page cursor is not valid." }, 400);
    }
    return c.json(page);
  })

  .post("/messages", validateQuery(chatRoomQuery), validateJson(chatSendInput), async (c) => {
    const room = await roomOf(c, c.req.valid("query"));
    if (room instanceof Response) return room;
    const result = await sendMessage(getDb(c.env.DB), c.env, user(c), room, c.req.valid("json"));
    switch (result.kind) {
      case "muted":
        return mutedResponse(c, result);
      case "cooldown":
        return cooldownResponse(c, result.retryAfterMs);
      case "rate_limited":
        return rateLimitedResponse(c, result.result);
      case "reply_unavailable":
        return c.json(
          {
            error: "reply_unavailable",
            message: "That message is no longer there, so it can't be replied to.",
          },
          400,
        );
      case "refused":
        return c.json(
          { error: "message_refused", message: result.message } satisfies z.infer<
            typeof chatRefused
          >,
          422,
        );
      case "gone":
        return c.json(
          {
            error: "message_gone",
            message: "That message is gone, so it was not sent again.",
          } satisfies z.infer<typeof chatGone>,
          410,
        );
      case "pending_review":
        return c.json({ status: "pending_review" } satisfies z.infer<typeof chatSendResult>, 202);
      case "published":
        // Only a new message is announced: a retry of a saved client id was announced the first time.
        if (result.created) {
          await announceNewMessage(chatBroadcasterFromEnv(c.env), room.key, result.message);
        }
        return c.json(
          { status: "published", message: result.message } satisfies z.infer<typeof chatSendResult>,
          201,
        );
    }
  })

  // The author removes their own message: the shared soft delete, with its audit row.
  .delete(
    "/messages/:id",
    ...authorDeleteHandlers(CHAT_MESSAGE, softDeleteTargets, (c, id) =>
      announceChatMessage(getDb(c.env.DB), chatBroadcasterFromEnv(c.env), id),
    ),
  )

  // One reaction per user per message, as an explicit desired state (null clears it), so a retry or a
  // double tap cannot flip it back. The client decides "same one removes, another swaps".
  .put("/messages/:id/reaction", validateJson(chatReactInput), async (c) => {
    const id = z.coerce.number().int().positive().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not_found" }, 404);
    const result = await reactToMessage(
      getDb(c.env.DB),
      user(c),
      id.data,
      c.req.valid("json").reaction,
    );
    switch (result.kind) {
      case "muted":
        return mutedResponse(c, result);
      case "cooldown":
        return cooldownResponse(c, result.retryAfterMs);
      case "rate_limited":
        return rateLimitedResponse(c, result.result);
      case "not_found":
        return c.json({ error: "not_found", message: "That message is no longer there." }, 404);
      case "done":
        // Nothing changed, nothing to tell the room. A failed broadcast never fails the request.
        if (result.changed) {
          await announceReactions(
            getDb(c.env.DB),
            chatBroadcasterFromEnv(c.env),
            result.roomKey,
            id.data,
          );
        }
        return c.json(result.result satisfies z.infer<typeof chatReactResult>);
    }
  });
