import { useQuery } from "@tanstack/react-query";
import { CheckIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { ErrorBlock } from "@/components/ui/error-block";
import { focusRing } from "@/components/ui/focus";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { filterRooms } from "@/lib/chatRooms";
import { chatRoomsQuery } from "@/lib/mod";

/**
 * Every program's room with a search box, the current one marked. The list is a fixed height so a
 * search never moves the sheet: the rows scroll inside it.
 */
export function RoomList({
  current,
  onPick,
  autoFocus,
}: {
  /** The program code of the room on screen; null when none is open. */
  current: string | null;
  onPick: (programCode: string) => void;
  autoFocus?: boolean;
}) {
  const rooms = useQuery(chatRoomsQuery);
  const [query, setQuery] = useState("");
  const shown = filterRooms(rooms.data?.programs ?? [], query);

  return (
    <div className="space-y-3 px-5 pb-4">
      <div className="relative">
        <SearchIcon
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-faint"
        />
        <Input
          type="search"
          className="pl-10"
          placeholder="Search programs"
          aria-label="Search programs"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          autoFocus={autoFocus}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="h-[min(22rem,50dvh)] overflow-y-auto overscroll-contain rounded-row bg-tint">
        {rooms.isError ? (
          <ErrorBlock
            title="The programs didn't load"
            message="Check your connection and try again."
            onRetry={() => void rooms.refetch()}
          />
        ) : rooms.isPending ? (
          <div role="status" aria-busy="true" aria-label="Loading programs" className="space-y-px">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-14 rounded-none" />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <p className="px-4 py-6 text-center text-soft">No program matches that.</p>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((room) => {
              const here = room.programCode === current;
              return (
                <li key={room.programCode}>
                  <button
                    type="button"
                    aria-current={here ? "true" : undefined}
                    onClick={() => onPick(room.programCode)}
                    className={`flex min-h-14 w-full items-center gap-3 px-4 text-left hover:bg-line active:bg-line focus-visible:-outline-offset-2 ${focusRing}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium text-ink">
                        {room.programName}
                      </span>
                      <span className="block text-[13px] text-faint tabular-nums">
                        {room.programCode}
                      </span>
                    </span>
                    {here ? (
                      <>
                        <CheckIcon aria-hidden="true" className="size-5 shrink-0 text-brand-ink" />
                        <span className="sr-only">Current room</span>
                      </>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

/** The picker as a bottom sheet, opened from the chat header. */
export function RoomPickerSheet({
  open,
  current,
  onPick,
  onClose,
}: {
  open: boolean;
  current: string | null;
  onPick: (programCode: string) => void;
  onClose: () => void;
}) {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent side="bottom">
        <SheetHeader>
          <SheetTitle>Choose a room</SheetTitle>
          <SheetDescription>Every program has its own chat.</SheetDescription>
        </SheetHeader>
        <RoomList current={current} onPick={onPick} />
      </SheetContent>
    </Sheet>
  );
}
