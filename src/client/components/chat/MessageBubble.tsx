import { AtSignIcon, EllipsisIcon, TriangleAlertIcon } from "lucide-react";
import { MessageAttachments } from "@/components/chat/Attachments";
import { Button } from "@/components/ui/button";
import { focusRing } from "@/components/ui/focus";
import { pressIcon } from "@/components/ui/press";
import { CHAT_REACTION_LABELS } from "@/lib/chatActions";
import { clockTime, mentionsUser, tokenizeBody, type ChatRow } from "@/lib/chatView";
import {
  CHAT_REACTIONS,
  cutQuote,
  type ChatMessage,
  type ChatReactionKey,
} from "../../../shared/schemas/chat";

type MessageRow = Extract<ChatRow, { kind: "message" | "pending" }>;

/** Bangla text takes the Bangla face (the stylesheet's `:lang(bn)` rule). */
const hasBangla = (text: string) => /[ঀ-৿]/.test(text);

/** A body as text, mentions and links. Never HTML: every piece is a React text node. */
function Body({ body, me }: { body: string; me: string | null }) {
  return (
    <p
      lang={hasBangla(body) ? "bn" : undefined}
      className="text-[15px] leading-normal break-words whitespace-pre-wrap [overflow-wrap:anywhere]"
    >
      {tokenizeBody(body, me).map((seg, i) => {
        if (seg.kind === "link") {
          return (
            <a
              key={i}
              href={seg.href}
              target="_blank"
              rel="noopener noreferrer nofollow ugc"
              className={`rounded-sm font-medium text-brand-ink underline underline-offset-[3px] hover:decoration-2 ${focusRing}`}
            >
              {seg.text}
            </a>
          );
        }
        if (seg.kind === "mention") {
          return (
            <span key={i} className="font-semibold text-brand-ink">
              {seg.text}
            </span>
          );
        }
        return seg.text;
      })}
    </p>
  );
}

/** The short quote of the original under a reply. Tapping it jumps to the original when it is loaded. */
function Quote({
  replyTo,
  canJump,
  onJump,
}: {
  replyTo: NonNullable<ChatMessage["replyTo"]>;
  canJump: boolean;
  onJump: (id: number) => void;
}) {
  const quote = replyTo.message;
  const base = "mb-1.5 block w-full min-w-0 rounded-control bg-tint px-3 py-2 text-left";
  if (!quote) {
    return (
      <p className={`${base} text-[13px] leading-[1.3] text-faint italic`}>Message unavailable</p>
    );
  }
  const inner = (
    <>
      <span className="block truncate text-[13px] leading-[1.3] font-semibold text-soft">
        {quote.username}
      </span>
      <span className="line-clamp-2 text-[13px] leading-[1.3] break-words text-soft [overflow-wrap:anywhere]">
        {cutQuote(quote.body)}
      </span>
    </>
  );
  if (!canJump) return <p className={base}>{inner}</p>;
  return (
    <button
      type="button"
      onClick={() => onJump(replyTo.id)}
      aria-label={`Reply to ${quote.username}: ${cutQuote(quote.body)}. Show the message.`}
      className={`${base} ${focusRing}`}
    >
      {inner}
    </button>
  );
}

/**
 * One message. Others' messages sit left on a `surface` bubble with the author's name above (once per
 * group); mine sit right on `brand-soft` and are named "You", so who wrote it never depends on colour.
 * A message that mentions me also gets a "Mentioned you" line and a 2px `brand` edge. Reaction counts sit
 * under the text as a row of chips; tapping one toggles or swaps mine (the sheet has the full picker). The actions
 * button is 44px, always there on touch and revealed on hover or focus with a mouse.
 */
