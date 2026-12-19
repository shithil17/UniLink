import { z } from "zod";
import { CHAT_FILES_PER_MESSAGE, planChatUpload } from "../../shared/chatFiles";
import { RESOURCE_FILE_ACCEPT } from "../../shared/resourceFiles";
import {
  chatAttachment,
  chatUploadIntent,
  type ChatAttachment,
  type ChatUploadInit,
} from "../../shared/schemas/chat";
import { ApiError, apiPost, OfflineError, queryString } from "./api";
import { putWithProgress } from "./resources";

/*
 * The browser's side of files in a course room: what the picker offers, the early refusals, the two
 * upload calls, where an attachment loads from, and the local copies of photos the person just sent.
 */

export { CHAT_FILES_PER_MESSAGE };

/**
 * The picker takes the allowed types plus any image: a phone's camera roll may hold HEIC, which the
 * browser may or may not decode. One that it cannot read is refused with a toast, never uploaded as is.
 */
export const CHAT_ATTACH_ACCEPT = `${RESOURCE_FILE_ACCEPT},image/*`;

const IMAGE_NAME = /\.(png|jpe?g|webp|heic|heif|avif|gif|bmp)$/i;

/** A picked file that goes through the photo encoder (by its type, or by its name when the browser gave none). */
export const isPickedImage = (file: Pick<File, "name" | "type">) =>
  file.type.startsWith("image/") || IMAGE_NAME.test(file.name);

/**
 * Why a picked file can't be sent, from the shared rules, or null. Photos are checked after they are
 * encoded (their size is the WebP's), so an image passes here.
 */
export function pickRefusal(file: Pick<File, "name" | "type" | "size">): string | null {
  if (file.size <= 0) return `${file.name} is empty.`;
  if (isPickedImage(file)) return null;
  const plan = planChatUpload({ kind: "file", name: file.name, size: file.size });
  if (plan.ok) return null;
  return `${file.name}: ${plan.message}`;
}

/** The set-up call for one upload in a course room. */
export function startChatUpload(code: string, init: ChatUploadInit) {
  return apiPost(`/api/chat/uploads${queryString({ course: code })}`, chatUploadIntent, init);
}

/** `PUT`s the bytes of an upload and returns the stored attachment, once the server has checked it. */
export function sendChatUpload(
  intent: z.infer<typeof chatUploadIntent>,
  body: Blob,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<ChatAttachment> {
  return putWithProgress(intent.uploadUrl, body, chatAttachment, onProgress, signal);
}

/** Where an attachment's bytes load from (checked on the server every time). */
export const chatFileUrl = (id: number) => `/api/chat/files/${id}`;

/**
 * Fetches an attachment's bytes. A refusal (expired, removed, rate limited) is an error the caller can
 * toast, instead of a saved file or a player full of JSON.
 */
export async function fetchChatFile(id: number, download = false): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`${chatFileUrl(id)}${download ? "?download=1" : ""}`);
  } catch {
    throw new OfflineError();
  }
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
  return res.blob();
}

/** Saves an attachment to the device. */
export async function downloadChatFile(file: Pick<ChatAttachment, "id" | "name">): Promise<void> {
  const href = URL.createObjectURL(await fetchChatFile(file.id, true));
  const link = document.createElement("a");
  link.href = href;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  // ceiling: the browser reads the blob after the click; this leaves it time to start the save.
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

// ---- Local copies of sent photos ----------------------------------------------------------------

// A photo has no server copy anyone may read until its message is saved, and when it is, loading it
// again would flash. So the encoded photo stays as an object URL under its attachment id: the pending
// bubble, the confirmed bubble and a message restored to the composer all show the same bytes.
const previews = new Map<number, string>();

export const rememberPreview = (id: number, url: string) => void previews.set(id, url);
export const previewOf = (id: number): string | undefined => previews.get(id);

/** Forgets one copy and frees it (the person removed that photo). */
export function dropPreview(id: number) {
  const url = previews.get(id);
  if (url) URL.revokeObjectURL(url);
  previews.delete(id);
  voices.delete(id);
}

/** Frees every copy: the room was left. */
export function releasePreviews() {
  for (const url of previews.values()) URL.revokeObjectURL(url);
  previews.clear();
  voices.clear();
}

// A voice note just sent plays from the recording on this device, never from a download, in its
// pending bubble and after it is saved. Held by attachment id, and dropped with the room.
const voices = new Map<number, Blob>();

export const rememberVoice = (id: number, blob: Blob) => void voices.set(id, blob);
export const voiceOf = (id: number): Blob | undefined => voices.get(id);

/** Where a photo shows from: the local copy while there is one, the server otherwise. */
export const photoSrc = (id: number) => previews.get(id) ?? chatFileUrl(id);

// ---- Shapes -------------------------------------------------------------------------------------

// ceiling: a lone photo's box keeps its own shape between these ratios (width over height), so a
// phone screenshot or a panorama does not take over the room. The viewer shows the whole photo.
const PHOTO_RATIO_MIN = 3 / 4;
const PHOTO_RATIO_MAX = 8 / 5;

/** The ratio a lone photo's box is drawn at. */
export const photoBoxRatio = (width: number, height: number) =>
  Math.min(PHOTO_RATIO_MAX, Math.max(PHOTO_RATIO_MIN, width / height));
