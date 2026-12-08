import type { PostPhoto } from "../../../shared/schemas/photos";

/**
 * The frame's width/height ratio is the median of the photos' ratios, kept between 4:5 and 4:3. The
 * frame fits the typical photo of the set: a phone screenshot among photos gets a square frame (it
 * shows whole, narrower), a set of screenshots gets 4:5, a set of wide photos gets 4:3, and the frame
 * never changes while the student swipes.
 */
const FRAME_MIN = 4 / 5;
const FRAME_MAX = 4 / 3;

export function frameRatio(photos: readonly PostPhoto[]): number {
  const ratios = photos.map((p) => p.width / p.height).sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  const median = ratios.length % 2 ? ratios[mid]! : (ratios[mid - 1]! + ratios[mid]!) / 2;
  return Math.min(FRAME_MAX, Math.max(FRAME_MIN, median));
}
