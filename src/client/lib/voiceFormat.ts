import {
  CHAT_VOICE_MAX_BYTES,
  CHAT_VOICE_MAX_MS,
  CHAT_VOICE_MIN_MS,
  VOICE_NOTE_NAME,
} from "../../shared/chatFiles";

/*
 * The browser's side of a voice note that is not about React: which recording format to ask for,
 * what extension the server will know it by, the length rules and the clock text.
 */

export { CHAT_VOICE_MAX_BYTES, CHAT_VOICE_MAX_MS, CHAT_VOICE_MIN_MS };

/** About 32 kbps: two minutes is around 0.5 MB, well under the server's 2 MB cap. */
export const VOICE_BITRATE_BPS = 32_000;

/** What is announced to screen readers when this many seconds are left. */
export const VOICE_WARN_AT_MS = CHAT_VOICE_MAX_MS - 10_000;

/** How often the microphone level is sampled for the waveform: one bar per sample while recording. */
export const VOICE_LEVEL_EVERY_MS = 70;

/**
 * The formats to try, best first: `audio/mp4` (AAC) plays on the most devices, then WebM with Opus
 * (Chrome and Firefox record it, Safari plays it only from 18.4). The AAC codec string comes first
 * because some browsers support only the longer form.
 */
const VOICE_FORMATS = [
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/webm;codecs=opus",
] as const;

/** The first format this browser can record, or null when it can't record voice at all. */
export function pickVoiceFormat(): string | null {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return null;
  }
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    return null;
  }
  return VOICE_FORMATS.find((type) => MediaRecorder.isTypeSupported(type)) ?? null;
}

/** The extension the server recognises for what the recorder really produced, or null for anything else. */
export function voiceExtension(mimeType: string): "m4a" | "webm" | null {
  const base = mimeType.split(";")[0]?.trim().toLowerCase();
  if (base === "audio/mp4" || base === "audio/x-m4a") return "m4a";
  if (base === "audio/webm") return "webm";
  return null;
}

/** The name a recording is set up under (the server keeps only the extension and its own name). */
export const voiceFileName = (ext: "m4a" | "webm") => `${VOICE_NOTE_NAME}.${ext}`;

/**
 * The length to report: a stop at the limit may land a little over 2:00 on the clock, and the server
 * refuses anything over it, so the figure is clamped. Under the minimum is not clamped up: that
 * recording is thrown away.
 */
export const reportedLength = (elapsedMs: number) =>
  Math.min(CHAT_VOICE_MAX_MS, Math.round(elapsedMs));

export const tooShort = (elapsedMs: number) => elapsedMs < CHAT_VOICE_MIN_MS;

/** m:ss for a length in milliseconds, rounded down so a clock never runs ahead of the sound. */
export function clockText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** A length said in words, for a screen reader: "1 minute 5 seconds". */
export function spokenLength(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const parts = [];
  if (minutes > 0) parts.push(`${minutes} ${minutes === 1 ? "minute" : "minutes"}`);
  if (seconds > 0 || minutes === 0)
    parts.push(`${seconds} ${seconds === 1 ? "second" : "seconds"}`);
  return parts.join(" ");
}
