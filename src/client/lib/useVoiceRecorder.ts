import { useCallback, useEffect, useRef, useState } from "react";
import { reducePeaks } from "../../shared/voicePeaks";
import { toast } from "./toast";
import { openMeter, type Meter } from "./voiceMeter";
import { stopAllVoice } from "./voicePlayback";
import {
  CHAT_VOICE_MAX_BYTES,
  CHAT_VOICE_MAX_MS,
  pickVoiceFormat,
  reportedLength,
  tooShort,
  VOICE_BITRATE_BPS,
  VOICE_LEVEL_EVERY_MS,
  VOICE_WARN_AT_MS,
  voiceExtension,
} from "./voiceFormat";

/** A finished recording, ready to review and send. */
export type VoiceNote = {
  blob: Blob;
  ext: "m4a" | "webm";
  /** Clamped to what the server accepts. */
  durationMs: number;
  /** The waveform: `VOICE_PEAK_BARS` heights 0..31, or null when the level could not be read. */
  peaks?: number[] | null;
};

/** What the live waveform draws from: the level samples so far (0..1, oldest first) and when the last one came. */
export type LiveLevels = { samples: number[]; at: number };

export type VoicePhase = "idle" | "asking" | "recording" | "review";

type StopReason = "stop" | "limit" | "ended" | "hidden";

/** Why recording could not start, in the words a person needs. */
export function micRefusal(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "The microphone is blocked. Allow it for UniLink in your browser or phone settings, then try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No microphone found. Plug one in, or check that this device has one.";
  }
  return "The microphone is busy or can't start. Close other apps that use it, then try again.";
}

const stopTracks = (stream: MediaStream | null) => {
  for (const track of stream?.getTracks() ?? []) track.stop();
};

/**
 * Records one voice note: tap to start, tap to stop, then review.
 *
 * The microphone is asked for only in `start`, and released the moment recording stops, on every path:
 * stop, the 2-minute limit, the track ending by itself (unplugged, a phone call), an error, leaving,
 * the app being hidden, and a permission prompt answered after the person had already gone. Hiding the
 * app stops and keeps the recording for review. `announce` is the line a screen reader hears.
 * Length comes from a monotonic clock, not from the date.
 */
