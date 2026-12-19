import { z } from "zod";

/*
 * The shape of a voice note, as shown before it is played. The recorder samples the microphone level
 * while recording, reduces it to a fixed row of bars and sends it as a short string with the upload,
 * so a received note draws its waveform without downloading any sound.
 *
 * Like the note's length this is display only: it is never trusted for anything, and a wrong string
 * can only draw the wrong bars. It is checked for shape (length and alphabet) so nothing else rides in
 * a field that is stored and sent to every reader.
 */

/** Bars kept per note. */
export const VOICE_PEAK_BARS = 48;
/** The alphabet: one character per bar, 32 heights from 0 (a dot) to 31 (the full height). */
export const VOICE_PEAK_ALPHABET = "0123456789abcdefghijklmnopqrstuv";
export const VOICE_PEAK_MAX = VOICE_PEAK_ALPHABET.length - 1;
/**
 * A recording whose loudest part is below this share of the full scale is not stretched to full
 * height: a silent or near-silent note stays flat instead of turning room noise into a loud-looking
 * shape. Anything louder is normalised so its peak reaches the top.
 */
const VOICE_PEAK_FLOOR = 0.2;

/** The string a note's peaks travel and are stored as: exactly `VOICE_PEAK_BARS` characters of the alphabet. */
export const voicePeaks = z
  .string()
  .length(VOICE_PEAK_BARS)
  .regex(new RegExp(`^[${VOICE_PEAK_ALPHABET}]+$`), "Not a waveform.");

/**
 * Microphone level for a time-domain RMS in 0..1: decibels on a perceptual scale, so ordinary speech
 * fills a good part of the height, room noise stays at the dots and shouting reaches the top.
 */
export function levelFromRms(rms: number): number {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db + 54) / 46));
}

/**
 * Reduces the level samples (each 0..1, in time order) to `VOICE_PEAK_BARS` heights 0..31. Each bar is
 * the loudest sample in its slice of the recording; fewer samples than bars are spread across them.
 */
export function reducePeaks(samples: readonly number[]): number[] {
  const n = samples.length;
  const raw: number[] = [];
  for (let i = 0; i < VOICE_PEAK_BARS; i += 1) {
    if (n === 0) {
      raw.push(0);
      continue;
    }
    const from = Math.floor((i * n) / VOICE_PEAK_BARS);
    const to = Math.floor(((i + 1) * n) / VOICE_PEAK_BARS);
    let top = 0;
    // An empty slice (fewer samples than bars) reads the sample the bar sits over.
    for (let j = from; j < Math.max(to, from + 1); j += 1) top = Math.max(top, samples[j] ?? 0);
    raw.push(Math.min(1, Math.max(0, top)));
  }
  const scale = 1 / Math.max(VOICE_PEAK_FLOOR, ...raw);
  return raw.map((v) => Math.round(Math.min(1, v * scale) * VOICE_PEAK_MAX));
}

/** The bar heights as the string the server stores. */
export function encodePeaks(levels: readonly number[]): string {
  let out = "";
  for (let i = 0; i < VOICE_PEAK_BARS; i += 1) {
    const level = Math.min(VOICE_PEAK_MAX, Math.max(0, Math.round(levels[i] ?? 0)));
    out += VOICE_PEAK_ALPHABET[level];
  }
  return out;
}

/** The bar heights (0..31) of a stored string, or null when there is none or it is not a waveform. */
export function decodePeaks(text: string | null | undefined): number[] | null {
  if (!text || !voicePeaks.safeParse(text).success) return null;
  return Array.from(text, (ch) => VOICE_PEAK_ALPHABET.indexOf(ch));
}
