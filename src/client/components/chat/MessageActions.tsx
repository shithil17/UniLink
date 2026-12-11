import { CHAT_REACTION_LABELS, type MessageAction } from "@/lib/chatActions";
import {
  CHAT_REACTIONS,
  CHAT_REACTION_KEYS,
  type ChatReactionKey,
} from "../../../shared/schemas/chat";
import { focusRing } from "@/components/ui/focus";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

/**
 * A bottom sheet of actions (the app's own pattern, centred at `md`), reachable by touch, mouse and
 * keyboard. A row of the six reactions comes first (44px targets, the current one pressed). Each action row is 56px high. Choosing one closes the sheet and runs it.
 */
export function MessageActionsSheet({
  open,
  actions,
  myReaction,
  onReact,
  onClose,
  onClosed,
}: {
  open: boolean;
  /** Kept while the sheet slides out, so its rows do not vanish first. */
  actions: MessageAction[];
  /** The viewer's reaction on this message; null for none. */
  myReaction: ChatReactionKey | null;
  /** The same one removes, another swaps: the caller decides. */
  onReact: (reaction: ChatReactionKey) => void;
  onClose: () => void;
  /** After the sheet has closed and given focus back. */
  onClosed?: () => void;
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      onOpenChangeComplete={(next) => !next && onClosed?.()}
    >
      <SheetContent side="bottom" showCloseButton={false}>
        <SheetHeader>
          <SheetTitle>Message</SheetTitle>
          <SheetDescription className="sr-only">
            What you can do with this message.
          </SheetDescription>
        </SheetHeader>
        <ul
          aria-label="React"
          className="flex items-center justify-between border-b border-line px-4 pb-3"
        >
          {CHAT_REACTION_KEYS.map((key) => {
            const mine = myReaction === key;
            return (
              <li key={key}>
                <button
                  type="button"
                  aria-pressed={mine}
                  aria-label={CHAT_REACTION_LABELS[key]}
                  onClick={() => {
                    onClose();
                    onReact(key);
                  }}
                  className={`flex size-11 items-center justify-center rounded-full text-2xl leading-none active:bg-tint ${mine ? "bg-brand-soft inset-ring-2 inset-ring-brand" : "hover:bg-tint"} ${focusRing}`}
                >
                  <span aria-hidden="true">{CHAT_REACTIONS[key]}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <ul className="divide-y divide-line">
          {actions.map(({ id, label, icon: Icon, destructive, disabled, run }) => (
            <li key={id}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  onClose();
                  run();
                }}
                className={`flex min-h-14 w-full items-center gap-3.5 px-5 text-left text-[15px] font-medium enabled:hover:bg-tint enabled:active:bg-tint disabled:cursor-not-allowed disabled:opacity-50 focus-visible:-outline-offset-2 ${destructive ? "text-danger" : "text-ink"} ${focusRing}`}
              >
                <Icon aria-hidden="true" strokeWidth={1.75} className="size-[22px] shrink-0" />
                {label}
              </button>
            </li>
          ))}
        </ul>
      </SheetContent>
    </Sheet>
  );
}
