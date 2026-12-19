import { zodResolver } from "@hookform/resolvers/zod";
import { useBlocker } from "@tanstack/react-router";
import {
  ArrowUpIcon,
  BellOffIcon,
  CornerUpLeftIcon,
  FileIcon,
  ImageIcon,
  MicIcon,
  PaperclipIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useCallback,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useForm, useWatch } from "react-hook-form";
import type { z } from "zod";
import { VoiceRow } from "@/components/chat/VoiceRow";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { CHAT_ATTACH_ACCEPT } from "@/lib/chatFiles";
import { newClientId } from "@/lib/chatSend";
import {
  CHAT_COUNTER_FROM,
  insertMention,
  mentionQuery,
  muteEndText,
  suggestMentions,
} from "@/lib/chatView";
import { toastFirstFieldError } from "@/lib/formErrors";
import { toast } from "@/lib/toast";
import { useChatAttachments, type AttachmentItem } from "@/lib/useChatAttachments";
import { useConfirm } from "@/lib/useConfirm";
import { useVoiceNote } from "@/lib/useVoiceNote";
import { fileSizeWords } from "../../../shared/resourceFiles";
import {
  chatSendInput,
  CHAT_MESSAGE_MAX_LENGTH,
  messagePreview,
  type ChatAttachment,
  type ChatMessage,
  type ChatMuteState,
  type ChatSendInput,
} from "../../../shared/schemas/chat";

/** What the screen can ask of the composer from outside. */
export type ComposerApi = {
  /**
   * Puts a refused message back: its uploads (as many as fit) and its text, when the field is empty.
   * A voice note goes back into review when the composer is free, and is dropped with a toast
   * otherwise. Returns whether the text (or the voice note) went back.
   */
  restore: (body: string, attachments?: ChatAttachment[]) => boolean;
  focus: () => void;
};

// ceiling: the field grows to about five lines, then scrolls inside itself.
const MAX_FIELD_PX = 136;

const finePointer = () => window.matchMedia("(pointer: fine)").matches;

/**
 * The least height of what sits inside the composer's padding: the one-line row (the 48px field, with the
 * send button's 2px margin under it: 50px) plus its count line (20px). The muted note and the form both use it, so a mute starting or ending never
 * moves the list above.
 */
const COMPOSER_BODY_MIN = "min-h-17.5";

const STATUS_LINE: Record<AttachmentItem["status"], string> = {
  queued: "Waiting",
  preparing: "Preparing photo",
  uploading: "Uploading",
  done: "Ready",
  failed: "Didn't upload",
};

/**
 * One picked file: a 32px thumbnail (the photo, or a type icon), its name, its size and state on one
 * line, Retry after a failure and Remove (Cancel while it runs). A thin bar along the row's bottom edge
 * shows progress. Every line is always there, so a state change never changes the row's 48px height.
 */
