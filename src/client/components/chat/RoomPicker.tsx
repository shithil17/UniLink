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
import { dayLabel } from "@/lib/chatView";
import { filterCourseRooms, filterRooms, offeredCourse } from "@/lib/chatRooms";
import type { ChatRoomSel } from "@/lib/chatRoute";
import { chatRoomsQuery } from "@/lib/mod";
import { useNow } from "@/lib/useNow";

const rowClass = `flex min-h-14 w-full items-center gap-3 px-4 text-left hover:bg-line active:bg-line focus-visible:-outline-offset-2 ${focusRing}`;

function GroupLabel({ children }: { children: string }) {
  return (
    <h3 className="bg-tint px-4 pt-3 pb-1 text-xs leading-none font-semibold text-faint">
      {children}
    </h3>
  );
}

/**
 * Programs, then the course rooms with a message in the last 7 days, under one search box. Typing a
 * well-formed course code that is not listed offers "Open CSE327". No member information anywhere.
 * The list is a fixed height so a search never moves the sheet: the rows scroll inside it.
 */
export function RoomList({
  current,
  onPick,
  autoFocus,
}: {
  /** The room on screen as `program:<code>` or `course:<CODE>`; null when none is open. */
  current: string | null;
  onPick: (room: ChatRoomSel) => void;
  autoFocus?: boolean;
}) {
  const rooms = useQuery(chatRoomsQuery);
  const now = useNow();
  const [query, setQuery] = useState("");
  const listedCourses = rooms.data?.courses ?? [];
  const programs = filterRooms(rooms.data?.programs ?? [], query);
  const courses = filterCourseRooms(listedCourses, query);
  const offer = rooms.data ? offeredCourse(query, listedCourses) : null;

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
          placeholder="Search programs or courses"
          aria-label="Search rooms"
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
            title="The rooms didn't load"
            message="Check your connection and try again."
            onRetry={() => void rooms.refetch()}
          />
        ) : rooms.isPending ? (
          <div role="status" aria-busy="true" aria-label="Loading rooms" className="space-y-px">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-14 rounded-none" />
            ))}
          </div>
        ) : programs.length === 0 && courses.length === 0 && !offer ? (
          <p className="px-4 py-6 text-center text-soft">No room matches that.</p>
        ) : (
          <>
            {offer ? (
              <button
                type="button"
                onClick={() => onPick({ kind: "course", code: offer })}
                className={rowClass}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-medium text-ink">
                    Open {offer}
                  </span>
                  <span className="block text-[13px] text-faint">No recent messages listed</span>
                </span>
              </button>
            ) : null}
            {courses.length > 0 ? (
              <section aria-label="Course rooms">
                <GroupLabel>Course rooms, last 7 days</GroupLabel>
                <ul className="divide-y divide-line">
                  {courses.map((room) => {
                    const here = current === `course:${room.code}`;
                    return (
                      <li key={room.code}>
                        <button
                          type="button"
                          aria-current={here ? "true" : undefined}
                          onClick={() => onPick({ kind: "course", code: room.code })}
                          className={rowClass}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[15px] font-medium text-ink">
                              {room.code}
                            </span>
                            <span className="block text-[13px] text-faint">
                              Last message {dayLabel(room.latestAt, now).toLowerCase()}
                            </span>
                          </span>
                          {here ? (
                            <>
                              <CheckIcon
                                aria-hidden="true"
                                className="size-5 shrink-0 text-brand-ink"
                              />
                              <span className="sr-only">Current room</span>
                            </>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}
            {programs.length > 0 ? (
              <section aria-label="Programs">
                <GroupLabel>Programs</GroupLabel>
                <ul className="divide-y divide-line">
                  {programs.map((room) => {
                    const here = current === `program:${room.programCode}`;
                    return (
                      <li key={room.programCode}>
                        <button
                          type="button"
                          aria-current={here ? "true" : undefined}
                          onClick={() => onPick({ kind: "program", program: room.programCode })}
                          className={rowClass}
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
                              <CheckIcon
                                aria-hidden="true"
                                className="size-5 shrink-0 text-brand-ink"
                              />
                              <span className="sr-only">Current room</span>
                            </>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}
          </>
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
  onPick: (room: ChatRoomSel) => void;
  onClose: () => void;
}) {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent side="bottom">
        <SheetHeader>
          <SheetTitle>Choose a room</SheetTitle>
          <SheetDescription>
            Programs, and courses with a recent message. Type a course code to open any course.
          </SheetDescription>
        </SheetHeader>
        <RoomList current={current} onPick={onPick} />
      </SheetContent>
    </Sheet>
  );
}
