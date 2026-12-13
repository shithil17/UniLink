import { PHOTO_MAX_BYTES, PHOTO_MAX_SIDE_PX, PHOTO_QUALITY } from "../../shared/photos";
import { checkWebp, PHOTO_PROBLEM_TEXT } from "../../shared/webp";

/** A photo the browser could not turn into an acceptable WebP. `message` is safe to toast. */
export class PhotoEncodeError extends Error {}

export type EncodedPhoto = { blob: Blob; width: number; height: number };

/** The size that fits `width` x `height` inside `maxSide` on the longest side, never upscaling. */
export function fitWithin(width: number, height: number, maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const isWebp = (bytes: Uint8Array) =>
  checkWebp(bytes, { maxBytes: Number.MAX_SAFE_INTEGER, maxSidePx: Number.MAX_SAFE_INTEGER }).ok;

/**
 * Turns what the canvas produced into the stored photo. `canvas.toBlob(..., "image/webp")` can hand
 * back PNG (some Safari versions), so a blob that is not WebP, by its type or by the shared parser,
 * is replaced by the WASM encoder's output. The result is checked with the same rules the server
 * applies, so an upload the server would refuse never leaves the phone.
 */
export async function finalizeWebp(
  canvasBlob: Blob | null,
  size: { width: number; height: number },
  fallback: () => Promise<ArrayBuffer>,
): Promise<EncodedPhoto> {
  let bytes: Uint8Array | null = null;
  if (canvasBlob && canvasBlob.type === "image/webp") {
    const candidate = new Uint8Array(await canvasBlob.arrayBuffer());
    if (isWebp(candidate)) bytes = candidate;
  }
  bytes ??= new Uint8Array(await fallback());

  const checked = checkWebp(bytes, { maxBytes: PHOTO_MAX_BYTES, maxSidePx: PHOTO_MAX_SIDE_PX });
  if (!checked.ok) throw new PhotoEncodeError(PHOTO_PROBLEM_TEXT[checked.reason]);
  return {
    blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/webp" }),
    width: size.width,
    height: size.height,
  };
}

/**
 * Resizes a picked image so its longest side is at most the max, and encodes it as WebP at quality
 * 0.8. Drawing through a canvas drops EXIF, including GPS. The WASM encoder is imported only when the
 * browser's own WebP encoding does not work, so it stays out of the main bundle.
 */
export async function encodePhoto(file: Blob): Promise<EncodedPhoto> {
  let bitmap: ImageBitmap;
  try {
    // "from-image" applies the camera's rotation before the EXIF is dropped.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new PhotoEncodeError("That file isn't a photo we can read. Pick a different one.");
  }
  const size = fitWithin(bitmap.width, bitmap.height, PHOTO_MAX_SIDE_PX);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new PhotoEncodeError("This browser can't prepare photos.");
  ctx.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();

  const canvasBlob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", PHOTO_QUALITY),
  );
  return finalizeWebp(canvasBlob, size, async () => {
    const { encode } = await import("@jsquash/webp");
    return encode(ctx.getImageData(0, 0, size.width, size.height), {
      quality: Math.round(PHOTO_QUALITY * 100),
    });
  });
}