function AttachmentRow({
  item,
  onRetry,
  onRemove,
}: {
  item: AttachmentItem;
  onRetry: () => void;
  onRemove: () => void;
}) {
  const live = item.status === "preparing" || item.status === "uploading";
  const Icon = item.kind === "image" ? ImageIcon : FileIcon;
  const state =
    item.status === "uploading"
      ? `Uploading ${Math.round(item.progress * 100)}%`
      : STATUS_LINE[item.status];
  return (
    <li className="relative flex h-12 items-center gap-2.5 border-t border-line pr-1 pl-3 first:border-t-0">
      <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-control bg-surface">
        {item.previewUrl ? (
          <img src={item.previewUrl} alt="" className="size-full object-cover" />
        ) : (
          <Icon aria-hidden="true" strokeWidth={1.75} className="size-4 text-faint" />
        )}
      </span>
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-[15px] leading-[1.3] font-medium text-ink">{item.name}</span>
        <span
          aria-live="polite"
          className={`truncate text-xs leading-[1.3] tabular-nums ${item.status === "failed" ? "font-semibold text-danger" : "text-soft"}`}
        >
          {fileSizeWords(item.size)} · {state}
        </span>
      </span>
      {item.status === "failed" ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Retry ${item.name}`}
          onClick={onRetry}
        >
          <RotateCcwIcon strokeWidth={1.75} />
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`${live ? "Cancel" : "Remove"} ${item.name}`}
        onClick={onRemove}
      >
        <XIcon strokeWidth={1.75} />
      </Button>
      <span
        role="progressbar"
        aria-label={`${item.name} upload`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(item.progress * 100)}
        className={`absolute inset-x-0 bottom-0 h-0.5 bg-track ${live ? "" : "opacity-0"}`}
      >
        <span
          className="block h-full origin-left bg-brand transition-transform duration-200 motion-reduce:transition-none"
          style={{ transform: `scaleX(${item.progress})` }}
        />
      </span>
    </li>
  );
}

/**
 * The composer. It sits in the same place and at the same height whether or not you can write: muted,
 * the field is replaced by what the mute is (until when, and why) and writes itself back when it ends.
 *
 * The field grows to a few lines. Enter sends with a mouse or keyboard (Shift+Enter is a new line) and
 * is a new line on a touch keyboard; it never sends while an IME is composing (Bangla keyboards).
 * Typing `@` suggests people from the messages already loaded: arrows move, Enter or Tab picks, Esc
 * closes, and the list floats above the composer, so nothing moves. The character count shows only
 * near the limit, in a line that is always reserved.
 *
 * In a course room (`attachTo` is its code) an attach button sits left of the field. Picked files show
 * as a row above the field (an allowed insertion, like the reply bar) with progress, Retry and Remove,
 * and Send waits for them. Program rooms take text only and look as they always did.
 */
export function Composer({
  me,
  people,
  muted,
  replyTo,
  onCancelReply,
  attachTo,
  onSend,
  apiRef,
  composerRef,
}: {
  me: string | null;
  /** The loaded messages, newest last: the authors are the suggestions. */
  people: readonly Pick<ChatMessage, "username">[];
  muted: ChatMuteState | null;
  replyTo: ChatMessage | null;
  onCancelReply: () => void;
  /** The course code of a course room, which takes files; null in a program room. */
  attachTo: string | null;
  onSend: (body: string, replyToId: number | null, attachments: ChatAttachment[]) => void;
  apiRef: RefObject<ComposerApi | null>;
  composerRef: RefObject<HTMLDivElement | null>;
}) {
  const form = useForm<z.input<typeof chatSendInput>, unknown, ChatSendInput>({
    resolver: zodResolver(chatSendInput),
    defaultValues: { body: "", clientId: newClientId(), fileIds: [] },
  });
  const attach = useChatAttachments(attachTo ?? "");
  const { reset: resetAttachments, restore: restoreAttachments } = attach;
  const voice = useVoiceNote(attachTo ?? "");
  const {
    discard: discardVoice,
    restore: restoreVoice,
    isIdle: voiceIdle,
    phase: voicePhase,
  } = voice;
  const mic = useRef<HTMLButtonElement | null>(null);
  const confirm = useConfirm();
  const picker = useRef<HTMLInputElement | null>(null);
  const body = useWatch({ control: form.control, name: "body" });
  const field = useRef<HTMLTextAreaElement | null>(null);
  const attachCount = useRef(0);
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  // The `@` position whose menu was closed with Esc, so it stays closed until the mention changes.
  const [closedAt, setClosedAt] = useState<number | null>(null);

  const at = mentionQuery(body, caret);
  const suggestions = at ? suggestMentions(people, me, at.query) : [];
  const menuOpen = at !== null && suggestions.length > 0 && closedAt !== at.start;
  const activeIndex = Math.min(active, suggestions.length - 1);

  useEffect(() => {
    attachCount.current = attach.items.length;
  });

  // The field grows with its text, up to a few lines.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    const edges = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + edges, MAX_FIELD_PX)}px`;
  }, [body, muted]);

  // A mute ends what was being picked or recorded: nothing can be sent, so nothing keeps uploading
  // and the microphone is let go.
  useEffect(() => {
    if (muted) {
      resetAttachments();
      discardVoice();
    }
  }, [muted, resetAttachments, discardVoice]);

  // The focus comes back to the mic when a recording is over, however it ended.
  const lastPhase = useRef(voicePhase);
  useEffect(() => {
    const was = lastPhase.current;
    lastPhase.current = voicePhase;
    if (was !== "idle" && voicePhase === "idle") mic.current?.focus();
  }, [voicePhase]);

  // A recording (or one waiting to be sent) is not thrown away by leaving without a word: the room's
  // links, Back, another room and a closing tab all ask first. Staying keeps it; leaving discards it.
  const holding = voicePhase === "recording" || voicePhase === "review";
  const leaving = useCallback(
    ({ current, next }: { current: { pathname: string }; next: { pathname: string } }) =>
      current.pathname !== next.pathname,
    [],
  );
  const blocker = useBlocker({
    shouldBlockFn: leaving,
    enableBeforeUnload: holding,
    disabled: !holding,
    withResolver: true,
  });
  const askToLeave = confirm.ask;
  useEffect(() => {
    if (blocker.status !== "blocked") return;
    const { proceed, reset } = blocker;
    askToLeave({
      title: "Discard voice note",
      confirmLabel: "Discard and leave",
      destructive: true,
      lead:
        voicePhase === "recording"
          ? "You're still recording. If you leave this chat, the recording is thrown away."
          : "Your voice note hasn't been sent. If you leave this chat, it's thrown away.",
      facts: [],
      effects: [],
      run: async () => proceed(),
      onCancel: reset,
    });
    // Only a new block asks; the voice phase it names is the one at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker.status]);

  useEffect(() => {
    apiRef.current = {
      restore: (text, files = []) => {
        // A voice note is its own message, so it never goes back as a file beside text.
        const note = files.find((f) => f.kind === "voice");
        if (note) {
          const free =
            voiceIdle() && form.getValues("body").trim() === "" && attachCount.current === 0;
          if (free && restoreVoice(note)) return true;
          toast.error(
            free
              ? "Your voice note couldn't be put back. Record it again."
              : "Your voice note wasn't sent and was dropped, because you've started something else.",
          );
          return false;
        }
        restoreAttachments(files);
        if (form.getValues("body").trim() !== "") return false;
        form.setValue("body", text);
        field.current?.focus();
        return true;
      },
      focus: () => field.current?.focus(),
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, form, restoreAttachments, restoreVoice, voiceIdle]);

  const submit = form.handleSubmit((values) => {
    onSend(values.body, replyTo?.id ?? null, attach.ready);
    attach.release();
    form.reset({ body: "", clientId: newClientId(), fileIds: [] });
    setCaret(0);
    onCancelReply();
    form.setFocus("body");
  }, toastFirstFieldError);

  // Why Send is not ready, in the words a person needs; null when it is.
  const blocked = attach.busy
    ? "Sending waits for the uploads."
    : attach.failed
      ? "Retry or remove the file that didn't upload."
      : null;

  /** Send, from the button or Enter: refused out loud while files are still going up. */
  function trySend() {
    if (blocked) {
      toast(blocked);
      return;
    }
    form.setValue(
      "fileIds",
      attach.ready.map((a) => a.id),
    );
    void submit();
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (attachTo === null || event.clipboardData.files.length === 0) return;
    // Text copied with a picture (from a document) stays text.
    if (event.clipboardData.getData("text/plain") !== "") return;
    event.preventDefault();
    attach.add([...event.clipboardData.files]);
  }

  function choose(username: string) {
    if (!at) return;
    const next = insertMention(body, at, caret, username);
    form.setValue("body", next.text, { shouldDirty: true });
    setCaret(next.caret);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (menuOpen) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((activeIndex + step + suggestions.length) % suggestions.length);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.nativeEvent.isComposing) {
        event.preventDefault();
        choose(suggestions[activeIndex]);
        return;
      }
      if (event.key === "Escape" && at) {
        event.preventDefault();
        setClosedAt(at.start);
        return;
      }
    }
    // keyCode 229 is how some browsers report a key pressed during IME composition.
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      finePointer()
    ) {
      event.preventDefault();
      if (body.trim() !== "" || attach.ready.length > 0) trySend();
    }
  }

  /** Sends the voice note in review: upload it, then post it as a message of its own (a reply, if one is open). */
  async function sendVoice() {
    const attachment = await voice.upload();
    if (!attachment) return;
    onSend("", replyTo?.id ?? null, [attachment]);
    voice.handOff();
    onCancelReply();
  }

  const { ref: registerRef, ...field_ } = form.register("body", {
    onChange: (e) => setCaret((e.target as HTMLTextAreaElement).selectionStart),
  });
  const count = body.length;
  const empty = body.trim() === "" && attach.ready.length === 0;
  // The trailing button is the mic while there is nothing to send, and Send once there is: same
  // button, same place, so nothing moves.
  const micMode =
    attachTo !== null && voice.supported && body.trim() === "" && attach.items.length === 0;
  const voiceOn = voicePhase === "recording" || voicePhase === "review";

  const replyBar = replyTo ? (
    <div className="mb-2 flex items-center gap-2 rounded-control bg-tint py-1 pr-1 pl-3">
      <CornerUpLeftIcon aria-hidden="true" className="size-4 shrink-0 text-soft" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] leading-[1.3] font-semibold text-soft">
          Replying to {replyTo.username}
        </p>
        <p className="truncate text-[13px] leading-[1.3] text-soft">
          {messagePreview(replyTo.body, replyTo.attachments)}
        </p>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Cancel reply"
        onClick={onCancelReply}
      >
        <XIcon />
      </Button>
    </div>
  ) : null;

  return (
    <div ref={composerRef} className="border-t border-line bg-surface">
      <div className="relative mx-auto w-full max-w-3xl px-4 pt-3 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        {muted ? (
          <div
            className={`flex ${COMPOSER_BODY_MIN} items-center gap-3 overflow-hidden rounded-control bg-tint px-4`}
          >
            <BellOffIcon aria-hidden="true" className="size-5 shrink-0 text-soft" />
            <div className="min-w-0">
              <p className="truncate text-[15px] leading-[1.3] font-semibold text-ink">
                You're muted in chat
              </p>
              <p className="line-clamp-2 text-[13px] leading-[1.3] text-soft">
                {`Muted ${muteEndText(muted.until)}. ${muted.reason}`}
              </p>
            </div>
          </div>
        ) : voiceOn ? (
          <div className={COMPOSER_BODY_MIN}>
            {replyBar}
            <VoiceRow voice={voice} onSend={() => void sendVoice()} />
            {/* The count line's height stays reserved, so recording moves nothing. */}
            <p aria-hidden="true" className="h-5" />
          </div>
        ) : (
          <form
            className={COMPOSER_BODY_MIN}
            onSubmit={(e) => {
              e.preventDefault();
              trySend();
            }}
            noValidate
          >
            {replyBar}
            {attachTo !== null && attach.items.length > 0 ? (
              <div className="mb-2 rounded-control bg-tint">
                <p className="px-3 pt-2 pb-1 text-[13px] leading-[1.3] text-soft">
                  Check files for your student ID before sending.
                </p>
                <ul aria-label="Files to send" className="max-h-36 overflow-y-auto">
                  {attach.items.map((item) => (
                    <AttachmentRow
                      key={item.key}
                      item={item}
                      onRetry={() => attach.retry(item.key)}
                      onRemove={() => attach.remove(item.key)}
                    />
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="flex items-end gap-2">
              {attachTo !== null ? (
                <>
                  <input
                    ref={picker}
                    type="file"
                    multiple
                    accept={CHAT_ATTACH_ACCEPT}
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden
                    data-testid="attach-input"
                    onChange={(e) => {
                      attach.add([...(e.currentTarget.files ?? [])]);
                      e.currentTarget.value = "";
                    }}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Attach files"
                    onClick={() => picker.current?.click()}
                    className="mb-0.5 shrink-0"
                  >
                    <PaperclipIcon strokeWidth={1.75} />
                  </Button>
                </>
              ) : null}
              <Textarea
                {...field_}
                ref={(el) => {
                  registerRef(el);
                  field.current = el;
                }}
                rows={1}
                aria-label="Message"
                placeholder="Write a message"
                autoComplete="off"
                // Touch keyboards insert a newline on Enter; the send button sends.
                enterKeyHint="enter"
                aria-haspopup="listbox"
                aria-controls={menuOpen ? listId : undefined}
                aria-autocomplete="list"
                aria-activedescendant={menuOpen ? `${listId}-${activeIndex}` : undefined}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                onKeyUp={(e) => setCaret(e.currentTarget.selectionStart)}
                onClick={(e) => setCaret(e.currentTarget.selectionStart)}
                className="max-h-34 min-h-12 flex-1 resize-none py-3 [field-sizing:fixed]"
              />
              <Button
                ref={mic}
                type={micMode ? "button" : "submit"}
                size="icon"
                aria-label={micMode ? "Record a voice note" : (blocked ?? "Send message")}
                disabled={micMode ? false : empty || blocked !== null}
                loading={micMode && voicePhase === "asking"}
                onClick={micMode ? voice.start : undefined}
                className="mb-0.5 shrink-0 bg-primary"
              >
                {micMode ? <MicIcon strokeWidth={1.75} /> : <ArrowUpIcon />}
              </Button>
            </div>
            {/* The count's line is always there, so it appearing moves nothing. */}
            <p
              aria-live="polite"
              className={`h-5 pt-0.5 text-right text-xs leading-[1.2] tabular-nums ${count > CHAT_MESSAGE_MAX_LENGTH ? "font-semibold text-danger" : "text-faint"}`}
            >
              {count >= CHAT_COUNTER_FROM ? `${count}/${CHAT_MESSAGE_MAX_LENGTH}` : null}
            </p>
          </form>
        )}
        {/* What a screen reader hears of the recording: started, stopped, the time limit. */}
        {attachTo !== null ? (
          <p role="status" aria-live="polite" className="sr-only">
            <span key={voice.announce.n}>{voice.announce.text}</span>
          </p>
        ) : null}
        {menuOpen ? (
          <ul
            id={listId}
            role="listbox"
            aria-label="People to mention"
            className="absolute inset-x-4 bottom-full z-10 mb-1 max-h-60 overflow-y-auto rounded-panel bg-surface py-1 shadow-float"
          >
            {suggestions.map((name, i) => (
              <li
                key={name}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === activeIndex}
                // Keeps the focus (and the keyboard) in the field while picking.
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => choose(name)}
                className={`flex min-h-11 cursor-pointer items-center px-4 text-[15px] text-ink ${i === activeIndex ? "bg-brand-soft font-semibold text-brand-ink" : "hover:bg-tint"}`}
              >
                @{name}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {confirm.element}
    </div>
  );
}
