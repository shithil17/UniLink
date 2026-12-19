import { PHOTO_MAX_BYTES } from "./photos";
import {
  cleanFileName,
  extensionOf,
  matchesMagic,
  resourceFileType,
  RESOURCE_FILE_NAME_MAX_LENGTH,
} from "./resourceFiles";

/*
 * What a course room accepts as an attachment, shared by the composer (to refuse early) and the Worker
 * (which applies it again). An attachment is a `file` (the Materials types except pictures), an `image`
 * (a WebP the browser made, so location data is gone) or a `voice` note.
 */

/** Attachments in one message. */
export const CHAT_FILES_PER_MESSAGE = 5;
/** The largest file of kind `file`. Photos use the photo limit and voice notes their own. */
export const CHAT_FILE_MAX_MB = 25;
export const CHAT_FILE_MAX_BYTES = CHAT_FILE_MAX_MB * 1024 * 1024;
/** The largest voice note: about 0.5 MB for 2 minutes at 32 kbps, so this is generous. */
export const CHAT_VOICE_MAX_BYTES = 2 * 1024 * 1024;
/** A voice note is between these lengths. The length is display text; the byte cap is the real limit. */
export const CHAT_VOICE_MIN_MS = 1000;
export const CHAT_VOICE_MAX_MS = 2 * 60 * 1000;
/** How long an upload may take once set up. */
export const CHAT_UPLOAD_WINDOW_MS = 60 * 60 * 1000;

export const CHAT_FILE_KINDS = ["file", "image", "voice"] as const;
export type ChatFileKind = (typeof CHAT_FILE_KINDS)[number];

/** The recordings the server accepts, by the extension the recorder names them with. */
const VOICE_TYPES = {
  m4a: { contentType: "audio/mp4", magic: "iso_media" },
  webm: { contentType: "audio/webm", magic: "matroska" },
} as const;

/** The stored name of every voice note is this plus the extension; the client's name is never kept. */
export const VOICE_NOTE_NAME = "Voice note";

const voiceType = (name: string) => {
  const ext = extensionOf(name);
  return Object.hasOwn(VOICE_TYPES, ext) ? VOICE_TYPES[ext as keyof typeof VOICE_TYPES] : null;
};

export type ChatUploadInput = {
  kind: ChatFileKind;
  name: string;
  size: number;
  durationMs?: number | null;
};

export type ChatUploadPlan =
  | { ok: true; name: string; contentType: string; maxBytes: number }
  | { ok: false; error: "file_type" | "file_too_big" | "voice_length"; message: string };

const refuse = (error: Extract<ChatUploadPlan, { ok: false }>["error"], message: string) =>
  ({ ok: false, error, message }) as const;

/**
 * Decides whether an upload may be set up, from what the person said it is: the cleaned name, the
 * type the server will store and serve, and the size limit for its kind. No bytes are read here (see
 * `chatFileMatches`). A picture sent as a `file` is refused: only the browser's WebP re-encode strips
 * location data.
 */
export function planChatUpload(input: ChatUploadInput): ChatUploadPlan {
  if (input.kind === "voice") {
    const type = voiceType(input.name);
    if (!type) return refuse("file_type", "That recording format can't be sent.");
    if (
      input.durationMs == null ||
      input.durationMs < CHAT_VOICE_MIN_MS ||
      input.durationMs > CHAT_VOICE_MAX_MS
    ) {
      return refuse("voice_length", "A voice note is between 1 second and 2 minutes.");
    }
    if (input.size > CHAT_VOICE_MAX_BYTES) {
      return refuse("file_too_big", "That voice note is too large.");
    }
    return {
      ok: true,
      name: `${VOICE_NOTE_NAME}.${extensionOf(input.name)}`,
      contentType: type.contentType,
      maxBytes: CHAT_VOICE_MAX_BYTES,
    };
  }
  const name = cleanFileName(input.name);
  if (input.kind === "image") {
    if (input.size > PHOTO_MAX_BYTES) return refuse("file_too_big", "That photo is too large.");
    // The stored extension is always .webp, whatever the browser called it.
    const stem = extensionOf(name) ? name.slice(0, name.lastIndexOf(".")) : name;
    const room = RESOURCE_FILE_NAME_MAX_LENGTH - ".webp".length;
    return {
      ok: true,
      name: `${stem.slice(0, room) || "Photo"}.webp`,
      contentType: "image/webp",
      maxBytes: PHOTO_MAX_BYTES,
    };
  }
  const type = resourceFileType(name);
  if (!type) return refuse("file_type", "That file type can't be shared.");
  if (type.kind === "image") {
    return refuse("file_type", "Send pictures as photos, not as files.");
  }
  if (input.size > CHAT_FILE_MAX_BYTES) {
    return refuse("file_too_big", `Files can be up to ${CHAT_FILE_MAX_MB} MB.`);
  }
  return { ok: true, name, contentType: type.contentType, maxBytes: CHAT_FILE_MAX_BYTES };
}

/** Whether the first bytes of a stored `file` or `voice` upload are what its name promises. */
export function chatFileMatches(kind: "file" | "voice", name: string, head: Uint8Array): boolean {
  const type = kind === "voice" ? voiceType(name) : resourceFileType(name);
  return type !== null && matchesMagic(type, head);
}

/** What a student reads on the room list and in a quote when a message has no text. */
export function attachmentPreview(attachments: readonly { kind: ChatFileKind; name: string }[]) {
  const [first] = attachments;
  if (!first) return "";
  if (attachments.length === 1) {
    return first.kind === "image" ? "Photo" : first.kind === "voice" ? "Voice note" : first.name;
  }
  return attachments.every((a) => a.kind === "image")
    ? `${attachments.length} photos`
    : `${attachments.length} files`;
}
