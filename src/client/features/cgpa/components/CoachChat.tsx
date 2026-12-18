import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUpIcon, LoaderCircleIcon, MicIcon, SquareIcon } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/lib/toast";

type CoachLang = "en-US" | "bn-BD";

interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
}

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const BOX_MAX_HEIGHT = 320; // ceiling: taller than this pushes the Send button off a phone screen.
const LANGS: [CoachLang, string][] = [
  ["en-US", "English"],
  ["bn-BD", "বাংলা"],
];

const join = (...parts: string[]) => parts.join(" ").replace(/\s+/g, " ").trim();

export default function CoachChat({ term }: { term: string }) {
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState<CoachLang>("en-US");
  const [input, setInput] = useState("");
  const [listening, setListening] = useState(false);
  const [speakOn, setSpeakOn] = useState(true);
  const [messages, setMessages] = useState<Message[]>([]);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const recRef = useRef<Recognition | null>(null);

  // The box grows with the text so the whole sentence stays visible.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = "auto";
    const height = box.scrollHeight;
    box.style.height = `${Math.min(height, BOX_MAX_HEIGHT)}px`;
    box.style.overflowY = height > BOX_MAX_HEIGHT ? "auto" : "hidden";
  }, [input]);

  const stopVoice = () => {
    const rec = recRef.current;
    recRef.current = null; // cleared first, so onend does not restart it
    rec?.stop();
    setListening(false);
  };

  useEffect(
    () => () => {
      const rec = recRef.current;
      recRef.current = null;
      rec?.stop();
    },
    [],
  );

  const startVoice = (voiceLang: CoachLang, before: string) => {
    const win = window as unknown as Record<string, (new () => Recognition) | undefined>;
    const SpeechRec = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!window.isSecureContext) return toast.error("Voice needs HTTPS or localhost.");
    if (!SpeechRec) return toast.error("Voice input is not supported in this browser.");

    const rec = new SpeechRec();
    let base = before;
    let heard = "";
    rec.lang = voiceLang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      if (recRef.current !== rec) return;
      heard = join(...Array.from(e.results, (r) => r[0]?.transcript ?? ""));
      setInput(join(base, heard));
    };
    rec.onerror = (e) => {
      if (recRef.current !== rec || e.error === "no-speech") return;
      stopVoice();
      toast.error(
        e.error === "not-allowed"
          ? "Allow the microphone in browser settings."
          : "Voice input stopped. You can type instead.",
      );
    };
    // Browsers end a session after a pause. Restart until the user presses Done.
    rec.onend = () => {
      if (recRef.current !== rec) return;
      base = join(base, heard);
      heard = "";
      try {
        rec.start();
      } catch {
        stopVoice();
      }
    };

    try {
      recRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      stopVoice();
      toast.error("Could not start the microphone.");
    }
  };

  const changeLang = (next: CoachLang) => {
    setLang(next);
    if (!listening) return;
    stopVoice();
    startVoice(next, input);
  };

  const speak = (text: string) => {
    if (!speakOn || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const prefix = /[\u0980-\u09FF]/.test(text) ? "bn" : "en";
    utterance.lang = prefix === "bn" ? "bn-BD" : "en-US";
    const voice = window.speechSynthesis.getVoices().find((v) => v.lang.startsWith(prefix));
    if (voice) utterance.voice = voice;
    window.speechSynthesis.speak(utterance);
  };

  const askServer = async (
    question: string,
    before: Message[] = messages,
  ): Promise<string | null> => {
    setBusy(true);
    try {
      const res = await fetch("/api/cgpa/coach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          question,
          lang,
          term,
          history: before.slice(-6).map((m) => ({ role: m.role, text: m.text.slice(0, 600) })),
        }),
      });
      const body = (await res.json()) as { reply?: string; message?: string };
      if (res.ok && body.reply) return body.reply;
      toast.error(body.message ?? "Could not get an answer. Try again.");
    } catch {
      toast.error("Could not reach the server.");
    } finally {
      setBusy(false);
    }
    return null;
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    if (listening) stopVoice();
    const reply = await askServer(text);
    if (reply === null) return; // the question stays in the box for a retry
    const id = crypto.randomUUID();
    setMessages((prev) => [
      ...prev,
      { id: `u-${id}`, role: "user", text },
      { id: `a-${id}`, role: "assistant", text: reply },
    ]);
    setInput("");
    speak(reply);
  };

  // Editing an old question replaces it and the answer right below it.
  const saveEdit = async () => {
    const text = editing?.text.trim();
    if (!editing || !text || busy) return;
    const target = editing.id;
    const reply = await askServer(
      text,
      messages.slice(
        0,
        messages.findIndex((m) => m.id === target),
      ),
    );
    if (reply === null) return;
    setMessages((prev) =>
      prev.map((m, i) => {
        if (m.id === target) return { ...m, text };
        return prev[i - 1]?.id === target ? { ...m, text: reply } : m;
      }),
    );
    setEditing(null);
    speak(reply);
  };

  const onEnter = (e: KeyboardEvent<HTMLTextAreaElement>, action: () => void) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    action();
  };

  const chip = (on: boolean) =>
    `min-h-9 rounded-full px-3 text-[12px] font-semibold ${on ? "bg-brand text-primary-foreground" : "bg-tint text-soft"}`;
  const small = "min-h-9 rounded-control px-3 text-[12px] font-semibold";

  return (
    <section className="space-y-3 rounded-panel bg-surface p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[18px] font-semibold text-ink">CGPA &amp; Retake Chat</h2>
        <div role="group" aria-label="Voice settings" className="flex gap-1.5">
          {LANGS.map(([code, label]) => (
            <button
              key={code}
              type="button"
              aria-pressed={lang === code}
              onClick={() => changeLang(code)}
              className={chip(lang === code)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={speakOn}
            onClick={() => {
              if (speakOn) window.speechSynthesis?.cancel();
              setSpeakOn(!speakOn);
            }}
            className={chip(speakOn)}
          >
            Read aloud
          </button>
        </div>
      </div>

      {messages.length > 0 && (
        <div className="max-h-96 space-y-3 overflow-y-auto rounded-row bg-tint p-3">
          {messages.map((m) =>
            m.role === "assistant" ? (
              <p
                key={m.id}
                className="mr-6 rounded-row bg-surface p-3 text-[14px] whitespace-pre-wrap text-ink"
              >
                {m.text}
              </p>
            ) : editing?.id === m.id ? (
              <div key={m.id} className="space-y-2">
                <Textarea
                  autoFocus
                  aria-label="Edit your question"
                  value={editing.text}
                  onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                  onKeyDown={(e) => onEnter(e, () => void saveEdit())}
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditing(null)}
                    className={`${small} text-soft`}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void saveEdit()}
                    className={`${small} bg-brand text-primary-foreground`}
                  >
                    Save &amp; Ask
                  </button>
                </div>
              </div>
            ) : (
              <div key={m.id} className="ml-6 flex flex-col items-end">
                <p className="rounded-row bg-brand-soft p-3 text-[14px] whitespace-pre-wrap text-brand-ink">
                  {m.text}
                </p>
                <button
                  type="button"
                  onClick={() => setEditing({ id: m.id, text: m.text })}
                  className="min-h-8 px-2 text-[12px] font-semibold text-soft hover:text-ink"
                >
                  Edit
                </button>
              </div>
            ),
          )}
        </div>
      )}

      <div className="flex items-end gap-1.5 rounded-sheet border-[1.5px] border-input bg-surface p-1.5 pl-4 focus-within:border-brand">
        <Textarea
          ref={boxRef}
          rows={1}
          value={input}
          onChange={(e) => {
            if (listening) stopVoice(); // typing a correction ends dictation
            setInput(e.target.value);
          }}
          onKeyDown={(e) => onEnter(e, () => void send())}
          aria-label="Message to CGPA assistant"
          placeholder={listening ? "Speak to edit before Enter..." : "Type or speak..."}
          className="field-sizing-fixed min-h-10 flex-1 resize-none border-0 bg-transparent px-0 py-2 leading-6 focus-visible:border-0 focus-visible:outline-0"
        />
        <button
          type="button"
          aria-label={listening ? "Done" : "Voice"}
          onClick={() => (listening ? stopVoice() : startVoice(lang, input))}
          className={`flex size-10 shrink-0 items-center justify-center rounded-full ${listening ? "animate-pulse bg-danger text-on-danger" : "bg-brand-soft text-brand-ink"}`}
        >
          {listening ? (
            <SquareIcon className="size-4 fill-current" />
          ) : (
            <MicIcon className="size-5" />
          )}
        </button>
        <button
          type="button"
          aria-label={busy ? "Thinking" : "Send"}
          onClick={() => void send()}
          disabled={busy || !input.trim()}
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand text-primary-foreground disabled:opacity-40"
        >
          {busy ? (
            <LoaderCircleIcon className="size-5 animate-spin" />
          ) : (
            <ArrowUpIcon className="size-5" />
          )}
        </button>
      </div>
    </section>
  );
}
