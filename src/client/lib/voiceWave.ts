import { VOICE_PEAK_MAX } from "../../shared/voicePeaks";

/*
 * The bar geometry every voice waveform shares: the live one while recording, and the one in review,
 * bubbles and the mod views. Bars are thin, rounded at the ends, one width, and a silent moment is a
 * dot as wide as the bar.
 */

/** Width of one bar, and the room between two, in CSS pixels. */
export const WAVE_BAR_W = 3;
export const WAVE_GAP = 2;
/** The shortest bar, a dot. */
export const WAVE_MIN_H = 3;
/** A note with no stored waveform: an even row of small bars at this height (0..1), never a made-up shape. */
export const WAVE_PLAIN_LEVEL = 0.3;
/** Never more bars than this in one row, however wide the room. */
const WAVE_MAX_BARS = 96;

/** The height of one bar for a level in 0..1, between a dot and `maxH`. */
export const barHeight = (level: number, maxH: number) =>
  Math.round(WAVE_MIN_H + (maxH - WAVE_MIN_H) * Math.min(1, Math.max(0, level)));

/** How many bars fit a width: as many as the bar and gap allow, at least one. */
export const barsFor = (width: number) =>
  Math.min(WAVE_MAX_BARS, Math.max(1, Math.floor((width + WAVE_GAP) / (WAVE_BAR_W + WAVE_GAP))));

/**
 * The stored heights (0..31) fitted to `count` bars as levels in 0..1: the loudest of the heights a
 * bar covers when there are fewer bars than heights, interpolated when there are more. No heights
 * gives the even row.
 */
export function fitPeaks(peaks: readonly number[] | null | undefined, count: number): number[] {
  if (!peaks || peaks.length === 0) return new Array<number>(count).fill(WAVE_PLAIN_LEVEL);
  const n = peaks.length;
  return Array.from({ length: count }, (_, i) => {
    if (count >= n) {
      const at = count === 1 ? 0 : (i * (n - 1)) / (count - 1);
      const lo = Math.floor(at);
      const hi = Math.min(n - 1, lo + 1);
      return (peaks[lo]! * (1 - (at - lo)) + peaks[hi]! * (at - lo)) / VOICE_PEAK_MAX || 0;
    }
    const from = Math.floor((i * n) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * n) / count));
    let top = 0;
    for (let j = from; j < to; j += 1) top = Math.max(top, peaks[j] ?? 0);
    return top / VOICE_PEAK_MAX;
  });
}

/** Reduced motion: the waveform steps instead of gliding and sliding. */
export const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
