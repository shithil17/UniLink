import { CircleAlertIcon, ClockIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

type Status = "published" | "pending_review" | "rejected";

/**
 * Where a post stands with the moderators, in words, wherever the author sees it. Nothing for a
 * published post. The icon is drawn and the state is spelled out, so it never rests on color alone.
 * A rejected post can show the moderator's `reason` and, when `onAskModerator` is given, a button that
 * asks for a second look (the caller sends the request and toasts the result).
 */
export function StatusNote({
  status,
  what,
  reason,
  onAskModerator,
  asking = false,
}: {
  status: Status;
  what: string;
  reason?: string | null;
  onAskModerator?: () => void;
  asking?: boolean;
}) {
  if (status === "published") return null;
  const held = status === "pending_review";
  const Icon = held ? ClockIcon : CircleAlertIcon;
  return (
    <div
      data-slot="status-note"
      className={`flex items-start gap-2 rounded-row px-3 py-2.5 text-[13px] leading-[1.4] text-ink ${held ? "bg-brand-soft" : "bg-danger-soft"}`}
    >
      <Icon
        aria-hidden
        strokeWidth={1.75}
        className={`mt-px size-[18px] shrink-0 ${held ? "text-brand-ink" : "text-danger"}`}
      />
      <div className="min-w-0 flex-1">
        <p className="break-words">
          {held
            ? `Hidden while a moderator looks at it. Your ${what} is shown to others again once it is approved.`
            : `A moderator didn't approve this ${what}.${reason ? ` ${reason}` : ""}`}
        </p>
        {!held && onAskModerator ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-4 mt-1"
            loading={asking}
            onClick={onAskModerator}
          >
            Ask a moderator to look
          </Button>
        ) : null}
      </div>
    </div>
  );
}
