import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { LiveLevels } from "@/lib/useVoiceRecorder";
import { VOICE_LEVEL_EVERY_MS } from "@/lib/voiceFormat";
import {
  barHeight,
  barsFor,
  fitPeaks,
  prefersReducedMotion,
  WAVE_BAR_W,
  WAVE_GAP,
} from "@/lib/voiceWave";
import { cn } from "cn";
import type { RefObject } from "react";

/*
 * The two waveforms of a voice note, sharing one bar geometry (`voiceWave`): `LiveWaveform` while
 * recording and `Waveform` for review, bubbles and the mod views.
 */

/** The tallest bar of a played or unplayed waveform inside the player's 44px row. */
const PLAYER_MAX_H = 28;
/** The tallest bar of the live waveform, in the recording field. */
const LIVE_MAX_H = 32;
/** Bars drawn before the box is measured (and where nothing can be measured). */
const FIRST_BARS = 32;
/** The position thumb's size. */
const THUMB = 10;

export type WaveformHandle = {
  /** Moves the fill to a fraction 0..1 of the way along, without rendering. Called from a frame loop. */
  paint: (fraction: number) => void;
};

function Bars({ levels, className }: { levels: readonly number[]; className: string }) {
  return (
    <div className="flex h-full items-center justify-between">
      {levels.map((level, i) => (
        <span
          key={i}
          className={cn("shrink-0 rounded-full", className)}
          style={{ width: WAVE_BAR_W, height: barHeight(level, PLAYER_MAX_H) }}
        />
      ))}
    </div>
  );
}

/**
 * The shape of a note: one row of bars, muted, with the same row in the accent laid over it and
 * revealed by `clip-path` up to the played fraction, so the fill crosses a bar partway instead of
 * jumping from bar to bar. `peaks` are the stored heights (0..31); without them every bar is the same
 * small height. The player moves the fill through `ref.paint` from a frame loop; nothing re-renders.
 * Decorative: the player's range input carries the meaning.
 */
export function Waveform({
  peaks,
  ref,
  className,
}: {
  peaks: readonly number[] | null | undefined;
  ref?: RefObject<WaveformHandle | null>;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const width = useRef(0);
  const at = useRef(0);
  const [count, setCount] = useState(FIRST_BARS);

  const paint = useCallback((fraction: number) => {
    const p = Math.min(1, Math.max(0, fraction || 0));
    at.current = p;
    if (fill.current) fill.current.style.clipPath = `inset(0 ${(1 - p) * 100}% 0 0)`;
    if (thumb.current) thumb.current.style.transform = `translateX(${p * width.current}px)`;
  }, []);
  useImperativeHandle(ref, () => ({ paint }), [paint]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      width.current = el.clientWidth;
      if (el.clientWidth > 0) setCount(barsFor(el.clientWidth));
      paint(at.current);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [paint]);

  const levels = useMemo(() => fitPeaks(peaks, count), [peaks, count]);

  return (
    <div ref={box} aria-hidden="true" className={cn("relative h-full", className)}>
      <Bars levels={levels} className="bg-edge/70" />
      <div ref={fill} className="absolute inset-0" style={{ clipPath: "inset(0 100% 0 0)" }}>
        <Bars levels={levels} className="bg-brand" />
      </div>
      <span
        ref={thumb}
        className="absolute top-1/2 left-0 rounded-full bg-brand"
        style={{ width: THUMB, height: THUMB, marginTop: -THUMB / 2, marginLeft: -THUMB / 2 }}
      />
    </div>
  );
}

/**
 * The waveform while recording: bars from the microphone level, the newest entering at the right and
 * travelling left, silence as dots. Drawn on a canvas from a frame loop reading `live`, so the
 * composer never re-renders for it. The bar colour is the element's own text colour, read again as
 * each sample arrives so a palette change follows. With reduced motion the row steps by one bar per
 * sample instead of sliding.
 */
export function LiveWaveform({
  live,
  className,
}: {
  live: RefObject<LiveLevels>;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const pitch = WAVE_BAR_W + WAVE_GAP;
    let w = 0;
    let h = 0;
    let dpr = 1;
    let color = "";
    let seen = -1;
    let raf = 0;

    const size = () => {
      dpr = window.devicePixelRatio || 1;
      w = el.clientWidth;
      h = el.clientHeight;
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
    };
    size();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(size);
    watch?.observe(el);

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const { samples, at } = live.current;
      if (samples.length !== seen) {
        seen = samples.length;
        color = getComputedStyle(el).color;
      }
      const slide = prefersReducedMotion()
        ? 1
        : Math.min(1, Math.max(0, (now - at) / VOICE_LEVEL_EVERY_MS));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = color;
      // The newest bar's right edge starts one pitch past the edge and slides in as `slide` goes 0 to 1.
      for (let k = 0; ; k += 1) {
        const right = w + pitch * (1 - slide) - k * pitch;
        if (right < 0) break;
        const level = samples[samples.length - 1 - k] ?? 0;
        const bar = barHeight(level, Math.min(h, LIVE_MAX_H));
        ctx.beginPath();
        ctx.roundRect(right - WAVE_BAR_W, (h - bar) / 2, WAVE_BAR_W, bar, WAVE_BAR_W / 2);
        ctx.fill();
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      watch?.disconnect();
    };
  }, [live]);

  return <canvas ref={canvas} aria-hidden="true" className={cn("h-8 min-w-0 flex-1", className)} />;
}