export function MessageBubble({
  row,
  me,
  highlighted,
  canJump,
  onJump,
  onActions,
  onReact,
  onRetry,
  onDiscard,
}: {
  row: MessageRow;
  me: string | null;
  highlighted: boolean;
  /** The quoted original is loaded, so the quote can scroll to it. */
  canJump: (id: number) => boolean;
  onJump: (id: number) => void;
  onActions: (message: ChatMessage) => void;
  /** A tap on a count chip: the same one removes mine, another swaps it. */
  onReact: (id: number, reaction: ChatReactionKey) => void;
  onRetry: (clientId: string) => void;
  onDiscard: (clientId: string) => void;
}) {
  const pending = row.kind === "pending" ? row.pending : null;
  const message = row.kind === "message" ? row.message : null;
  const body = message?.body ?? pending?.body ?? "";
  const attachments = message?.attachments ?? pending?.attachments ?? [];
  const replyTo = message?.replyTo ?? pending?.replyTo ?? null;
  const name = message?.username ?? me ?? "";
  const mentioned = !row.mine && mentionsUser(body, me);
  const failed = pending?.status === "failed";

  return (
    <div
      data-row-key={row.key}
      data-mine={row.mine ? "" : undefined}
      data-message-id={message?.id}
      // Focusable by script only, so a linked message can be read out where it lands.
      tabIndex={message ? -1 : undefined}
      className={`chat-row group outline-none flex items-end gap-0.5 ${row.mine ? "flex-row-reverse" : ""} ${row.continues ? "mt-0.5" : "mt-3"}`}
    >
      <div
        className={`flex max-w-[calc(100%-3rem)] min-w-0 flex-col ${row.mine ? "items-end" : "items-start"}`}
      >
        {row.continues ? null : (
          <p className="max-w-full truncate px-1 pb-1 text-[13px] leading-[1.3] font-semibold text-soft">
            {row.mine ? "You" : name}
          </p>
        )}
        <div
          className={`min-w-0 rounded-row px-3.5 py-2.5 text-ink ${row.mine ? "bg-brand-soft" : "bg-surface"} ${mentioned ? "inset-ring-2 inset-ring-brand" : ""} ${highlighted ? "outline-3 outline-offset-2 outline-brand" : ""} ${pending?.status === "sending" ? "opacity-70" : ""}`}
        >
          {mentioned ? (
            <p className="mb-1 flex items-center gap-1 text-xs leading-none font-semibold text-brand-ink">
              <AtSignIcon aria-hidden="true" className="size-3.5" />
              Mentioned you
            </p>
          ) : null}
          {replyTo ? (
            <Quote replyTo={replyTo} canJump={canJump(replyTo.id)} onJump={onJump} />
          ) : null}
          {attachments.length > 0 ? (
            <div className={body === "" ? undefined : "mb-1.5"}>
              <MessageAttachments
                attachments={attachments}
                author={name}
                canDownload={message !== null}
              />
            </div>
          ) : null}
          {body === "" ? null : <Body body={body} me={me} />}
          {message && message.reactions.length > 0 ? (
            <ul aria-label="Reactions" className="mt-1.5 flex flex-wrap gap-1">
              {message.reactions.map((r) => {
                const mine = message.myReaction === r.reaction;
                return (
                  <li key={r.reaction}>
                    <button
                      type="button"
                      aria-pressed={mine}
                      aria-label={`${CHAT_REACTION_LABELS[r.reaction]}, ${r.count}`}
                      onClick={() => onReact(message.id, r.reaction)}
                      className={`relative inline-flex h-6 items-center gap-1 rounded-full px-2 text-[13px] leading-none tabular-nums before:absolute before:-inset-x-0.5 before:-inset-y-2.5 before:content-[''] ${mine ? "bg-brand-soft text-brand-ink inset-ring-1 inset-ring-brand" : "bg-tint text-soft"} ${focusRing}`}
                    >
                      <span aria-hidden="true">{CHAT_REACTIONS[r.reaction]}</span>
                      <span aria-hidden="true">{r.count}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <p className="mt-1 flex items-center justify-end gap-1 text-xs leading-none text-faint tabular-nums">
            {failed ? (
              <>
                <TriangleAlertIcon aria-hidden="true" className="size-3.5 text-danger" />
                <span className="font-semibold text-danger">Not sent</span>
              </>
            ) : pending ? (
              "Sending…"
            ) : message ? (
              clockTime(message.createdAt)
            ) : null}
          </p>
        </div>
        {failed && pending ? (
          <div className="mt-1 flex gap-1">
            <Button variant="ghost" size="sm" onClick={() => onRetry(pending.clientId)}>
              Retry
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onDiscard(pending.clientId)}>
              Discard
            </Button>
          </div>
        ) : null}
      </div>
      {message ? (
        <button
          type="button"
          aria-label={`Message actions, ${row.mine ? "your message" : `from ${name}`}`}
          onClick={() => onActions(message)}
          className={`chat-msg-actions flex size-11 shrink-0 items-center justify-center rounded-full text-faint hover:bg-brand-soft hover:text-brand-ink ${pressIcon} ${focusRing}`}
        >
          <EllipsisIcon aria-hidden="true" className="size-5" />
        </button>
      ) : (
        <span aria-hidden="true" className="size-11 shrink-0" />
      )}
    </div>
  );
}
