// Photo rules shared by the browser encoder and the Worker. The server limits in `limits.ts` reference
// these, so a number is never defined twice.

/** A post carries at most this many photos; the first is the cover. */
export const PHOTOS_MAX = 3;
/** The largest stored photo. The browser's WebP at quality 0.8 and 1600px lands well under this. */
export const PHOTO_MAX_BYTES = 512 * 1024;
/** The longest side of a stored photo, in pixels. */
export const PHOTO_MAX_SIDE_PX = 1600;
/** WebP quality the browser encodes at. */
export const PHOTO_QUALITY = 0.8;
/** The multipart field every photo is sent under: a file for a new photo, a key string for a kept one. */
export const PHOTO_FIELD = "photos";
