import { z } from "zod";

/** A stored photo as an API response carries it. `key` loads from `GET /api/photos/<key>`. */
export const postPhoto = z.object({
  key: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

/** The photos of a post, cover first. Empty when it has none. */
export const postPhotoList = z.array(postPhoto);

/** The error body of a refused upload: `field` names the form field, `message` is safe to toast. */
export const photoFieldError = z.object({
  error: z.enum(["invalid_photo", "invalid_request"]),
  field: z.string(),
  message: z.string(),
});

export type PostPhoto = z.infer<typeof postPhoto>;
