import { z } from "zod";
import {
  attachmentPreview,
  CHAT_FILE_KINDS,
  CHAT_FILES_PER_MESSAGE,
  type ChatFileKind,
} from "../chatFiles";
import { voicePeaks } from "../voicePeaks";
import { id, instant } from "./common";

// Shared by the composer, the room and the server, so the numbers live here and `limits.ts`
// re-exports them with their ceiling comments.
export const CHAT_MESSAGE_MAX_LENGTH = 500;
/** A program room message lasts this long from when it was sent. Each message carries its own `expiresAt`. */
export const CHAT_MESSAGE_TTL_MS = 24 * 60 * 60 * 1000;
/** A course room message lasts this long from when it was sent. */
export const COURSE_CHAT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The largest page the list route serves; a resync asks for it when it walks back over held rows. */
export const CHAT_PAGE_MAX_SIZE = 50;
/** The most older pages one resync walks back over (see `limits.chat.resyncMaxPages`). */
export const CHAT_RESYNC_MAX_PAGES = 10;
/**
 * The mute lengths a mod can pick, in picker order: a stable key (what the request carries), the words
 * for it and its length in ms (null is indefinite). One place, so the form, the server and the audit
 * row agree.
 */
export const CHAT_MUTE_LENGTHS = {
  "1h": { label: "1 hour", ms: 60 * 60 * 1000 },
  "6h": { label: "6 hours", ms: 6 * 60 * 60 * 1000 },
  "12h": { label: "12 hours", ms: 12 * 60 * 60 * 1000 },
  "1d": { label: "1 day", ms: 24 * 60 * 60 * 1000 },
  "1w": { label: "1 week", ms: 7 * 24 * 60 * 60 * 1000 },
  indefinite: { label: "Until lifted", ms: null },
} as const;

export const CHAT_MUTE_LENGTH_KEYS = Object.keys(CHAT_MUTE_LENGTHS) as [
  keyof typeof CHAT_MUTE_LENGTHS,
  ...(keyof typeof CHAT_MUTE_LENGTHS)[],
];
export const chatMuteLength = z.enum(CHAT_MUTE_LENGTH_KEYS);
export type ChatMuteLength = z.infer<typeof chatMuteLength>;

/** The longest reply quote; a longer message is cut and ends with an ellipsis. */
export const CHAT_QUOTE_MAX_LENGTH = 100;

/**
 * The fixed reaction set, in picker order: a stable key (what is stored) and its emoji (what is
 * shown). The database stores the key, so an emoji can be swapped without a migration.
 */
export const CHAT_REACTIONS = {
  like: "👍",
  love: "❤️",
  haha: "😂",
  wow: "😮",
  sad: "😢",
  angry: "😡",
} as const;

export const CHAT_REACTION_KEYS = Object.keys(CHAT_REACTIONS) as [
  keyof typeof CHAT_REACTIONS,
  ...(keyof typeof CHAT_REACTIONS)[],
];
export const chatReactionKey = z.enum(CHAT_REACTION_KEYS);
export type ChatReactionKey = z.infer<typeof chatReactionKey>;

/** Counts per reaction key, only those with at least one. Never who reacted. */
export const chatReactionCounts = z.array(
  z.object({ reaction: chatReactionKey, count: z.number().int().positive() }),
);

/** `PUT /rooms/notifications?course=`: the desired state, so a retry or a double tap cannot flip it back. */
export const chatNotificationsInput = z.object({ on: z.boolean() });
export const chatNotificationsResult = z.object({ on: z.boolean() });

/** `PUT /messages/:id/reaction`: the reaction the person wants on the message, or null for none. The desired state, so a retry cannot flip it. */
export const chatReactInput = z.object({ reaction: chatReactionKey.nullable() });
export type ChatReactInput = z.infer<typeof chatReactInput>;

/** The message's counts after the change, and the caller's own reaction. */
export const chatReactResult = z.object({
  reactions: chatReactionCounts,
  myReaction: chatReactionKey.nullable(),
});
export type ChatReactResult = z.infer<typeof chatReactResult>;

