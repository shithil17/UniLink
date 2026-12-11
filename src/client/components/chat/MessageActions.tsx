import type { MessageAction } from "@/lib/chatActions";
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
 * keyboard. Each row is 56px high. Choosing one closes the sheet and runs it.
 */
export function MessageActionsSheet({
  open,
  actions,
  onClose,
  onClosed,
}: {
  open: boolean;
  /** Kept while the sheet slides out, so its rows do not vanish first. */
  actions: MessageAction[];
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
        <ul className="divide-y divide-line">
          {actions.map(({ id, label, icon: Icon, destructive, run }) => (
            <li key={id}>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  run();
                }}
                className={`flex min-h-14 w-full items-center gap-3.5 px-5 text-left text-[15px] font-medium hover:bg-tint active:bg-tint focus-visible:-outline-offset-2 ${destructive ? "text-danger" : "text-ink"} ${focusRing}`}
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
