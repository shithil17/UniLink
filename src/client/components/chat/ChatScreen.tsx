import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
  BellIcon,
  BellOffIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Composer, type ComposerApi } from "@/components/chat/Composer";
import { MessageActionsSheet } from "@/components/chat/MessageActions";
import { RemoveMessageSheet } from "@/components/chat/RemoveMessageSheet";
import { RoomList, RoomPickerSheet } from "@/components/chat/RoomPicker";
import { MuteSheet, type MuteTarget } from "@/components/mod/MuteSheet";
import { ReportSheet } from "@/components/post/ReportSheet";
import { MessageList, type MessageListApi } from "@/components/chat/MessageList";
import { Button, buttonVariants } from "@/components/ui/button";
import { focusRing } from "@/components/ui/focus";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBlock } from "@/components/ui/error-block";
import { Skeleton } from "@/components/ui/skeleton";
import { buildMessageActions } from "@/lib/chatActions";
import { patchLatest, myChatRoomsQuery } from "@/lib/chatRooms";
import {
  markOpenedFromList,
  openedFromList,
  roomId,
  roomTarget,
  type ChatRoomSel,
} from "@/lib/chatRoute";
import { markChatRead, roomToRead, useDocumentVisible } from "@/lib/chatUnread";
import { chatMessageAuthor } from "@/lib/mod";
import { buildRows } from "@/lib/chatView";
import { meQuery } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { excerpt, voiceGoLine } from "@/lib/modConfirm";
import { useChatRoom } from "@/lib/useChatRoom";
import { useMessageDeepLink } from "@/lib/useMessageDeepLink";
import { useRoomMentionsRead } from "@/lib/useRoomMentionsRead";
import { useRoomNotifications } from "@/lib/useRoomNotifications";
import { useChatViewport } from "@/lib/useChatViewport";
import { useConfirm } from "@/lib/useConfirm";
import { useNow } from "@/lib/useNow";
import { messagePreview, type ChatMessage } from "../../../shared/schemas/chat";

