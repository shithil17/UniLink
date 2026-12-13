/**
 * FRONTEND / AI AUTO-PILOT: the header button and its sheet. Type or say a command (Bangla, English or
 * Banglish), review what the AI understood, then confirm. Driver rules auto-accept / auto-bid; passenger
 * rules create a request and pick the best bid. Every match it makes must be confirmed by both people
 * within 1 minute (lock-screen push + banner on the trip card).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api";
import { AREA_BY_ID } from "../../../../shared/rideAreas";
import { formatDhaka } from "../../../../shared/rideGeo";
import type {
  AutoPilotDraft,
  AutoPilotRole,
  AutoPilotRule,
} from "../../../../shared/schemas/autopilot";
import { autopilotApi } from "../autopilotApi";
import { useRideSession } from "../session-context";

const MAX_RECORD_MS = 20_000;

/**
 * The browser's own speech-to-text (Chrome / Edge / Android, Safari 14.5+). Free and needs no API key,
 * so voice commands work even when the server has no GEMINI_API_KEY. Not in TypeScript's DOM types yet.
 */
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function speechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Bangla first (area names, "kal shokal 8 tay" are spoken in Bangla); the parser reads both scripts. */
const SPEECH_LANG = "bn-BD";

const STRATEGY_LABEL: Record<string, string> = {
  best_value: "Best value",
  highest_fare: "Highest fare",
  lowest_fare: "Cheapest bid",
  best_rated: "Best rated driver",
};

const EXAMPLES = {
  driver: [
    "Sondha 6 tai Uttara 170+ bike auto accept",
    "Uttara sector 3, 4, 5 200 taka fixed bid",
    "Kal shokal 8 tay NSU theke Mirpur 150 er upore car",
  ],
  passenger: [
    "Kal shokal 8 tay Uttara jabo, bike, sobcheye kom fare",
    "Ekhon Gulshan jabo, bike, 150 er moddhe",
    "Porshu sondha 6 tay Mirpur, car, best rated driver",
  ],
} as const;

function timeLabel(r: {
  isNow: boolean;
  scheduledAt: number | null;
  windowStartEpoch: number | null;
  windowEndEpoch: number | null;
}): string | null {
  if (r.scheduledAt) return formatDhaka(r.scheduledAt);
  if (r.windowStartEpoch && r.windowEndEpoch) {
    const span = r.windowEndEpoch - r.windowStartEpoch;
    if (span >= 23 * 3_600_000)
      return `${formatDhaka(r.windowStartEpoch).split(",")[0]} (any time)`;
    return `${formatDhaka(r.windowStartEpoch)} – ${formatDhaka(r.windowEndEpoch).split(", ")[1]}`;
  }
  return r.isNow ? "Now" : null;
}

function fareLabel(fare: number | null, mode: string | null): string | null {
  if (fare === null) return null;
  if (mode === "fixed") return `Fixed ৳${fare}`;
  if (mode === "max") return `Max ৳${fare}`;
  return `≥ ৳${fare}`;
}

