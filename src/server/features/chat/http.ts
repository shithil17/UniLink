import type { Context } from "hono";
import type { z } from "zod";
import type { chatMuted } from "../../../shared/schemas/chat";
import { getDb } from "../../db/client";
import type { AppEnv, SessionUser } from "../../middleware/types";
import { resolveRoom, type Room } from "./service";

// Answers the chat routes and the chat file routes share, so a refusal reads the same everywhere.

export const user = (c: Context<AppEnv>): SessionUser => c.get("user") as SessionUser;

const noRoom = (c: Context) =>
  c.json({ error: "no_room", message: "Pick a program to open its chat." }, 400);

// The same body for a course room the user is not in and one that does not exist.
export const roomNotFound = (c: Context) =>
  c.json({ error: "not_found", message: "That chat room is not available." }, 404);

/** The room a request names, or the response to send instead. */
export async function roomOf(
  c: Context<AppEnv>,
  query: { program?: string; course?: string },
): Promise<Room | Response> {
  const room = await resolveRoom(getDb(c.env.DB), user(c), query);
  if (room === "no_room") return noRoom(c);
  if (room === "not_found") return roomNotFound(c);
  return room;
}

export const mutedResponse = (c: Context, m: { until: number | null; reason: string }) =>
  c.json(
    {
      error: "muted",
      message: "You're muted in chat, so you can't send messages, files or react right now.",
      until: m.until,
      reason: m.reason,
    } satisfies z.infer<typeof chatMuted>,
    403,
  );

export const cooldownResponse = (c: Context, retryAfterMs: number) => {
  c.header("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
  return c.json(
    { error: "cooldown", message: "You can send messages again shortly. Try again later." },
    429,
  );
};

/**
 * Runs best-effort work after the response when the Worker allows it (`waitUntil`), so the sender
 * never waits for it. Without an execution context (tests) it is awaited. The work must not throw.
 */
export async function afterResponse(c: Context<AppEnv>, work: Promise<unknown>): Promise<void> {
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    await work;
  }
}