export function useVoiceRecorder() {
  const [format] = useState(pickVoiceFormat);
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [note, setNote] = useState<VoiceNote | null>(null);
  // A counter rides along so the same words twice in a row are still announced.
  const [announced, setAnnounced] = useState({ text: "", n: 0 });
  const setAnnounce = useCallback(
    (text: string) => setAnnounced((a) => ({ text, n: a.n + 1 })),
    [],
  );

  const phaseRef = useRef<VoicePhase>("idle");
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const startedAt = useRef(0);
  // Each start gets a number; a prompt answered for an older one is turned away.
  const attempt = useRef(0);
  // Set once the end has been claimed (by us or by the recorder stopping itself).
  const ending = useRef<{ why: StopReason; elapsed: number } | null>(null);
  const warned = useRef(false);
  const timers = useRef<{ tick?: number; limit?: number; level?: number }>({});
  const meter = useRef<Meter | null>(null);
  // Whether this recording had a level to read, so its note gets peaks (flat ones are still real).
  const metered = useRef(false);
  const live = useRef<LiveLevels>({ samples: [], at: 0 });

  const phaseNow = () => phaseRef.current;

  const setPhaseBoth = useCallback((next: VoicePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearTimers = () => {
    window.clearInterval(timers.current.tick);
    window.clearTimeout(timers.current.limit);
    window.clearInterval(timers.current.level);
    timers.current = {};
  };

  const closeMeter = () => {
    meter.current?.close();
    meter.current = null;
  };

  /** Lets go of the microphone and the recorder, without deciding what happens to the sound. */
  const release = useCallback(() => {
    clearTimers();
    const rec = recorder.current;
    recorder.current = null;
    if (rec) {
      rec.ondataavailable = null;
      rec.onerror = null;
      rec.onstop = null;
      if (rec.state !== "inactive") {
        try {
          rec.stop();
        } catch {
          // Already stopped.
        }
      }
    }
    for (const track of stream.current?.getTracks() ?? []) track.onended = null;
    stopTracks(stream.current);
    stream.current = null;
    closeMeter();
  }, []);

  /** Throws the recording away, whatever state it is in, and frees the microphone. */
  const discard = useCallback(
    (say?: string) => {
      attempt.current += 1;
      ending.current = null;
      chunks.current = [];
      release();
      setNote(null);
      setElapsedMs(0);
      setPhaseBoth("idle");
      if (say) setAnnounce(say);
    },
    [release, setAnnounce, setPhaseBoth],
  );

  /**
   * Claims the end of the recording (once), fixes its length and lets the microphone go. The recorder's
   * own `stop` event then settles it; that is true whether we asked for the stop or the browser did.
   */
  const claimEnd = useCallback((why: StopReason) => {
    if (phaseRef.current !== "recording" || !recorder.current || ending.current) return null;
    ending.current = { why, elapsed: performance.now() - startedAt.current };
    clearTimers();
    for (const track of stream.current?.getTracks() ?? []) track.onended = null;
    stopTracks(stream.current);
    stream.current = null;
    closeMeter();
    return recorder.current;
  }, []);

  /** Moves a stopped recording to review (or drops it when too short, too big or in a format the server won't take). */
  const settle = useCallback(
    (rec: MediaRecorder) => {
      // Nobody asked: the recorder stopped by itself (its tracks ended). Settles at most once.
      if (recorder.current !== rec || phaseRef.current !== "recording") return;
      claimEnd("ended");
      const { why, elapsed } = ending.current ?? { why: "ended" as StopReason, elapsed: 0 };
      ending.current = null;
      recorder.current = null;
      rec.onstop = null;
      const parts = chunks.current;
      chunks.current = [];
      const ext = voiceExtension(rec.mimeType || format || "");
      if (tooShort(elapsed)) {
        discard();
        toast("Hold on for at least a second, then tap stop.");
        return;
      }
      if (!ext) {
        discard();
        toast.error("This browser recorded a format that can't be sent. Try another browser.");
        return;
      }
      const blob = new Blob(parts, { type: rec.mimeType || format || "" });
      if (blob.size === 0) {
        discard();
        toast.error("Nothing was recorded. Check your microphone and try again.");
        return;
      }
      if (blob.size > CHAT_VOICE_MAX_BYTES) {
        discard();
        toast.error("That recording is too big to send. Try a shorter one.");
        return;
      }
      setElapsedMs(Math.min(elapsed, CHAT_VOICE_MAX_MS));
      setNote({
        blob,
        ext,
        durationMs: reportedLength(elapsed),
        peaks: metered.current ? reducePeaks(live.current.samples) : null,
      });
      setPhaseBoth("review");
      setAnnounce(
        why === "limit"
          ? "Stopped at the 2 minute limit. Review your voice note."
          : "Recording stopped. Review your voice note.",
      );
    },
    [claimEnd, discard, format, setAnnounce, setPhaseBoth],
  );

  const finish = useCallback(
    (why: StopReason) => {
      const rec = claimEnd(why);
      if (!rec) return;
      // The sound is final once `stop` is called; its stop event settles it.
      try {
        if (rec.state !== "inactive") rec.stop();
      } catch {
        // Already stopped.
      }
    },
    [claimEnd],
  );

  const start = useCallback(async () => {
    if (!format || phaseRef.current !== "idle") return;
    stopAllVoice();
    const mine = ++attempt.current;
    setPhaseBoth("asking");
    let got: MediaStream;
    try {
      got = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (mine !== attempt.current) return;
      setPhaseBoth("idle");
      toast.error(micRefusal(err));
      return;
    }
    // Answered after the person cancelled, left, or hid the app: nothing may keep the microphone.
    if (mine !== attempt.current || phaseNow() !== "asking") {
      stopTracks(got);
      return;
    }
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(got, { mimeType: format, audioBitsPerSecond: VOICE_BITRATE_BPS });
    } catch {
      stopTracks(got);
      setPhaseBoth("idle");
      toast.error("Recording couldn't start on this device.");
      return;
    }
    stream.current = got;
    recorder.current = rec;
    chunks.current = [];
    ending.current = null;
    warned.current = false;
    meter.current = openMeter(got);
    metered.current = meter.current !== null;
    live.current = { samples: [], at: performance.now() };
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.current.push(e.data);
    };
    rec.onstop = () => settle(rec);
    rec.onerror = () => {
      if (phaseRef.current !== "recording") return;
      discard();
      toast.error("Recording stopped unexpectedly. Try again.");
    };
    for (const track of got.getAudioTracks()) track.onended = () => finish("ended");
    startedAt.current = performance.now();
    try {
      rec.start();
    } catch {
      discard();
      toast.error("Recording couldn't start on this device.");
      return;
    }
    setElapsedMs(0);
    setPhaseBoth("recording");
    setAnnounce("Recording started.");
    timers.current.tick = window.setInterval(() => {
      const elapsed = performance.now() - startedAt.current;
      setElapsedMs(Math.min(elapsed, CHAT_VOICE_MAX_MS));
      if (elapsed >= VOICE_WARN_AT_MS && !warned.current) {
        warned.current = true;
        setAnnounce("10 seconds left.");
      }
    }, 250);
    timers.current.level = window.setInterval(() => {
      const levels = live.current;
      levels.samples.push(meter.current?.read() ?? 0);
      levels.at = performance.now();
    }, VOICE_LEVEL_EVERY_MS);
    timers.current.limit = window.setTimeout(() => finish("limit"), CHAT_VOICE_MAX_MS);
  }, [discard, finish, format, settle, setAnnounce, setPhaseBoth]);

  // Hiding the app (a phone call, switching apps) stops the recording and keeps it for review. A
  // permission prompt still open is called off.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      if (phaseRef.current === "recording") finish("hidden");
      else if (phaseRef.current === "asking") {
        attempt.current += 1;
        setPhaseBoth("idle");
      }
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [finish, setPhaseBoth]);

  // Leaving the screen: the microphone is let go and a late prompt answer is turned away.
  useEffect(
    () => () => {
      attempt.current += 1;
      ending.current = null;
      release();
    },
    [release],
  );

  return {
    /** Whether this browser can record voice at all; the mic button is not shown otherwise. */
    supported: format !== null,
    phase,
    elapsedMs,
    note,
    live,
    announce: announced,
    /** Read at the moment of asking: the state a render holds can lag a tap that just ended the note. */
    isIdle: () => phaseRef.current === "idle",
    start: () => void start(),
    stop: () => finish("stop"),
    discard,
    /** Puts a recording back into review (a refused send), when idle. */
    restore: useCallback(
      (back: VoiceNote) => {
        if (phaseRef.current !== "idle") return false;
        setNote(back);
        setElapsedMs(back.durationMs);
        setPhaseBoth("review");
        return true;
      },
      [setPhaseBoth],
    ),
  };
}