export function AutoPilotButton() {
  const { active, mode } = useRideSession();
  const queryClient = useQueryClient();
  const role: AutoPilotRole = mode === "driver" ? "driver" : "passenger";

  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<AutoPilotDraft | null>(null);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const stopTimerRef = useRef<number | null>(null);
  const discardRef = useRef(false);
  const speechRef = useRef<SpeechRecognitionLike | null>(null);

  const userId = active?.id ?? null;

  // A draft belongs to the mode it was made in: switching Passenger / Driver starts over.
  const [draftRole, setDraftRole] = useState(role);
  if (draftRole !== role) {
    setDraftRole(role);
    setDraft(null);
  }

  // Release the microphone if the screen unmounts mid-recording.
  useEffect(
    () => () => {
      discardRef.current = true;
      if (stopTimerRef.current !== null) window.clearTimeout(stopTimerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      speechRef.current?.abort();
    },
    [],
  );

  const { data: allRules = [], isLoading } = useQuery({
    queryKey: ["rides", "autopilot", userId],
    queryFn: () => autopilotApi.list(),
    enabled: userId !== null,
    refetchInterval: open ? 6000 : 20000,
  });
  const rules = allRules.filter((r) => r.role === role);
  const activeCount = rules.filter((r) => r.status === "active").length;

  const previewMutation = useMutation({
    mutationFn: (value: string) => autopilotApi.previewText(role, value),
    onSuccess: (d) => setDraft(d),
    onError: (err: unknown) => toast.error(errorMessage(err)),
  });

  const createMutation = useMutation({
    mutationFn: (d: AutoPilotDraft) => autopilotApi.create(d),
    onSuccess: (rule) => {
      setDraft(null);
      setText("");
      toast.success(
        role === "passenger"
          ? "Auto-Pilot on: ride request pathano hoyeche"
          : "Auto-Pilot rule chalu hoyeche",
      );
      if (rule.status === "triggered")
        toast.success("Ride match hoyeche! 1 minute er moddhe confirm koro.");
      // A passenger rule creates a request, so refresh every rides query, not just the rule list.
      void queryClient.invalidateQueries({ queryKey: ["rides"] });
    },
    onError: (err: unknown) => toast.error(errorMessage(err)),
  });

  const statusMutation = useMutation({
    mutationFn: (a: { id: number; status: "active" | "paused" | "cancelled" }) =>
      autopilotApi.setStatus(a.id, a.status),
    // Cancelling a passenger rule also cancels its request, so refresh every rides query.
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["rides"] }),
    onError: (err: unknown) => toast.error(errorMessage(err)),
  });

  const handlePreview = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = text.trim();
    if (!cleaned || previewMutation.isPending || transcribing) return;
    setDraft(null);
    previewMutation.mutate(cleaned);
  };

  const stopRecording = () => {
    if (stopTimerRef.current !== null) window.clearTimeout(stopTimerRef.current);
    stopTimerRef.current = null;
    if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
    // Stopping browser speech still delivers what was heard (onresult), unless the sheet is closing.
    if (speechRef.current) {
      if (discardRef.current) speechRef.current.abort();
      else speechRef.current.stop();
    }
    setRecording(false);
  };

  const close = () => {
    // Closing mid-recording throws the recording away and frees the mic.
    if (recording) {
      discardRef.current = true;
      stopRecording();
    }
    setOpen(false);
  };

  // Escape closes the sheet (it is a modal layer).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** Voice via the browser's speech-to-text: the heard text goes through the normal text preview. */
  const startBrowserSpeech = (Ctor: SpeechRecognitionCtor) => {
    const rec = new Ctor();
    rec.lang = SPEECH_LANG;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.continuous = false;
    discardRef.current = false;
    let heard = "";
    rec.onresult = (e) => {
      heard = Array.from(e.results)
        .map((r) => r[0]?.transcript ?? "")
        .join(" ")
        .trim();
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed")
        toast.error("Microphone permission dao (address bar er lock icon theke allow koro).");
      else if (e.error === "no-speech") toast.error("Kichu shona gelo na. Abar bolo.");
      else if (e.error !== "aborted") toast.error("Voice bujhte parlam na. Type kore command dao.");
    };
    rec.onend = () => {
      speechRef.current = null;
      if (stopTimerRef.current !== null) window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
      setRecording(false);
      if (discardRef.current || !heard) return;
      setText(heard); // shown in the box, so a mis-heard word can be fixed by typing
      setDraft(null);
      previewMutation.mutate(heard);
    };
    speechRef.current = rec;
    try {
      rec.start();
      setRecording(true);
      stopTimerRef.current = window.setTimeout(stopRecording, MAX_RECORD_MS);
    } catch {
      speechRef.current = null;
      toast.error("Voice shuru kora gelo na. Abar try koro.");
    }
  };

  const toggleVoice = async () => {
    if (recording) {
      stopRecording();
      return;
    }
    // 1) Browser speech-to-text when available: free, no server key needed.
    const Speech = speechRecognitionCtor();
    if (Speech) {
      startBrowserSpeech(Speech);
      return;
    }
    // 2) Otherwise record audio and let the server's AI (Gemini) transcribe it.
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast.error("Ei browser e voice record kaj kore na (HTTPS lagbe). Type kore command dao.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
          ? "audio/mp4"
          : "";
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      chunksRef.current = [];
      discardRef.current = false;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        if (discardRef.current) return;
        const finalType = recorder.mimeType || mimeType || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: finalType });
        if (blob.size < 800) {
          toast.error("Kichu shona gelo na. Mic ta kache rekhe abar bolo.");
          return;
        }
        setTranscribing(true);
        setDraft(null);
        autopilotApi
          .previewVoice(role, blob, `voice.${finalType.includes("mp4") ? "mp4" : "webm"}`)
          .then((d) => {
            setText(d.transcript); // show what was heard, so it can be corrected by typing
            setDraft(d);
          })
          .catch((err: unknown) => toast.error(errorMessage(err)))
          .finally(() => setTranscribing(false));
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      stopTimerRef.current = window.setTimeout(stopRecording, MAX_RECORD_MS);
    } catch {
      toast.error("Microphone permission dao (address bar er lock icon theke allow koro).");
    }
  };

  if (!active) return null;

  const busy = previewMutation.isPending || transcribing || createMutation.isPending;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="relative flex shrink-0 items-center gap-1.5 rounded-full bg-ride-ink px-2.5 py-1 text-[11px] font-bold text-ride-card shadow-sm transition-opacity hover:opacity-90"
      >
        <span>✨ AI Auto-Pilot</span>
        {activeCount > 0 && (
          <span
            className="flex h-2 w-2 rounded-full bg-ride-accent"
            title={`${activeCount} active`}
          />
        )}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-scrim sm:items-center sm:p-4"
          onClick={close}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={role === "driver" ? "Driver Auto-Pilot" : "Passenger Auto-Pilot"}
            className="max-h-[88dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-ride-line bg-ride-card p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-xl sm:rounded-3xl sm:pb-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-bold text-ride-ink">
                  {role === "driver" ? "✨ Driver Auto-Pilot" : "✨ Passenger Auto-Pilot"}
                </h2>
                <p className="text-[11px] text-ride-muted">
                  {role === "driver"
                    ? "Bolo kon ride chao. Best ride ta auto accept (ba fixed fare e bid) hobe, app bondho thakleo."
                    : "Kothay, kokhon jabe bolo. Driver der bid theke shobcheye bhalo ta ride er somoy auto pick hobe."}
                </p>
              </div>
              <button
                type="button"
                onClick={close}
                aria-label="Close Auto-Pilot"
                className="h-8 w-8 shrink-0 rounded-full bg-ride-bg text-xs font-bold text-ride-muted hover:text-ride-ink"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handlePreview} className="space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={`e.g. "${EXAMPLES[role][0]}"`}
                  disabled={busy || recording}
                  maxLength={500}
                  aria-label="Auto-Pilot command"
                  className="min-w-0 flex-1 rounded-xl border border-ride-line bg-ride-bg px-3 py-2 text-base text-ride-ink outline-none focus:border-ride-coral sm:text-xs"
                />
                <button
                  type="button"
                  onClick={toggleVoice}
                  disabled={busy}
                  className={`h-10 w-14 shrink-0 rounded-xl text-xs font-bold transition-all disabled:opacity-50 ${
                    recording
                      ? "animate-pulse bg-danger text-on-danger"
                      : "bg-ride-ink text-ride-card"
                  }`}
                  aria-label={recording ? "Stop recording" : "Record voice command"}
                >
                  {recording ? "⏹ Stop" : transcribing ? "…" : "🎙️"}
                </button>
              </div>

              {!draft && (
                <button
                  type="submit"
                  disabled={!text.trim() || busy || recording}
                  className="w-full rounded-xl bg-ride-coral py-2.5 text-xs font-bold text-ride-on-coral disabled:opacity-50"
                >
                  {transcribing
                    ? "Shunchi & bujhchi…"
                    : previewMutation.isPending
                      ? "AI bujhche…"
                      : "Preview rule"}
                </button>
              )}
              <p className="min-h-4 text-[11px] text-ride-muted">
                {recording ? "Bolo… (max 20 second, tarpor auto stop)" : ""}
              </p>
            </form>

            {!draft && !busy && (
              <div className="flex flex-wrap gap-1">
                {EXAMPLES[role].map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setText(ex)}
                    className="rounded-full bg-ride-chip px-2 py-1 text-left text-[10px] font-semibold text-ride-ink hover:opacity-80"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            )}

            {draft && (
              <DraftPreview
                draft={draft}
                busy={createMutation.isPending}
                onConfirm={() => createMutation.mutate(draft)}
                onEdit={() => setDraft(null)}
              />
            )}

            <div className="mt-4 space-y-2 border-t border-ride-line pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-ride-ink">Your {role} rules</span>
                <span className="text-[11px] text-ride-muted">{activeCount} active</span>
              </div>
              {isLoading ? (
                <p className="py-3 text-center text-xs text-ride-muted">Loading rules…</p>
              ) : rules.length === 0 ? (
                <p className="py-3 text-center text-xs text-ride-muted">
                  Kono rule nai. Upore bolo ba type koro.
                </p>
              ) : (
                rules.map((rule) => (
                  <RuleCard
                    key={rule.id}
                    rule={rule}
                    busy={statusMutation.isPending}
                    onStatus={(status) => statusMutation.mutate({ id: rule.id, status })}
                  />
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full bg-ride-chip px-2 py-0.5 text-[10px] font-semibold text-ride-ink">
      {children}
    </span>
  );
}

function DraftPreview({
  draft,
  busy,
  onConfirm,
  onEdit,
}: {
  draft: AutoPilotDraft;
  busy: boolean;
  onConfirm: () => void;
  onEdit: () => void;
}) {
  const when = timeLabel(draft);
  const fare = fareLabel(draft.fareBdt, draft.fareMode);
  return (
    <div className="mt-3 rounded-2xl border border-ride-coral bg-ride-bg p-3 text-xs">
      <p className="text-[11px] font-bold text-ride-muted">Ami eta bujhlam, thik ache?</p>
      <p className="mt-1 font-bold text-ride-ink">{draft.summary}</p>
      <div className="mt-2 flex flex-wrap gap-1">
        {draft.pickupAreaIds.map((id) => (
          <Chip key={`p-${id}`}>🟢 {AREA_BY_ID.get(id)?.name ?? id}</Chip>
        ))}
        {draft.destinationAreaIds.map((id) => (
          <Chip key={`d-${id}`}>📍 {AREA_BY_ID.get(id)?.name ?? id}</Chip>
        ))}
        {draft.sectors.length > 0 && <Chip>Sector {draft.sectors.join(", ")}</Chip>}
        {draft.rideType && <Chip>{draft.rideType.toUpperCase()}</Chip>}
        {fare && <Chip>{fare}</Chip>}
        {when && <Chip>🕒 {when}</Chip>}
        <Chip>
          {draft.actionMode === "auto_bid"
            ? "Auto-bid"
            : draft.role === "driver"
              ? "Auto-accept"
              : "Auto-pick"}
        </Chip>
        <Chip>{STRATEGY_LABEL[draft.strategy]}</Chip>
      </div>
      {draft.warnings.map((w) => (
        <p key={w} className="mt-2 text-[11px] font-medium text-ride-warn-ink">
          ⚠ {w}
        </p>
      ))}
      {draft.role === "passenger" && (
        <p className="mt-2 text-[11px] text-ride-muted">
          Confirm korle ekta ride request create hobe. Driver bid korle, ride er 20 minute age
          shobcheye bhalo bid ta pick hobe, tarpor phone e notification ashbe: 1 minute er moddhe
          confirm korte hobe.
        </p>
      )}
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className="flex-1 rounded-xl bg-ride-coral py-2.5 text-xs font-bold text-ride-on-coral disabled:opacity-50"
        >
          {busy ? "Chalu hocche..." : "Confirm & activate"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onEdit}
          className="rounded-xl bg-ride-card px-3 py-2 text-xs font-bold text-ride-ink hover:opacity-80"
        >
          Edit
        </button>
      </div>
    </div>
  );
}

function RuleCard({
  rule,
  busy,
  onStatus,
}: {
  rule: AutoPilotRule;
  busy: boolean;
  onStatus: (status: "active" | "paused" | "cancelled") => void;
}) {
  const when = timeLabel(rule);
  const fare = fareLabel(rule.fareBdt, rule.fareMode);
  const badgeColor =
    rule.status === "active"
      ? "bg-ride-ok-bg text-ride-ok-ink"
      : rule.status === "triggered"
        ? "bg-ride-warn-bg text-ride-warn-ink"
        : "bg-ride-line text-ride-muted";

  return (
    <div className="rounded-2xl border border-ride-line bg-ride-bg p-2.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 font-bold break-words text-ride-ink">{rule.summary}</p>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${badgeColor}`}
        >
          {rule.status}
        </span>
      </div>
      <p className="mt-0.5 truncate text-[11px] italic text-ride-muted">"{rule.transcript}"</p>

      <div className="mt-2 flex flex-wrap gap-1">
        {rule.pickupAreas.map((a) => (
          <Chip key={`p-${a}`}>🟢 {a}</Chip>
        ))}
        {rule.destinationAreas.map((a) => (
          <Chip key={`d-${a}`}>📍 {a}</Chip>
        ))}
        {rule.sectors.length > 0 && <Chip>Sector {rule.sectors.join(", ")}</Chip>}
        {fare && <Chip>{fare}</Chip>}
        {rule.role === "passenger" && rule.maxFareBdt !== null && rule.fareMode !== "max" && (
          <Chip>Cap ৳{rule.maxFareBdt}</Chip>
        )}
        {rule.rideType && <Chip>{rule.rideType.toUpperCase()}</Chip>}
        {when && <Chip>🕒 {when}</Chip>}
        <Chip>{STRATEGY_LABEL[rule.strategy]}</Chip>
      </div>

      {rule.note && <p className="mt-2 text-[11px] text-ride-muted">{rule.note}</p>}

      {(rule.status === "active" || rule.status === "paused") && (
        <div className="mt-2 flex items-center gap-2 border-t border-ride-line pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => onStatus(rule.status === "active" ? "paused" : "active")}
            className="rounded-lg bg-ride-card px-2 py-1 text-[11px] font-bold text-ride-ink hover:opacity-80"
          >
            {rule.status === "active" ? "Pause" : "Resume"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onStatus("cancelled")}
            className="rounded-lg px-2 py-1 text-[11px] font-semibold text-danger hover:opacity-80"
          >
            Cancel
          </button>
          {rule.role === "passenger" && rule.requestId !== null && (
            <span className="ml-auto text-[10px] text-ride-muted">Request #{rule.requestId}</span>
          )}
        </div>
      )}
    </div>
  );
}
