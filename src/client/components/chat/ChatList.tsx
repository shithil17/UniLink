import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { CalendarDaysIcon, ChevronRightIcon, MessagesSquareIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { RoomPickerSheet } from "@/components/chat/RoomPicker";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBlock } from "@/components/ui/error-block";
import { focusRing } from "@/components/ui/focus";
import { Skeleton } from "@/components/ui/skeleton";
import {
  listTime,
  myChatRoomsQuery,
  orderRooms,
  previewLine,
  type ListRoom,
} from "@/lib/chatRooms";
import {
  clearOpenedFromList,
  markOpenedFromList,
  parseChatLocation,
  roomId,
  roomTarget,
  takeLastRoom,
  type ChatRoomSel,
} from "@/lib/chatRoute";
import { hasUnreadChat, latestIdOf, useLastRead, type ReadRoom } from "@/lib/chatUnread";
import { courseHue } from "@/lib/courseHue";
import { meQuery, unreadCountQuery } from "@/lib/queries";
import { useIsLg } from "@/lib/useMediaQuery";
import { useNow } from "@/lib/useNow";

const selOf = (room: ListRoom): ChatRoomSel =>
  room.kind === "course" ? { kind: "course", code: room.code } : { kind: "program" };
const readRoomOf = (room: ListRoom): ReadRoom =>
  room.kind === "course" ? { kind: "course", code: room.code } : { kind: "program" };

function RowSkeleton() {
  return (
    <div className="flex min-h-[72px] items-center gap-3 px-4 py-3">
      <Skeleton className="size-12 shrink-0 rounded-row" />
      <div className="min-w-0 flex-1 space-y-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-3.5 w-3/4" />
      </div>
      <Skeleton className="h-3.5 w-10" />
    </div>
  );
}

