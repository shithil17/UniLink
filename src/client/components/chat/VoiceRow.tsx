import { ArrowUpIcon, SquareIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { VoicePlayer } from "@/components/chat/VoicePlayer";
import { LiveWaveform } from "@/components/chat/Waveform";
import { Button } from "@/components/ui/button";
import { clockText, CHAT_VOICE_MAX_MS, VOICE_WARN_AT_MS } from "@/lib/voiceFormat";
import type { useVoiceNote } from "@/lib/useVoiceNote";

type Voice = ReturnType<typeof useVoiceNote>;

/**
 * What replaces the composer's row while a voice note is being made, at the same height and with the
 * same two 44px buttons at its ends (cancel or delete where Attach is, Stop or Send where Send is).
 *
 * Recording: a dot (it pulses unless motion is reduced), the live waveform of the microphone, the
 * clock against the 2:00 limit (the limit drops out on narrow phones, and the clock turns red for the
 * last 10 seconds, in the same space), and Stop. The word "Recording" is for screen readers. Review: delete, the player, and Send, which shows progress while the upload
 * runs and turns Delete into Cancel. Focus lands on Stop, then on Play, so a keyboard or screen reader
 * follows the change. Escape while recording stops it and keeps it for review: it never throws a
 * recording away.
 */
export function VoiceRow({ voice, onSend }: { voice: Voice; onSend: () => void }) {
  const root = useRef<HTMLDivElement | null>(null);
  const { phase } = voice;

  useEffect(() => {
    const target = phase === "recording" ? "[data-voice-stop]" : "[data-voice-play]";
    root.current?.querySelector<HTMLElement>(target)?.focus();
  }, [phase]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && phase === "recording") {
      event.preventDefault();
      voice.stop();
    }
  };

  if (phase === "recording") {
    return (
      <div ref={root} onKeyDown={onKeyDown} className="flex h-12.5 items-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Cancel recording"
          onClick={() => voice.discard("Recording cancelled.")}
          className="mb-0.5 shrink-0"
        >
          <XIcon strokeWidth={1.75} />
        </Button>
        <div className="flex h-12.5 min-w-0 flex-1 items-center gap-2.5 rounded-control bg-tint px-3.5">
          <span
            aria-hidden="true"
            className="size-2.5 shrink-0 rounded-full bg-danger motion-safe:animate-pulse"
          />
          <span className="sr-only">Recording</span>
          <LiveWaveform live={voice.live} className="text-soft" />
          <span
            className={`shrink-0 text-[15px] leading-none tabular-nums ${
              voice.elapsedMs >= VOICE_WARN_AT_MS ? "font-semibold text-danger" : "text-ink"
            }`}
          >
            {clockText(voice.elapsedMs)}
            <span className="hidden text-faint min-[420px]:inline">
              {" "}
              / {clockText(CHAT_VOICE_MAX_MS)}
            </span>
          </span>
        </div>
        <Button
          type="button"
          size="icon"
          data-voice-stop=""
          aria-label="Stop recording"
          onClick={voice.stop}
          className="mb-0.5 shrink-0"
        >
          <SquareIcon aria-hidden="true" strokeWidth={1.75} className="fill-current" />
        </Button>
      </div>
    );
  }

  const note = voice.note;
  return (
    <div ref={root} className="flex h-12.5 items-end gap-2">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={voice.uploading ? "Cancel sending" : "Delete voice note"}
        onClick={() => voice.discard("Voice note deleted.")}
        className="mb-0.5 shrink-0"
      >
        <Trash2Icon strokeWidth={1.75} />
      </Button>
      <div className="relative flex h-12.5 min-w-0 flex-1 items-center overflow-hidden rounded-control bg-tint px-1">
        {note ? (
          <VoicePlayer blob={note.blob} durationMs={note.durationMs} peaks={note.peaks} />
        ) : null}
        <span
          role="progressbar"
          aria-label="Voice note upload"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(voice.progress * 100)}
          className={`absolute inset-x-0 bottom-0 h-0.5 bg-track ${voice.uploading ? "" : "opacity-0"}`}
        >
          <span
            className="block h-full origin-left bg-brand transition-transform duration-200 motion-reduce:transition-none"
            style={{ transform: `scaleX(${voice.progress})` }}
          />
        </span>
      </div>
      <Button
        type="button"
        size="icon"
        aria-label="Send voice note"
        loading={voice.uploading}
        onClick={onSend}
        className="mb-0.5 shrink-0"
      >
        <ArrowUpIcon />
      </Button>
    </div>
  );
}