/** The loading state in the shape of the messages: names, bubbles of different widths, both sides. */
function MessagesSkeleton() {
  const rows = [
    { mine: false, w: "w-2/3" },
    { mine: false, w: "w-1/2" },
    { mine: true, w: "w-3/5" },
    { mine: false, w: "w-4/5" },
    { mine: true, w: "w-2/5" },
    { mine: false, w: "w-3/5" },
  ];
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading messages"
      className="min-h-0 flex-1 overflow-hidden"
    >
      <div className="mx-auto flex h-full w-full max-w-3xl flex-col justify-end gap-3 px-4 pb-3">
        {rows.map(({ mine, w }, i) => (
          <div key={i} className={`flex flex-col gap-1 ${mine ? "items-end" : "items-start"}`}>
            {mine ? null : <Skeleton className="h-3.5 w-16" />}
            <Skeleton className={`h-[60px] max-w-[calc(100%-3rem)] rounded-row ${w}`} />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * One chat room, program or course: a header with the room's name and one reserved status line, the messages, and the
 * composer. It fills the screen it is given (`AppLayout` hides the wordmark and the phone tab bar for
 * it), so only the message list scrolls. The room's messages, socket and sending live in
 * `useChatRoom`; this lays them out.
 */
export function ChatScreen({
  room,
  focusMessage,
}: {
  room: ChatRoomSel;
  /** A course room only: the message to open at (`?message=`, from a notification). It is taken off the address once used. */
  focusMessage?: number;
}) {
  const me = useQuery(meQuery).data ?? null;
  const username = me?.username ?? null;
  const router = useRouter();
  const navigate = useNavigate();
  const now = useNow();
  const visible = useDocumentVisible();
  const composerApi = useRef<ComposerApi | null>(null);
  const composerBox = useRef<HTMLDivElement | null>(null);
  const [focusAfterClose, setFocusAfterClose] = useState(false);
  const [replyId, setReplyId] = useState<number | null>(null);
  const [actionsFor, setActionsFor] = useState<ChatMessage | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [reporting, setReporting] = useState<ChatMessage | null>(null);
  const [removing, setRemoving] = useState<ChatMessage | null>(null);
  const [muteFor, setMuteFor] = useState<{ user: MuteTarget; mode: "mute" | "unmute" } | null>(
    null,
  );
  const [pickingRoom, setPickingRoom] = useState(false);
  const confirm = useConfirm();
  const isStaff = me !== null && me.role !== "student";

  const chat = useChatRoom({
    room,
    restore: (body, replyToId, attachments) => {
      // A refused message goes back into an empty field, with its reply and its uploads, so it can be fixed.
      if (composerApi.current?.restore(body, attachments) && replyToId) setReplyId(replyToId);
    },
  });
  useChatViewport(composerBox);
  const listApi = useRef<MessageListApi | null>(null);

  const { items, pending } = chat.state;
  const rows = useMemo(
    () => buildRows(items, pending, username, now),
    [items, pending, username, now],
  );
  const loadedIds = useMemo(() => new Set(items.map((m) => m.id)), [items]);
  const replyTo = replyId === null ? null : (items.find((m) => m.id === replyId) ?? null);

  // The newest message seen in one of the person's own rooms while it is open and shown. It clears
  // that room's dot at once, and `AppLayout` keeps the nav dot off for the room on screen. A program a
  // mod opened from the picker is not their own room, so reading it clears nothing.
  const newestId = items.at(-1)?.id ?? 0;
  const readRoom = roomToRead(me, room);
  const readKey = readRoom ? (readRoom.kind === "course" ? readRoom.code : "program") : null;
  useEffect(() => {
    if (username && readRoom && visible && chat.status === "ready" && newestId > 0) {
      markChatRead(username, newestId, readRoom);
    }
    // `readKey` stands for `readRoom`, which is a new object each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username, readKey, visible, chat.status, newestId]);

  // The open room's preview in the list follows what arrives here, without asking the server again.
  const queryClient = useQueryClient();
  const newest = items.at(-1);
  const roomRefKind = chat.meta?.kind;
  const roomRefCode = chat.meta?.code;
  useEffect(() => {
    if (!newest || !roomRefKind || !roomRefCode) return;
    queryClient.setQueryData(myChatRoomsQuery.queryKey, (data) =>
      patchLatest(data, { kind: roomRefKind, code: roomRefCode }, newest),
    );
  }, [queryClient, newest, roomRefKind, roomRefCode]);

  // Landing in a room puts focus on its name, so a screen reader hears where it is.
  const heading = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);

  // A linked message: found, scrolled to and marked, or gone. The parameter then leaves the address
  // (a replace, so history and the voice note blocker, which only look at the path, are untouched).
  const courseCode = room.kind === "course" ? room.code : null;
  const reveal = useCallback((id: number) => listApi.current?.reveal(id) ?? false, []);
  const linkDone = useCallback(() => {
    if (courseCode === null) return;
    void navigate({
      to: "/chat/course/$code",
      params: { code: courseCode },
      search: {},
      replace: true,
    });
  }, [navigate, courseCode]);
  useMessageDeepLink({
    messageId: courseCode === null ? undefined : focusMessage,
    ready: chat.status === "ready",
    items,
    hasOlder: chat.hasOlder,
    loadingOlder: chat.loadingOlder,
    loadOlder: () => void chat.loadOlder(),
    reveal,
    done: linkDone,
  });

  // Opening the room reads its unread mention row, so the next mention there can notify.
  useRoomMentionsRead({
    code: courseCode,
    ready: chat.status === "ready",
    visible,
    username,
    newest,
  });
  const notifications = useRoomNotifications(courseCode ?? "", chat.meta?.notificationsOff);

  // Another room (staff): replace the entry, so Back does not walk back through rooms.
  // Your own program drops the parameter.
  const pickRoom = (next: ChatRoomSel) => {
    setPickingRoom(false);
    const target: ChatRoomSel =
      next.kind === "program" && next.program === me?.programCode ? { kind: "program" } : next;
    if (roomId(target) === roomId(room)) return;
    if (openedFromList()) markOpenedFromList(target);
    void navigate({ ...roomTarget(target), replace: true });
  };

  // Back from a room goes to the list, never out of the app. When the list is the entry just below,
  // step back to it; otherwise (a link straight into the room) replace this entry with the list.
  const back = () => {
    if (openedFromList() && router.history.canGoBack()) router.history.back();
    else void navigate({ to: "/chat", replace: true });
  };

  const isMine = (m: ChatMessage) => m.username.toLowerCase() === username?.toLowerCase();
  // A message has no user id, so a mod asks the mod API who wrote it (and whether they are muted).
  const author = useQuery({
    ...chatMessageAuthor(actionsFor?.id ?? 0),
    enabled: isStaff && actionsOpen && actionsFor !== null && !isMine(actionsFor),
  }).data;
  const actions = actionsFor
    ? buildMessageActions(actionsFor, {
        mine: isMine(actionsFor),
        viewerRole: me?.role ?? "student",
        author,
        onReport: setReporting,
        onRemove: setRemoving,
        onMute: () => author && setMuteFor({ user: author, mode: "mute" }),
        onUnmute: () => author && setMuteFor({ user: author, mode: "unmute" }),
        onReply: (m) => {
          setReplyId(m.id);
          setFocusAfterClose(true);
        },
        onCopy: (m) => {
          navigator.clipboard.writeText(m.body).then(
            () => toast.success("Copied"),
            () => toast.error("Couldn't copy. Select the text instead."),
          );
        },
        onDelete: (m) =>
          confirm.ask({
            title: "Delete message",
            confirmLabel: "Delete",
            destructive: true,
            lead: "This removes your message for everyone in the chat.",
            facts: [{ label: "Message", value: excerpt(messagePreview(m.body, m.attachments)) }],
            effects: [
              "Replies to it will show “Message unavailable”.",
              ...(m.attachments.length > 0
                ? [
                    voiceGoLine(m.attachments, "deleted") ??
                      `Its ${m.attachments.length === 1 ? "file goes" : "files go"} too.`,
                  ]
                : []),
            ],
            run: () => chat.remove(m.id),
          }),
      })
    : [];

  const course = (chat.meta?.kind ?? room.kind) === "course";
  const statusText = chat.reconnecting
    ? "Reconnecting…"
    : course
      ? "Messages and files disappear after 7 days"
      : "Messages disappear after 24 hours";
  const empty = chat.status === "ready" && rows.length === 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-app">
      <header className="shrink-0 border-b border-line bg-surface pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-1 px-2 md:px-4">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Back"
            onClick={back}
            className="text-ink lg:hidden"
          >
            <ChevronLeftIcon />
          </Button>
          <div className="min-w-0 flex-1 py-2 pl-1 lg:pl-0">
            <h1
              ref={heading}
              tabIndex={-1}
              className="h-6 truncate text-lg leading-[1.3] font-semibold text-ink outline-none"
            >
              {chat.meta ? (
                isStaff ? (
                  <button
                    type="button"
                    aria-label={`${chat.meta.name}. Change room`}
                    onClick={() => setPickingRoom(true)}
                    className={`-mx-1 inline-flex max-w-full items-center gap-1 rounded-control px-1 hover:bg-tint ${focusRing}`}
                  >
                    <span className="truncate">{chat.meta.name}</span>
                    <ChevronDownIcon
                      aria-hidden="true"
                      className="size-[18px] shrink-0 text-soft"
                    />
                  </button>
                ) : (
                  chat.meta.name
                )
              ) : chat.status === "loading" ? (
                <>
                  <span className="sr-only">Chat</span>
                  <Skeleton className="h-5 w-48 max-w-full" />
                </>
              ) : (
                "Chat"
              )}
            </h1>
            {/* One line, always there: the words change, the height never does. */}
            <p aria-live="polite" className="h-5 truncate text-[13px] leading-5 text-soft">
              {chat.status === "no_room"
                ? "No program yet"
                : chat.status === "no_access"
                  ? "Not open to you"
                  : statusText}
            </p>
          </div>
          {courseCode !== null && notifications.off !== undefined ? (
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Notifications for ${courseCode}`}
              aria-pressed={!notifications.off}
              onClick={() => void notifications.toggle()}
              className="shrink-0 text-ink"
            >
              {notifications.off ? <BellOffIcon /> : <BellIcon />}
            </Button>
          ) : null}
        </div>
      </header>

      {chat.status === "loading" ? (
        <MessagesSkeleton />
      ) : chat.status === "error" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl p-4">
            <ErrorBlock
              title="The chat didn't load"
              message="Check your connection and try again."
              onRetry={chat.reload}
            />
          </div>
        </div>
      ) : chat.status === "no_access" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <EmptyState
            icon={MessagesSquareIcon}
            title="This chat isn't open to you"
            description="It opens when the course is in your routine this term."
            action={
              <Link to="/routine" className={buttonVariants()}>
                Open your routine
              </Link>
            }
          />
        </div>
      ) : chat.status === "no_room" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {isStaff ? (
            <div className="mx-auto w-full max-w-3xl pt-4">
              <p className="px-5 pb-3 text-soft">
                You aren't in a program, so pick a room to open its chat.
              </p>
              <RoomList current={null} onPick={pickRoom} />
            </div>
          ) : (
            <EmptyState
              icon={MessagesSquareIcon}
              title="Pick a program"
              description="You aren't in a program yet. Pick one to open its chat."
            />
          )}
        </div>
      ) : empty ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <EmptyState
            icon={MessagesSquareIcon}
            title="Nobody has written yet"
            description={
              course
                ? "Be the first. Say hi to your class. Messages and files disappear after 7 days, so save what you need."
                : "Be the first. Say hi to your program."
            }
          />
        </div>
      ) : (
        <MessageList
          rows={rows}
          apiRef={listApi}
          topNote={
            course
              ? "Messages and files here disappear after 7 days. Save what you need."
              : undefined
          }
          hasOlder={chat.hasOlder}
          loadingOlder={chat.loadingOlder}
          onLoadOlder={() => void chat.loadOlder()}
          bubble={{
            me: username,
            canJump: (id) => loadedIds.has(id),
            onReact: chat.react,
            onActions: (m) => {
              setActionsFor(m);
              setActionsOpen(true);
            },
            onRetry: (id) => void chat.retry(id),
            onDiscard: chat.discard,
          }}
        />
      )}

      {chat.status === "no_room" || chat.status === "no_access" ? null : (
        <Composer
          me={username}
          people={items}
          muted={chat.mute}
          replyTo={replyTo}
          onCancelReply={() => setReplyId(null)}
          attachTo={room.kind === "course" ? room.code : null}
          onSend={(body, replyToId, attachments) => void chat.send(body, replyToId, attachments)}
          apiRef={composerApi}
          composerRef={composerBox}
        />
      )}

      <MessageActionsSheet
        open={actionsOpen}
        actions={actions}
        myReaction={
          actionsFor ? (items.find((m) => m.id === actionsFor.id)?.myReaction ?? null) : null
        }
        onReact={(reaction) => actionsFor && chat.react(actionsFor.id, reaction)}
        onClose={() => setActionsOpen(false)}
        onClosed={() => {
          if (!focusAfterClose) return;
          setFocusAfterClose(false);
          composerApi.current?.focus();
        }}
      />
      <RoomPickerSheet
        open={pickingRoom}
        current={chat.meta ? `${chat.meta.kind}:${chat.meta.code}` : null}
        onPick={pickRoom}
        onClose={() => setPickingRoom(false)}
      />
      <ReportSheet
        target={reporting ? { type: "chat_message", id: reporting.id } : null}
        what="message"
        onClose={() => setReporting(null)}
      />
      <RemoveMessageSheet message={removing} onClose={() => setRemoving(null)} />
      <MuteSheet
        user={muteFor?.user ?? null}
        mode={muteFor?.mode ?? "mute"}
        onClose={() => setMuteFor(null)}
      />
      {confirm.element}
    </div>
  );
}
