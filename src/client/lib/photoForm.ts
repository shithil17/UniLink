import { PHOTO_FIELD } from "../../shared/photos";

/** A photo in a form: one the post already has (`key`), or one just encoded (`blob`). */
export type FormPhoto = { id: string; src: string; key?: string; blob?: Blob };

/** The post fields go in this field as JSON; photos follow in order. Matches the server's `parsePhotoForm`. */
export const DATA_FIELD = "data";

/** The multipart body for a create or edit: a file for a new photo and the key string for a kept one. */
export function photoFormData(data: unknown, photos: readonly FormPhoto[]): FormData {
  const form = new FormData();
  form.set(DATA_FIELD, JSON.stringify(data));
  for (const p of photos) {
    if (p.blob) form.append(PHOTO_FIELD, new File([p.blob], "photo.webp", { type: "image/webp" }));
    else if (p.key) form.append(PHOTO_FIELD, p.key);
  }
  return form;
}

/** Where a stored photo loads from. */
export const photoUrl = (key: string) => `/api/photos/${key}`;
