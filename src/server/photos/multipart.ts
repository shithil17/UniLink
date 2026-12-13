import { PHOTO_FIELD } from "../../shared/photos";
import { checkWebp, PHOTO_PROBLEM_TEXT } from "../../shared/webp";
import { limits } from "../limits";
import { PHOTO_KEY_PATTERN } from "./store";

/** The form field holding the post's own fields as JSON, for the type's shared Zod schema. */
export const DATA_FIELD = "data";

/** A photo uploaded in this request, already checked. */
export type NewPhoto = { kind: "new"; bytes: Uint8Array; width: number; height: number };
/** A photo the post already has, named by its key. Only an edit may send these. */
export type KeptPhoto = { kind: "kept"; key: string };
export type PhotoEntry = NewPhoto | KeptPhoto;

export type PhotoForm = { ok: true; data: unknown; entries: PhotoEntry[] };
export type PhotoFormError = {
  ok: false;
  status: 400 | 413;
  error: "invalid_photo" | "invalid_request";
  field: string;
  message: string;
};

const bad = (
  message: string,
  error: PhotoFormError["error"] = "invalid_photo",
  field: string = PHOTO_FIELD,
  status: PhotoFormError["status"] = 400,
): PhotoFormError => ({ ok: false, status, error, field, message });

/**
 * Reads a create or edit request: the post's fields as JSON in `data`, and the photos in order under
 * `photos` (a file for a new photo, a key string for one an edit keeps). Every photo is checked with
 * the shared WebP rules here, so a bad file is a field error answered before R2, the rate limits or
 * the screening model are touched.
 */
export async function parsePhotoForm(
  request: Request,
  opts: { allowKept: boolean },
): Promise<PhotoForm | PhotoFormError> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limits.photoRequestMaxBytes) {
    return bad(
      "The photos are too large together. Remove one or pick smaller ones.",
      "invalid_photo",
      PHOTO_FIELD,
      413,
    );
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return bad("Send the post as a form.", "invalid_request", DATA_FIELD);
  }

  const raw = form.get(DATA_FIELD);
  let data: unknown;
  try {
    data = typeof raw === "string" ? JSON.parse(raw) : undefined;
  } catch {
    data = undefined;
  }
  if (data === undefined) return bad("The post fields are missing.", "invalid_request", DATA_FIELD);

  const sent = form.getAll(PHOTO_FIELD);
  if (sent.length > limits.screen.imagesMax) {
    return bad(`You can add up to ${limits.screen.imagesMax} photos.`);
  }
  const entries: PhotoEntry[] = [];
  for (const item of sent) {
    if (typeof item === "string") {
      if (!opts.allowKept || !PHOTO_KEY_PATTERN.test(item))
        return bad("A photo is missing. Reload and try again.");
      entries.push({ kind: "kept", key: item });
      continue;
    }
    // Size first, from the declared length, so an oversized file is never read into memory.
    if (item.size > limits.screen.imageMaxBytes) return bad(PHOTO_PROBLEM_TEXT.too_big);
    const bytes = new Uint8Array(await item.arrayBuffer());
    const checked = checkWebp(bytes, {
      maxBytes: limits.screen.imageMaxBytes,
      maxSidePx: limits.screen.imageMaxSidePx,
    });
    if (!checked.ok) return bad(PHOTO_PROBLEM_TEXT[checked.reason]);
    entries.push({ kind: "new", bytes, width: checked.width, height: checked.height });
  }
  return { ok: true, data, entries };
}
