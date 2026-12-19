import { levelFromRms } from "../../shared/voicePeaks";

/** A live reading of the microphone: its level now, 0..1. */
export type Meter = {
  read: () => number;
  /** Lets go of the audio graph. Safe to call twice. */
  close: () => void;
};

type ContextClass = typeof AudioContext;

/**
 * Reads the level of a recording's stream with Web Audio, for the waveform. The analyser is never
 * connected to the speakers. One context per recording: the caller closes it on every path that lets
 * go of the microphone. Returns null when Web Audio is missing or throws, and recording goes on
 * without a meter (the bars stay flat).
 */
export function openMeter(stream: MediaStream): Meter | null {
  try {
    const scope = globalThis as unknown as {
      AudioContext?: ContextClass;
      webkitAudioContext?: ContextClass;
    };
    const Context = scope.AudioContext ?? scope.webkitAudioContext;
    if (!Context) return null;
    const context = new Context();
    let source: MediaStreamAudioSourceNode;
    let analyser: AnalyserNode;
    try {
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
    } catch {
      void Promise.resolve(context.close()).catch(() => {});
      return null;
    }
    const resume = () => {
      if (context.state === "suspended") void Promise.resolve(context.resume()).catch(() => {});
    };
    resume();
    const buffer = new Float32Array(analyser.fftSize);
    let closed = false;
    return {
      read() {
        if (closed) return 0;
        try {
          resume();
          analyser.getFloatTimeDomainData(buffer);
          let sum = 0;
          for (const v of buffer) sum += v * v;
          return levelFromRms(Math.sqrt(sum / buffer.length));
        } catch {
          return 0;
        }
      },
      close() {
        if (closed) return;
        closed = true;
        try {
          source.disconnect();
        } catch {
          // Already disconnected.
        }
        void Promise.resolve(context.close()).catch(() => {});
      },
    };
  } catch {
    return null;
  }
}
