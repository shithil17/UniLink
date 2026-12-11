import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowUpIcon, BellOffIcon, CornerUpLeftIcon, XIcon } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useForm, useWatch } from "react-hook-form";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { newClientId } from "@/lib/chatSend";
import {
  CHAT_COUNTER_FROM,
  insertMention,
  mentionQuery,
  muteEndText,
  suggestMentions,
} from "@/lib/chatView";
import { toastFirstFieldError } from "@/lib/formErrors";
import {
  chatSendInput,
  CHAT_MESSAGE_MAX_LENGTH,
  cutQuote,
  type ChatMessage,
  type ChatMuteState,
  type ChatSendInput,
} from "../../../shared/schemas/chat";

/** What the screen can ask of the composer from outside. */
export type ComposerApi = {
  /** Puts a refused message's text back, when the field is empty. Returns whether it did. */
  restore: (body: string) => boolean;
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

/**
 * The composer. It sits in the same place and at the same height whether or not you can write: muted,
 * the field is replaced by what the mute is (until when, and why) and writes itself back when it ends.
 *
 * The field grows to a few lines. Enter sends with a mouse or keyboard (Shift+Enter is a new line) and
 * is a new line on a touch keyboard; it never sends while an IME is composing (Bangla keyboards).
 * Typing `@` suggests people from the messages already loaded: arrows move, Enter or Tab picks, Esc
 * closes, and the list floats above the composer, so nothing moves. The character count shows only
 * near the limit, in a line that is always reserved.
 */
export function Composer({
  me,
  people,
  muted,
  replyTo,
  onCancelReply,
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
  onSend: (body: string, replyToId: number | null) => void;
  apiRef: RefObject<ComposerApi | null>;
  composerRef: RefObject<HTMLDivElement | null>;
}) {
  const form = useForm<z.input<typeof chatSendInput>, unknown, ChatSendInput>({
    resolver: zodResolver(chatSendInput),
    defaultValues: { body: "", clientId: newClientId() },
  });
  const body = useWatch({ control: form.control, name: "body" });
  const field = useRef<HTMLTextAreaElement | null>(null);
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  // The `@` position whose menu was closed with Esc, so it stays closed until the mention changes.
  const [closedAt, setClosedAt] = useState<number | null>(null);

  const at = mentionQuery(body, caret);
  const suggestions = at ? suggestMentions(people, me, at.query) : [];
  const menuOpen = at !== null && suggestions.length > 0 && closedAt !== at.start;
  const activeIndex = Math.min(active, suggestions.length - 1);

  // The field grows with its text, up to a few lines.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    const edges = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + edges, MAX_FIELD_PX)}px`;
  }, [body, muted]);

  useEffect(() => {
    apiRef.current = {
      restore: (text) => {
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
  }, [apiRef, form]);

  const submit = form.handleSubmit((values) => {
    onSend(values.body, replyTo?.id ?? null);
    form.reset({ body: "", clientId: newClientId() });
    setCaret(0);
    onCancelReply();
    form.setFocus("body");
  }, toastFirstFieldError);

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
      if (body.trim() !== "") void submit();
    }
  }

  const { ref: registerRef, ...field_ } = form.register("body", {
    onChange: (e) => setCaret((e.target as HTMLTextAreaElement).selectionStart),
  });
  const count = body.length;
  const empty = body.trim() === "";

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
        ) : (
          <form
            className={COMPOSER_BODY_MIN}
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            noValidate
          >
            {replyTo ? (
              <div className="mb-2 flex items-center gap-2 rounded-control bg-tint py-1 pr-1 pl-3">
                <CornerUpLeftIcon aria-hidden="true" className="size-4 shrink-0 text-soft" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] leading-[1.3] font-semibold text-soft">
                    Replying to {replyTo.username}
                  </p>
                  <p className="truncate text-[13px] leading-[1.3] text-soft">
                    {cutQuote(replyTo.body)}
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
            ) : null}
            <div className="flex items-end gap-2">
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
                onKeyUp={(e) => setCaret(e.currentTarget.selectionStart)}
                onClick={(e) => setCaret(e.currentTarget.selectionStart)}
                className="max-h-34 min-h-12 flex-1 resize-none py-3 [field-sizing:fixed]"
              />
              <Button
                type="submit"
                size="icon"
                aria-label="Send message"
                disabled={empty}
                className="mb-0.5 shrink-0 bg-primary"
              >
                <ArrowUpIcon />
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
    </div>
  );
}
