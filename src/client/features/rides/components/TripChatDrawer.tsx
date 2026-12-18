/** FRONTEND / TRIP CHAT: chat button with unread badge + bottom-sheet drawer (text, quick replies, voice notes). */
import { Loader2, MessageCircle, Mic, Pause, Play, Send, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  RIDE_MESSAGE_MAX,
  RIDE_VOICE_MAX,
  RIDE_VOICE_MAX_SEC,
  RIDE_VOICE_PREFIX,
} from "../../../../shared/schemas/rides";
import { clock } from "../format";
import { useRideActions, useTripMessages } from "../hooks";

const QUICK_REPLIES = [
  "I'm at NSU Gate 2",
  "Wearing a black helmet",
  "On my way",
  "Where are you?",
];

const WAVE_BARS = [35, 65, 90, 50, 80, 45, 95, 70, 40, 85, 60, 75, 50, 90, 55, 40];

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem < 10 ? "0" : ""}${rem}`;
}

function parseVoiceBody(body: string): { durationSec: number; src: string } | null {
  if (!body.startsWith(RIDE_VOICE_PREFIX)) return null;
  const rest = body.slice(RIDE_VOICE_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep < 1) return null;
  const durationSec = Number(rest.slice(0, sep));
  const src = rest.slice(sep + 1);
  if (!Number.isFinite(durationSec) || !src.startsWith("data:audio/")) return null;
  return { durationSec: Math.max(1, durationSec), src };
}

/** Pick an audio MIME type that plays cleanly across iOS Safari, Android Chrome, and Desktop. */
function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
  const candidates = [
    "audio/mp4;codecs=mp4a.40.2",
    "audio/mp4",
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
  ];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not encode audio"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not read audio"));
    reader.readAsDataURL(blob);
  });
}

function VoiceMessageBubble({
  src,
  durationSec,
  mine,
}: {
  src: string;
  durationSec: number;
  mine: boolean;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentSec, setCurrentSec] = useState(0);

  const progress = durationSec > 0 ? Math.min(1, currentSec / durationSec) : 0;

  async function togglePlay() {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      try {
        await el.play();
        setPlaying(true);
      } catch {
        toast.error("Could not play this voice note on your device.");
      }
    }
  }

  return (
    <div className="flex min-w-[200px] items-center gap-2.5 py-0.5">
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onTimeUpdate={(e) => setCurrentSec(e.currentTarget.currentTime)}
        onEnded={() => {
          setPlaying(false);
          setCurrentSec(0);
        }}
        onPause={() => setPlaying(false)}
      />

      <button
        type="button"
        onClick={togglePlay}
        aria-label={playing ? "Pause voice message" : "Play voice message"}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-transform active:scale-95 ${
          mine
            ? "bg-ride-on-accent/20 text-ride-on-accent hover:bg-ride-on-accent/30"
            : "bg-ride-accent text-ride-on-accent hover:bg-ride-accent-hover"
        }`}
      >
        {playing ? (
          <Pause className="h-4 w-4 fill-current" />
        ) : (
          <Play className="ml-0.5 h-4 w-4 fill-current" />
        )}
      </button>

      <div className="flex flex-1 flex-col gap-1">
        <div className="flex h-6 items-center gap-[3px]" aria-hidden>
          {WAVE_BARS.map((height, i) => {
            const filled = i / WAVE_BARS.length <= progress;
            return (
              <span
                key={i}
                style={{ height: `${height}%` }}
                className={`w-[3px] flex-1 rounded-full transition-colors ${
                  mine
                    ? filled
                      ? "bg-ride-on-accent"
                      : "bg-ride-on-accent/35"
                    : filled
                      ? "bg-ride-accent"
                      : "bg-ride-accent/25"
                }`}
              />
            );
          })}
        </div>
        <div
          className={`flex justify-between font-mono text-[10px] font-semibold ${
            mine ? "text-ride-on-accent/80" : "text-ride-accent"
          }`}
        >
          <span>
            {playing || currentSec > 0 ? formatDuration(currentSec) : formatDuration(durationSec)}
          </span>
          <span className="opacity-75">Voice</span>
        </div>
      </div>
    </div>
  );
}

