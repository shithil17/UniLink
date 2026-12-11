import { Hono, type Context } from "hono";
import type { z } from "zod";
import {
  chatRoomQuery,
  chatSendInput,
  type chatMuted,
  type chatRefused,
  type chatRooms,
  type chatSendResult,
} from "../../../shared/schemas/chat";
import { pageQuery } from "../../../shared/schemas/common";
import { NSU_PROGRAM_CODES } from "../../../shared/studentId";
import { getDb } from "../../db/client";
import { requireRole, requireUser } from "../../middleware/auth";
import { rateLimitedResponse } from "../../middleware/rateLimit";
import type { AppEnv, SessionUser } from "../../middleware/types";
import { validateJson, validateQuery } from "../../validate";
import { authorDeleteHandlers } from "../postKit/routes";
import { CHAT_MESSAGE, listRoom, resolveRoom, sendMessage } from "./service";

const user = (c: Context<AppEnv>): SessionUser => c.get("user") as SessionUser;

const noRoom = (c: Context) =>
  c.json({ error: "no_room", message: "Pick a program to open its chat." }, 400);

/**
 * Program chat, mounted at /api/chat. A student's room always comes from their own student ID; the
 * `program` query is honoured for mods and admins only. The logic lives in `service.ts`, so the live
 * delivery and the moderation actions can call it too.
 */
export const chatRoutes = new Hono<AppEnv>()
  .use(requireUser)

  // Every room, for the mod and admin picker.
  .get("/rooms", requireRole("mod"), (c) =>
    c.json({
      rooms: Object.entries(NSU_PROGRAM_CODES).map(([programCode, programName]) => ({
        programCode,
        programName,
      })),
    } satisfies z.infer<typeof chatRooms>),
  )

  // The latest page, newest first; older ones by cursor.
  .get("/messages", validateQuery(pageQuery.extend(chatRoomQuery.shape)), async (c) => {
    const { cursor, limit, program } = c.req.valid("query");
    const room = resolveRoom(user(c), program);
    if (room === null) return noRoom(c);
    const page = await listRoom(getDb(c.env.DB), user(c), room, { cursor, limit });
    if (!page) {
      return c.json({ error: "invalid_request", message: "That page cursor is not valid." }, 400);
    }
    return c.json(page);
  })

  .post("/messages", validateQuery(chatRoomQuery), validateJson(chatSendInput), async (c) => {
    const room = resolveRoom(user(c), c.req.valid("query").program);
    if (room === null) return noRoom(c);
    const result = await sendMessage(getDb(c.env.DB), c.env, user(c), room, c.req.valid("json"));
    switch (result.kind) {
      case "muted":
        return c.json(
          {
            error: "muted",
            message: "You're muted in chat, so you can't send messages right now.",
            until: result.until,
            reason: result.reason,
          } satisfies z.infer<typeof chatMuted>,
          403,
        );
      case "cooldown":
        c.header("Retry-After", String(Math.ceil(result.retryAfterMs / 1000)));
        return c.json(
          { error: "cooldown", message: "You can send messages again shortly. Try again later." },
          429,
        );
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
      case "pending_review":
        return c.json({ status: "pending_review" } satisfies z.infer<typeof chatSendResult>, 202);
      case "published":
        return c.json(
          { status: "published", message: result.message } satisfies z.infer<typeof chatSendResult>,
          201,
        );
    }
  })

  // The author removes their own message: the shared soft delete, with its audit row.
  .delete("/messages/:id", ...authorDeleteHandlers(CHAT_MESSAGE));