/** An attachment as a room shows it. Never the storage key; the bytes come from `GET /api/chat/files/:id`. */
export const chatAttachment = z.object({
  id,
  kind: z.enum(CHAT_FILE_KINDS),
  name: z.string(),
  size: z.number().int().positive(),
  contentType: z.string(),
  /** A photo's pixel size, so its bubble keeps its shape while it loads. Null for other kinds. */
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  /** A voice note's length as the recorder reported it. Null for other kinds. */
  durationMs: z.number().int().positive().nullable(),
  /**
   * A voice note's waveform (see `voicePeaks`), drawn before the sound is played. Display only. Null
   * for other kinds and for notes sent without one; absent from older servers.
   */
  peaks: voicePeaks.nullable().optional(),
});
export type ChatAttachment = z.infer<typeof chatAttachment>;

/**
 * What a person sends. The body keeps its inner line breaks; only the ends are trimmed. It may be
 * empty when files are attached; a voice note is one file and no text (the server checks that).
 */
export const chatSendInput = z
  .object({
    body: z
      .string()
      .trim()
      .max(CHAT_MESSAGE_MAX_LENGTH, `Keep messages under ${CHAT_MESSAGE_MAX_LENGTH} characters.`),
    /** Made by the client, unique per author: a retry after a dropped connection cannot post twice. */
    clientId: z.uuid(),
    replyToId: id.optional(),
    /** Stored uploads of this room (course rooms only). They show in upload order. */
    fileIds: z
      .array(id)
      .max(CHAT_FILES_PER_MESSAGE, `Attach up to ${CHAT_FILES_PER_MESSAGE} files.`)
      .refine((ids) => new Set(ids).size === ids.length, "Each file can be attached once.")
      .default([]),
  })
  .refine((m) => m.body.length > 0 || m.fileIds.length > 0, {
    message: "Write a message.",
    path: ["body"],
  });
export type ChatSendInput = z.infer<typeof chatSendInput>;

/**
 * `POST /api/chat/uploads?course=`: sets up one upload. A voice note also carries its length and
 * waveform. Both are display only; the server drops them for any other kind.
 */
export const chatUploadInit = z.object({
  kind: z.enum(CHAT_FILE_KINDS),
  name: z.string().min(1).max(255),
  size: z.number().int().positive(),
  durationMs: z.number().int().positive().optional(),
  peaks: voicePeaks.optional(),
});
export type ChatUploadInit = z.infer<typeof chatUploadInit>;

/** The answer to a set-up: `PUT` the bytes to `uploadUrl` before `expiresAt`. The name is the cleaned one that will be shown. */
export const chatUploadIntent = z.object({
  id,
  kind: z.enum(CHAT_FILE_KINDS),
  name: z.string(),
  size: z.number().int().positive(),
  contentType: z.string(),
  uploadUrl: z.string(),
  expiresAt: instant,
});

/**
 * Which room a request is for. `course` names a course room of the current term (the server works out
 * the room code and checks the caller is in it). Without it the request is for a program room, and
 * `program` is read for mods and admins only: a student's program room always comes from their own ID.
 */
export const chatRoomQuery = z.object({
  program: z.string().max(8).optional(),
  course: z.string().max(16).optional(),
});

/**
 * A message as a room shows it. Never a user id, email, full name or student ID. The quote in
 * `replyTo.message` is null when the original is gone, expired, held or in another room: the client
 * reads that as "Message unavailable".
 */
export const chatMessage = z.object({
  id,
  clientId: z.uuid(),
  username: z.string(),
  body: z.string(),
  createdAt: instant,
  /** When it stops showing; the client drops it then (24 hours in a program room, 7 days in a course room). */
  expiresAt: instant,
  replyTo: z
    .object({
      id,
      message: z
        .object({ username: z.string(), body: z.string(), createdAt: instant, expiresAt: instant })
        .nullable(),
    })
    .nullable(),
  reactions: chatReactionCounts,
  myReaction: chatReactionKey.nullable(),
  /** Stored files, photos and voice notes, in upload order. Empty for a text message. */
  attachments: z.array(chatAttachment),
});
export type ChatMessage = z.infer<typeof chatMessage>;

/** A mute as its target sees it: when it ends (null = indefinite) and why. */
export const chatMuteState = z.object({ until: instant.nullable(), reason: z.string() });
export type ChatMuteState = z.infer<typeof chatMuteState>;

/** Newest first. `nextCursor` is the id of the last (oldest) item; pass it back for older messages. */
export const chatRoomKind = z.enum(["program", "course"]);