export function TripChatButtonWithDrawer({
  userId,
  tripId,
  partnerName,
  canSend,
}: {
  userId: number;
  tripId: number;
  partnerName: string;
  canSend: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Fast polling only while the drawer is open on a live trip; otherwise just enough for the badge.
  const messages = useTripMessages(userId, tripId, open, canSend);
  const { sendMessage } = useRideActions(userId);
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  // Voice recording state
  const [recording, setRecording] = useState(false);
  const [encodingVoice, setEncodingVoice] = useState(false);
  const [recordSec, setRecordSec] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const discardRef = useRef<boolean>(false);
  const timerRef = useRef<number | null>(null);

  const list = messages.data ?? [];
  // Unread = the partner's messages since the drawer was last open (own messages never count).
  const partnerCount = list.filter((m) => m.senderId !== userId).length;
  const [seenCount, setSeenCount] = useState<number>(0);

  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSeenCount(partnerCount);
      endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [open, list.length, partnerCount]);

  // Always clean up microphone stream if component unmounts
  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const unreadCount = open ? 0 : Math.max(0, partnerCount - seenCount);

  function send(body: string) {
    const text = body.trim();
    if (!text || sendMessage.isPending) return;
    sendMessage.mutate({ tripId, body: text }, { onSuccess: () => setDraft("") });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    send(draft);
  }

  function cleanupRecorder() {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    recorderRef.current = null;
    setRecording(false);
    setRecordSec(0);
  }

  async function startRecording() {
    if (recording || encodingVoice || sendMessage.isPending) return;

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast.error(
        "Voice recording requires HTTPS (use the tunnel link on phone) or a modern browser.",
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = pickRecorderMimeType();
      const options: MediaRecorderOptions = { audioBitsPerSecond: 16000 };
      if (mimeType) options.mimeType = mimeType;

      const recorder = new MediaRecorder(stream, options);
      streamRef.current = stream;
      recorderRef.current = recorder;
      chunksRef.current = [];
      discardRef.current = false;
      startedAtRef.current = Date.now();

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        const shouldDiscard = discardRef.current;
        const elapsedSec = Math.min(
          RIDE_VOICE_MAX_SEC,
          Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000)),
        );
        const rawType = (recorder.mimeType || mimeType || "audio/webm").replace(/"/g, "").trim();
        const safeMime = rawType.startsWith("audio/") ? rawType : "audio/webm";
        const chunks = chunksRef.current;
        cleanupRecorder();

        if (shouldDiscard) return;
        const blob = new Blob(chunks, { type: safeMime });
        if (blob.size < 250) {
          toast.error("Voice note was too short. Try recording again.");
          return;
        }

        try {
          setEncodingVoice(true);
          const dataUrl = await blobToDataUrl(blob);
          const payload = `${RIDE_VOICE_PREFIX}${elapsedSec}:${dataUrl}`;
          if (payload.length > RIDE_VOICE_MAX) {
            toast.error("Voice note was too large. Keep it under 15 seconds.");
            return;
          }
          sendMessage.mutate({ tripId, body: payload });
        } catch {
          toast.error("Could not prepare voice note.");
        } finally {
          setEncodingVoice(false);
        }
      };

      recorder.start();
      setRecording(true);
      setRecordSec(0);

      timerRef.current = window.setInterval(() => {
        const sec = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setRecordSec(sec);
        if (sec >= RIDE_VOICE_MAX_SEC) {
          recorder.stop();
        }
      }, 250);
    } catch {
      cleanupRecorder();
      toast.error("Microphone permission denied. Allow mic access to send voice notes.");
    }
  }

  function stopAndSendRecording() {
    if (!recorderRef.current || recorderRef.current.state === "inactive") return;
    discardRef.current = false;
    recorderRef.current.stop();
  }

  function cancelRecording() {
    if (!recorderRef.current || recorderRef.current.state === "inactive") {
      cleanupRecorder();
      return;
    }
    discardRef.current = true;
    recorderRef.current.stop();
  }

  function closeDrawer() {
    if (recording) cancelRecording();
    setOpen(false);
  }

  // Escape closes the drawer (it is a modal layer).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDrawer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <>
      {/* Soft Teal Breeze Chat Action Button */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="relative flex h-10 items-center justify-center gap-1.5 rounded-xl border border-ride-accent-line bg-surface px-3.5 text-xs font-bold text-ride-accent transition-all hover:bg-ride-accent-soft-2 active:scale-95"
      >
        <MessageCircle className="h-4 w-4 text-ride-accent" />
        <span>Chat</span>
        {unreadCount > 0 && (
          <span className="ml-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-ride-accent px-1.5 text-[10px] font-extrabold text-ride-on-accent shadow-sm">
            {unreadCount}
          </span>
        )}
      </button>

      {/* Slide-Up Bottom Sheet Drawer */}
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-scrim sm:items-center sm:p-4"
          onClick={closeDrawer}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Trip chat with ${partnerName}`}
            className="flex max-h-[82dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-ride-accent-line bg-surface shadow-2xl sm:rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile Drag Handle */}
            <div className="flex justify-center pt-2.5 sm:hidden">
              <div className="h-1 w-10 rounded-full bg-line" />
            </div>

            {/* Drawer Header */}
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <div>
                <p className="text-[10px] font-bold tracking-wider text-ride-accent uppercase">
                  Trip Chat
                </p>
                <h3 className="text-sm font-bold text-ink">{partnerName}</h3>
              </div>
              <button
                type="button"
                onClick={closeDrawer}
                aria-label="Close chat"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-tint text-ink transition-colors hover:bg-ride-accent-soft"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Messages Scroll Area */}
            <div
              className="flex-1 space-y-2 overflow-y-auto bg-tint p-4"
              role="log"
              aria-live="polite"
            >
              {list.length === 0 && (
                <p className="py-10 text-center text-xs text-soft">
                  {canSend
                    ? "No messages yet. Type a message or tap the mic to send a voice note."
                    : "No messages on this trip."}
                </p>
              )}
              {list.map((m) => {
                const mine = m.senderId === userId;
                const voice = parseVoiceBody(m.body);
                return (
                  <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                    <div
                      className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-sm shadow-2xs ${
                        mine
                          ? "rounded-br-md bg-ride-accent text-ride-on-accent"
                          : "rounded-bl-md border border-ride-accent-line bg-surface text-ink"
                      }`}
                    >
                      {voice ? (
                        <VoiceMessageBubble
                          src={voice.src}
                          durationSec={voice.durationSec}
                          mine={mine}
                        />
                      ) : (
                        <p className="break-words">{m.body}</p>
                      )}
                      <p
                        className={`mt-1 text-[10px] ${mine ? "text-ride-on-accent/70" : "text-faint"}`}
                      >
                        {clock(m.createdAt)}
                      </p>
                    </div>
                  </div>
                );
              })}
              <div ref={endRef} />
            </div>

            {/* Quick Replies & Input / Voice Recorder Bar */}
            {canSend && (
              <div className="space-y-2.5 border-t border-line bg-surface p-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] sm:pb-3.5">
                {!recording && (
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {QUICK_REPLIES.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => send(q)}
                        className="shrink-0 rounded-full border border-ride-accent-line bg-ride-accent-soft/70 px-3 py-1 text-[11px] font-semibold text-ride-accent transition-all hover:bg-ride-accent-soft-2 active:scale-95"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                )}

                {recording ? (
                  <div className="flex items-center gap-2 rounded-xl border border-ride-accent-line bg-ride-accent-soft/70 px-2.5 py-1.5">
                    <button
                      type="button"
                      onClick={cancelRecording}
                      aria-label="Discard voice message"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-danger-soft text-danger transition-all hover:opacity-85 active:scale-95"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>

                    <div className="flex flex-1 items-center justify-center gap-2">
                      <span className="relative flex h-2.5 w-2.5">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-75" />
                        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-danger" />
                      </span>
                      <span className="font-mono text-xs font-bold text-ink">
                        {formatDuration(recordSec)} / {formatDuration(RIDE_VOICE_MAX_SEC)}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={stopAndSendRecording}
                      aria-label="Send voice message"
                      className="flex h-9 items-center gap-1.5 rounded-lg bg-ride-accent px-3.5 text-xs font-bold text-ride-on-accent transition-all hover:bg-ride-accent-hover active:scale-95"
                    >
                      <Send className="h-3.5 w-3.5" /> Send
                    </button>
                  </div>
                ) : (
                  <form onSubmit={submit} className="flex gap-2">
                    <input
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      maxLength={RIDE_MESSAGE_MAX}
                      placeholder="Type a message…"
                      aria-label="Message"
                      className="min-w-0 flex-1 rounded-xl border border-line bg-tint px-3.5 py-2.5 text-base text-ink focus:border-ride-accent focus:outline-none sm:text-sm"
                    />
                    {draft.trim() ? (
                      <button
                        type="submit"
                        aria-label="Send message"
                        disabled={sendMessage.isPending}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-ride-accent text-ride-on-accent transition-all hover:bg-ride-accent-hover active:scale-95 disabled:opacity-40"
                      >
                        {sendMessage.isPending ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Send className="h-4 w-4" />
                        )}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={startRecording}
                        aria-label="Record voice message"
                        title="Record voice note (max 20s)"
                        disabled={encodingVoice || sendMessage.isPending}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-ride-accent text-ride-on-accent transition-all hover:bg-ride-accent-hover active:scale-95 disabled:opacity-40"
                      >
                        {encodingVoice || sendMessage.isPending ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Mic className="h-4 w-4" />
                        )}
                      </button>
                    )}
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
