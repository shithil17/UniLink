/**
 * FRONTEND / CHAT: in-trip messaging between the matched passenger and driver.
 * Messages live in the ride_messages table; new ones arrive by polling (see hooks.ts).
 */
import { Loader2, Send } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { RIDE_MESSAGE_MAX } from "../../../../shared/schemas/rides";
import { clock } from "../format";
import { useRideActions, useTripMessages } from "../hooks";

const QUICK_REPLIES = [
  "I'm at NSU Gate 2",
  "Wearing a black helmet",
  "On my way",
  "Where are you?",
];

export function TripChat({
  userId,
  tripId,
  canSend,
}: {
  userId: number;
  tripId: number;
  canSend: boolean;
}) {
  const messages = useTripMessages(userId, tripId, true);
  const { sendMessage } = useRideActions(userId);
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const list = messages.data ?? [];

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest" });
  }, [list.length]);

  function send(body: string) {
    const text = body.trim();
    if (!text || sendMessage.isPending) return;
    sendMessage.mutate({ tripId, body: text }, { onSuccess: () => setDraft("") });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    send(draft);
  }

  return (
    <div className="space-y-2.5">
      <h4 className="text-xs font-bold tracking-wider text-ride-muted uppercase">Trip chat</h4>
      <div
        className="max-h-56 min-h-24 space-y-1.5 overflow-y-auto rounded-2xl border border-ride-line bg-ride-bg p-3"
        role="log"
        aria-live="polite"
      >
        {list.length === 0 && (
          <p className="py-4 text-center text-xs text-ride-muted">
            {canSend
              ? "No messages yet. Say hi and share where you are."
              : "No messages on this trip."}
          </p>
        )}
        {list.map((m) => {
          const mine = m.senderId === userId;
          return (
            <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[80%] rounded-2xl px-3 py-1.5 text-sm ${
                  mine
                    ? "rounded-br-md bg-ride-ink text-ride-card"
                    : "rounded-bl-md border border-ride-line bg-ride-card text-ride-ink"
                }`}
              >
                <p className="break-words">{m.body}</p>
                <p
                  className={`mt-0.5 text-[10px] ${mine ? "text-ride-card/60" : "text-ride-faint"}`}
                >
                  {clock(m.createdAt)}
                </p>
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      {canSend && (
        <>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_REPLIES.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => send(q)}
                className="rounded-full border border-ride-line bg-ride-card px-2.5 py-1 text-[11px] font-semibold text-ride-body transition-all hover:bg-ride-chip active:scale-95"
              >
                {q}
              </button>
            ))}
          </div>
          <form onSubmit={submit} className="flex gap-2">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={RIDE_MESSAGE_MAX}
              placeholder="Type a message…"
              aria-label="Message"
              className="min-w-0 flex-1 rounded-xl border border-ride-line bg-ride-bg px-3.5 py-2.5 text-sm text-ride-ink focus:border-ride-ink focus:outline-none"
            />
            <button
              type="submit"
              aria-label="Send message"
              disabled={!draft.trim() || sendMessage.isPending}
              className="flex h-11 w-11 items-center justify-center rounded-xl bg-ride-ink text-ride-card transition-all hover:bg-ride-ink-hover active:scale-95 disabled:opacity-40"
            >
              {sendMessage.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
            </button>
          </form>
        </>
      )}
    </div>
  );
}
