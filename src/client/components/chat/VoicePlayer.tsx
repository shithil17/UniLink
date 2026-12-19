import { DownloadIcon, PauseIcon, PlayIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { focusRing } from "@/components/ui/focus";
import { errorMessage } from "@/lib/api";
import { downloadChatFile, fetchChatFile, voiceOf } from "@/lib/chatFiles";
import { toast } from "@/lib/toast";
import { clockText, spokenLength } from "@/lib/voiceFormat";
import { claimPlayback, releasePlayback } from "@/lib/voicePlayback";
import { cn } from "cn";
import type { ChatAttachment } from "../../../shared/schemas/chat";

type PlayerState = "idle" | "loading" | "playing" | "paused" | "broken";

const errorName = (err: unknown) => (err instanceof Error ? err.name : "");

/**
 * One voice note: play or pause, a progress bar you can drag (or move with the arrow keys) and the
 * length. Used in message bubbles, the recorder's review, the mod queue and the reports list.
 *
 * Its box never changes: the button, the bar and the time are the same size whether the note is
 * waiting, loading or playing. The sound loads on the first tap, as a blob, so seeking works without
 * range requests. A recording made on this device (`blob`, or one just sent) plays from memory.
 * WebM recordings carry no duration, so the stored length drives the time and the bar, never the
 * audio element's. Only one note plays at a time. After the fetch a phone may refuse `play()` (it
 * wasn't in the tap): the note then waits, loaded, for the next tap. A note that can't be decoded
 * turns the button into Download, when it has a file to download.
 */
export function VoicePlayer({
  durationMs,
  blob,
  file,
  label = "Voice note",
  className,
}: {
  /** The length as the recorder reported it. */
  durationMs: number;
  /** A recording held on this device. */
  blob?: Blob;
  /** The stored note: where it loads from, and what Download saves. */
  file?: Pick<ChatAttachment, "id" | "name">;
  label?: string;
  className?: string;
}) {
  const total = Math.max(1, durationMs);
  const [state, setState] = useState<PlayerState>("idle");
  const [pos, setPos] = useState(0);
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);
  const alive = useRef(true);
  // An unplayable source fires the element's `error` and rejects `play()`: say it once per attempt.
  const reported = useRef(false);
  const posRef = useRef(0);
  const [turn] = useState(() => ({ pause: () => audio.current?.pause() }));

  const movePos = (ms: number) => {
    posRef.current = ms;
    setPos(ms);
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      releasePlayback(turn);
      const el = audio.current;
      if (el) {
        el.pause();
        el.removeAttribute("src");
        el.load();
      }
      audio.current = null;
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = null;
    };
  }, [turn]);

  const download = () => {
    if (!file) return;
    downloadChatFile(file).catch((err: unknown) => toast.error(errorMessage(err)));
  };

  const wontPlay = () => {
    if (!alive.current || reported.current) return;
    reported.current = true;
    releasePlayback(turn);
    setState(file ? "broken" : "idle");
    toast.error(
      file
        ? "This voice note won't play on this device. You can download it instead."
        : "This recording won't play on this device.",
      file ? { action: { label: "Download", onClick: download } } : undefined,
    );
  };

  const play = (el: HTMLAudioElement) => {
    reported.current = false;
    claimPlayback(turn);
    if (Math.abs(el.currentTime * 1000 - posRef.current) > 500)
      el.currentTime = posRef.current / 1000;
    Promise.resolve(el.play()).catch((err: unknown) => {
      if (!alive.current) return;
      releasePlayback(turn);
      // Not in a tap, or another note took the turn: wait, loaded, for the next tap. No toast.
      if (errorName(err) === "NotAllowedError" || errorName(err) === "AbortError") {
        setState("paused");
      } else wontPlay();
    });
  };

  const attach = (source: Blob): HTMLAudioElement => {
    const el = new Audio();
    url.current = URL.createObjectURL(source);
    el.preload = "auto";
    el.src = url.current;
    el.addEventListener("play", () => alive.current && setState("playing"));
    el.addEventListener("pause", () => {
      if (!alive.current || el.ended) return;
      releasePlayback(turn);
      setState("paused");
    });
    el.addEventListener(
      "timeupdate",
      () => alive.current && movePos(Math.min(total, el.currentTime * 1000)),
    );
    el.addEventListener("ended", () => {
      if (!alive.current) return;
      releasePlayback(turn);
      movePos(0);
      el.currentTime = 0;
      setState("paused");
    });
    el.addEventListener("error", () => wontPlay());
    audio.current = el;
    return el;
  };

  const toggle = () => {
    if (state === "broken") {
      download();
      return;
    }
    if (state === "loading") return;
    const el = audio.current;
    if (el) {
      if (state === "playing") el.pause();
      else play(el);
      return;
    }
    // First tap. A recording on this device plays inside the tap; a stored one is fetched first.
    const local = blob ?? (file ? voiceOf(file.id) : undefined);
    if (local) {
      play(attach(local));
      return;
    }
    if (!file) return;
    setState("loading");
    fetchChatFile(file.id).then(
      (fetched) => {
        if (!alive.current || audio.current) return;
        // Fetched after the tap, so a phone may refuse this: the catch above waits for the next tap.
        play(attach(fetched));
      },
      (err: unknown) => {
        if (!alive.current) return;
        setState("idle");
        toast.error(errorMessage(err));
      },
    );
  };

  const seek = (ms: number) => {
    movePos(ms);
    if (audio.current) audio.current.currentTime = ms / 1000;
  };

  const shown = pos > 0 ? pos : total;
  const buttonLabel =
    state === "broken"
      ? `Download ${label.toLowerCase()}`
      : state === "playing"
        ? `Pause ${label.toLowerCase()}`
        : `Play ${label.toLowerCase()}`;

  return (
    <div
      role="group"
      aria-label={`${label}, ${spokenLength(total)}`}
      className={cn("flex h-11 w-full min-w-0 items-center gap-1", className)}
    >
      <Button
        type="button"
        size="icon"
        data-voice-play=""
        aria-label={buttonLabel}
        loading={state === "loading"}
        onClick={toggle}
        className="shrink-0"
      >
        {state === "broken" ? (
          <DownloadIcon aria-hidden="true" strokeWidth={1.75} />
        ) : state === "playing" ? (
          <PauseIcon aria-hidden="true" strokeWidth={1.75} className="fill-current" />
        ) : (
          <PlayIcon aria-hidden="true" strokeWidth={1.75} className="fill-current" />
        )}
      </Button>
      <div className="relative h-11 min-w-0 flex-1">
        <span
          aria-hidden="true"
          className="absolute inset-x-2 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-edge/40"
        >
          <span
            className="block h-full origin-left bg-brand transition-transform duration-200 ease-linear motion-reduce:transition-none"
            style={{ transform: `scaleX(${Math.min(1, pos / total)})` }}
          />
        </span>
        <input
          type="range"
          min={0}
          max={total}
          step={1000}
          value={Math.min(pos, total)}
          disabled={state === "broken"}
          aria-label={`${label} position`}
          aria-valuetext={`${spokenLength(pos)} of ${spokenLength(total)}`}
          onChange={(e) => seek(Number(e.currentTarget.value))}
          className={cn(
            "absolute inset-0 size-full cursor-pointer appearance-none rounded-full bg-transparent disabled:cursor-default disabled:opacity-40",
            "[&::-webkit-slider-runnable-track]:h-11 [&::-webkit-slider-runnable-track]:bg-transparent",
            "[&::-webkit-slider-thumb]:mt-[14px] [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-0 [&::-webkit-slider-thumb]:bg-brand",
            "[&::-moz-range-track]:h-11 [&::-moz-range-track]:bg-transparent",
            "[&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-brand",
            focusRing,
          )}
        />
      </div>
      <span className="w-9 shrink-0 text-right text-[13px] leading-none text-soft tabular-nums">
        {clockText(shown)}
      </span>
    </div>
  );
}