/** The room a page belongs to: `name` is the program's name, or the course code. */
export const chatRoomRef = z.object({
  kind: chatRoomKind,
  code: z.string(),
  name: z.string(),
  /**
   * Course rooms, on the first page, for a person whose routine has the course: whether they turned
   * mention and reply notifications off here. Absent for a program room, for an older page, and for a
   * mod or admin who is not in the course (they have nothing to switch).
   */
  notificationsOff: z.boolean().optional(),
});
export type ChatRoomRef = z.infer<typeof chatRoomRef>;

export const chatPage = z.object({
  room: chatRoomRef,
  muted: chatMuteState.nullable(),
  items: z.array(chatMessage),
  nextCursor: z.string().nullable(),
});

/** `GET /rooms/browse` (mods and admins): every program, and the current-term course rooms with a recent message. No member information. */
export const chatRoomsBrowse = z.object({
  programs: z.array(z.object({ programCode: z.string(), programName: z.string() })),
  courses: z.array(z.object({ code: z.string(), latestAt: instant })),
});

/** `GET /rooms`: the caller's own rooms, with the newest message of each for the list preview. */
export const chatRoomListItem = z.object({
  kind: chatRoomKind,
  code: z.string(),
  name: z.string(),
  latest: z
    .object({
      id,
      username: z.string(),
      preview: z.string(),
      createdAt: instant,
      expiresAt: instant,
    })
    .nullable(),
});
export const chatRoomList = z.object({ rooms: z.array(chatRoomListItem) });

export const chatSendResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("published"), message: chatMessage }),
  z.object({ status: z.literal("pending_review") }),
]);
export type ChatSendResult = z.infer<typeof chatSendResult>;

/** 422: the screen refused the message. The text says what to change, never what was matched. */
export const chatRefused = z.object({ error: z.literal("message_refused"), message: z.string() });

/** 410: a retry of a message that was saved, then deleted or expired. Nothing was sent again. */
export const chatGone = z.object({ error: z.literal("message_gone"), message: z.string() });

/** 403: the sender is muted. */
export const chatMuted = z.object({
  error: z.literal("muted"),
  message: z.string(),
  until: instant.nullable(),
  reason: z.string(),
});

/**
 * The short quote of a message shown under a reply: line breaks flattened, cut at
 * `CHAT_QUOTE_MAX_LENGTH` characters (whole characters, so an emoji is never split) with an ellipsis.
 */
export function cutQuote(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  // Whole code points, so an emoji is never split. (Not grapheme clusters: a rare joined emoji may be cut.)
  const chars = Array.from(flat);
  return chars.length > CHAT_QUOTE_MAX_LENGTH
    ? `${chars
        .slice(0, CHAT_QUOTE_MAX_LENGTH - 1)
        .join("")
        .trimEnd()}…`
    : flat;
}

/**
 * The one line that stands for a message in a quote, the room list and the report queue: its text
 * cut short, or "Photo", "Voice note" or the file name when it has none.
 */
export function messagePreview(
  body: string,
  attachments: readonly { kind: ChatFileKind; name: string }[],
): string {
  return cutQuote(body) || cutQuote(attachmentPreview(attachments));
}

/**
 * The WebSocket close code the server uses when it ends a user's sockets because their session or
 * rights changed (ban, logout, password or role change). The client first checks its session over
 * HTTP and only reconnects if it is still valid.
 */
export const CHAT_SOCKET_CLOSED_CODE = 4001;
/** Close code for a socket evicted because the user opened more than `socketsPerUser`. The client does not reconnect on it until the window is next shown or focused, so windows do not evict each other forever. */
export const CHAT_SOCKET_REPLACED_CODE = 4002;
/** Keepalive: the room answers `ping` with `pong` without waking from hibernation, so a client can spot a dead connection. */
export const CHAT_SOCKET_PING = "ping";
export const CHAT_SOCKET_PONG = "pong";

/**
 * What the room's socket carries, server to client only. A `message` is a message added or restored
 * (the client upserts by id); it is not viewer-specific, so `myReaction` is always null and the client
 * keeps its own. No event carries a user id.
 */
export const chatEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message"), message: chatMessage }),
  z.object({ type: z.literal("removed"), id }),
  z.object({
    type: z.literal("reactions"),
    id,
    reactions: chatReactionCounts,
  }),
]);
export type ChatEvent = z.infer<typeof chatEvent>;