/** The mark at the left of a row: the course's hue with its department letters, or the program room's icon. */
function RowMark({ room }: { room: ListRoom }) {
  if (room.kind === "course") {
    return (
      <span
        aria-hidden="true"
        data-hue={courseHue(room.code)}
        className="grid size-12 shrink-0 place-items-center rounded-row bg-hue text-[13px] font-bold text-hue-ink"
      >
        {/^[A-Z]+/.exec(room.code)?.[0] ?? room.code.slice(0, 3)}
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="grid size-12 shrink-0 place-items-center rounded-row bg-brand-soft text-brand-ink"
    >
      <MessagesSquareIcon strokeWidth={1.75} className="size-6" />
    </span>
  );
}

/**
 * The list of the person's chats: their program room first, then this term's course rooms, newest
 * message first as the server orders them. From `lg` it stays on the left beside the open room; on a
 * phone it is its own screen. Staff also get a "Browse rooms" button for the picker.
 */
export function ChatList() {
  const me = useQuery(meQuery).data ?? null;
  const rooms = useQuery(myChatRoomsQuery);
  const unread = useQuery({ ...unreadCountQuery, enabled: me != null }).data;
  const lastRead = useLastRead(me?.username);
  const now = useNow();
  const lg = useIsLg();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search = useRouterState({ select: (s) => s.location.search });
  const location = parseChatLocation(pathname, search as { program?: unknown });
  const inRoom = location?.kind === "room";
  const [picking, setPicking] = useState(false);
  const listRef = useRef<HTMLElement | null>(null);
  const isStaff = me !== null && me.role !== "student";

  // Back on the list: hand focus to the row of the room just left (if nothing else has it).
  const onList = location?.kind === "list";
  useEffect(() => {
    if (!onList) return;
    clearOpenedFromList();
    const id = takeLastRoom();
    if (!id || (document.activeElement && document.activeElement !== document.body)) return;
    listRef.current?.querySelector<HTMLElement>(`[data-room-id="${id}"]`)?.focus();
  }, [onList]);
  useEffect(() => clearOpenedFromList, []);

  // From `lg` the room is already beside the list: switching replaces it so Back is not a pile of
  // rooms, and nothing is marked, because the entry below the room is then not necessarily the list.
  const replaces = lg && inRoom;
  const open = (sel: ChatRoomSel) => {
    if (!replaces) markOpenedFromList(sel);
    void navigate({ ...roomTarget(sel), replace: replaces });
  };

  const ordered = orderRooms(rooms.data?.rooms ?? []);
  const hasCourses = ordered.some((r) => r.kind === "course");
  const Title = inRoom ? "h2" : "h1";
  const isOpen = (room: ListRoom) =>
    location?.kind === "room" &&
    (room.kind === "course"
      ? location.room.kind === "course" && location.room.code === room.code
      : location.room.kind === "program" &&
        (location.room.program === undefined || location.room.program === room.code));

  return (
    <section
      ref={listRef}
      aria-label="Chats"
      className="lg:h-full lg:w-[22rem] lg:shrink-0 lg:overflow-y-auto lg:overscroll-contain lg:border-r lg:border-line lg:bg-surface xl:w-96"
    >
      <div className="flex items-center justify-between gap-3 pt-1 pb-4 lg:px-5 lg:pt-8">
        <Title className="text-[28px] leading-[1.15] font-bold tracking-[-0.01em] text-ink md:text-[32px]">
          Chat
        </Title>
        {isStaff ? (
          <Button variant="outline" size="sm" onClick={() => setPicking(true)}>
            <SearchIcon aria-hidden="true" />
            Browse rooms
          </Button>
        ) : null}
      </div>

      {rooms.isPending ? (
        <div
          role="status"
          aria-busy="true"
          aria-label="Loading chats"
          className="divide-y divide-line overflow-hidden rounded-panel bg-surface lg:rounded-none"
        >
          {Array.from({ length: 5 }, (_, i) => (
            <RowSkeleton key={i} />
          ))}
        </div>
      ) : rooms.isError && !rooms.data ? (
        <ErrorBlock
          title="The chats didn't load"
          message="Check your connection and try again."
          onRetry={() => void rooms.refetch()}
          className="lg:mx-5"
        />
      ) : ordered.length === 0 && isStaff ? (
        <EmptyState
          icon={MessagesSquareIcon}
          title="Pick a room"
          description="Browse programs and course rooms to read and look after them."
        />
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-panel bg-surface lg:rounded-none">
          {ordered.map((room) => {
            const sel = selOf(room);
            const here = isOpen(room);
            const dot =
              !here &&
              hasUnreadChat(latestIdOf(unread, readRoomOf(room)), lastRead(readRoomOf(room)));
            const preview = previewLine(room, me?.username ?? null, now);
            const latest = preview ? room.latest : null;
            return (
              <li key={roomId(sel)}>
                <Link
                  {...roomTarget(sel)}
                  replace={replaces}
                  data-room-id={roomId(sel)}
                  aria-current={here ? "page" : undefined}
                  onClick={() => {
                    if (!replaces) markOpenedFromList(sel);
                  }}
                  className={`flex min-h-[72px] items-center gap-3 px-4 py-3 text-ink hover:bg-tint active:bg-tint aria-[current=page]:bg-tint focus-visible:-outline-offset-2 ${focusRing}`}
                >
                  <RowMark room={room} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold text-ink">
                      {room.kind === "course" ? room.code : room.name}
                    </span>
                    <span className="block truncate text-[13px] text-soft">
                      {dot ? <span className="sr-only">Unread. </span> : null}
                      {preview ?? "No messages yet"}
                    </span>
                  </span>
                  <span className="flex w-16 shrink-0 flex-col items-end gap-1.5 self-stretch justify-center">
                    <span className="text-[13px] leading-none text-faint tabular-nums">
                      {latest ? listTime(latest.createdAt, now) : ""}
                    </span>
                    <span className="h-2.5">
                      {dot ? (
                        <span
                          aria-hidden="true"
                          data-testid="room-dot"
                          className="block size-2.5 rounded-full bg-brand"
                        />
                      ) : null}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
          {hasCourses ? null : (
            <li>
              <Link
                to="/routine"
                className={`flex min-h-[72px] items-center gap-3 px-4 py-3 text-ink hover:bg-tint active:bg-tint focus-visible:-outline-offset-2 ${focusRing}`}
              >
                <span
                  aria-hidden="true"
                  className="grid size-12 shrink-0 place-items-center rounded-row bg-tint text-soft"
                >
                  <CalendarDaysIcon strokeWidth={1.75} className="size-6" />
                </span>
                <span className="min-w-0 flex-1 text-[15px] font-medium">
                  Add your classes to open their chats
                </span>
                <ChevronRightIcon aria-hidden="true" className="size-5 shrink-0 text-faint" />
              </Link>
            </li>
          )}
        </ul>
      )}

      {isStaff ? (
        <RoomPickerSheet
          open={picking}
          current={null}
          onPick={(next) => {
            setPicking(false);
            open(
              next.kind === "program" && next.program === me?.programCode
                ? { kind: "program" }
                : next,
            );
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </section>
  );
}
