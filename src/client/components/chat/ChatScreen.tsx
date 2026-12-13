import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronLeftIcon, MessagesSquareIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Composer, type ComposerApi } from "@/components/chat/Composer";
import { MessageActionsSheet } from "@/components/chat/MessageActions";
import { RemoveMessageSheet } from "@/components/chat/RemoveMessageSheet";
import { RoomList, RoomPickerSheet } from "@/components/chat/RoomPicker";
import { MuteSheet, type MuteTarget } from "@/components/mod/MuteSheet";
import { ReportSheet } from "@/components/post/ReportSheet";
import { MessageList } from "@/components/chat/MessageList";
import { Button } from "@/components/ui/button";
import { focusRing } from "@/components/ui/focus";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBlock } from "@/components/ui/error-block";
import { Skeleton } from "@/components/ui/skeleton";
import { buildMessageActions } from "@/lib/chatActions";
import { markChatRead, readsOwnRoom, useDocumentVisible } from "@/lib/chatUnread";
import { chatMessageAuthor } from "@/lib/mod";
import { buildRows } from "@/lib/chatView";
import { meQuery } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { excerpt } from "@/lib/modConfirm";
import { useChatRoom } from "@/lib/useChatRoom";
import { useChatViewport } from "@/lib/useChatViewport";
import { useConfirm } from "@/lib/useConfirm";
import { useNow } from "@/lib/useNow";
import type { ChatMessage } from "../../../shared/schemas/chat";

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
 * The program chat: a header with the room's name and one reserved status line, the messages, and the
 * composer. It fills the screen it is given (`AppLayout` hides the wordmark and the phone tab bar for
 * it), so only the message list scrolls. The room's messages, socket and sending live in
 * `useChatRoom`; this lays them out.
 */
export function ChatScreen({ program }: { program?: string }) {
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

  const room = useChatRoom({
    program,
    restore: (body, replyToId) => {
      // A refused message goes back into an empty field, with its reply, so it can be fixed.
      if (composerApi.current?.restore(body) && replyToId) setReplyId(replyToId);
    },
  });
  useChatViewport(composerBox);

  const { items, pending } = room.state;
  const rows = useMemo(
    () => buildRows(items, pending, username, now),
    [items, pending, username, now],
  );
  const loadedIds = useMemo(() => new Set(items.map((m) => m.id)), [items]);
  const replyTo = replyId === null ? null : (items.find((m) => m.id === replyId) ?? null);

  // The newest message seen in the person's own room (no `?program`) while the chat is open and shown.
  // It clears the dot at once, and `AppLayout` keeps it off while this is on screen.
  const newestId = items.at(-1)?.id ?? 0;
  useEffect(() => {
    if (
      username &&
      readsOwnRoom(me, program) &&
      visible &&
      room.status === "ready" &&
      newestId > 0
    ) {
      markChatRead(username, newestId);
    }
  }, [username, me, program, visible, room.status, newestId]);

  // Another room: replace the entry, so Back leaves the chat instead of walking back through rooms.
  // Your own program drops the parameter.
  const pickRoom = (code: string) => {
    setPickingRoom(false);
    if (code === room.meta?.programCode) return;
    void navigate({
      to: "/chat",
      search: code === me?.programCode ? {} : { program: code },
      replace: true,
    });
  };

  const back = () => {
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: "/" });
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
            lead: "This removes your message for everyone in the room.",
            facts: [{ label: "Message", value: excerpt(m.body) }],
            effects: ["Replies to it will show “Message unavailable”."],
            run: () => room.remove(m.id),
          }),
      })
    : [];

  const statusText = room.reconnecting ? "Reconnecting…" : "Messages disappear after 24 hours";
  const empty = room.status === "ready" && rows.length === 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-app">
      <header className="shrink-0 border-b border-line bg-surface pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-1 px-2 md:px-4">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Back"
            onClick={back}
            className="text-ink md:hidden"
          >
            <ChevronLeftIcon />
          </Button>
          <div className="min-w-0 flex-1 py-2 pl-1 md:pl-0">
            <h1 className="h-6 truncate text-lg leading-[1.3] font-semibold text-ink">
              {room.meta ? (
                isStaff ? (
                  <button
                    type="button"
                    aria-label={`${room.meta.programName}. Change room`}
                    onClick={() => setPickingRoom(true)}
                    className={`-mx-1 inline-flex max-w-full items-center gap-1 rounded-control px-1 hover:bg-tint ${focusRing}`}
                  >
                    <span className="truncate">{room.meta.programName}</span>
                    <ChevronDownIcon
                      aria-hidden="true"
                      className="size-[18px] shrink-0 text-soft"
                    />
                  </button>
                ) : (
                  room.meta.programName
                )
              ) : room.status === "loading" ? (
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
              {room.status === "no_room" ? "No program yet" : statusText}
            </p>
          </div>
        </div>
      </header>

      {room.status === "loading" ? (
        <MessagesSkeleton />
      ) : room.status === "error" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl p-4">
            <ErrorBlock
              title="The chat didn't load"
              message="Check your connection and try again."
              onRetry={room.reload}
            />
          </div>
        </div>
      ) : room.status === "no_room" ? (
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
            description="Be the first. Say hi to your program."
          />
        </div>
      ) : (
        <MessageList
          rows={rows}
          hasOlder={room.hasOlder}
          loadingOlder={room.loadingOlder}
          onLoadOlder={() => void room.loadOlder()}
          bubble={{
            me: username,
            canJump: (id) => loadedIds.has(id),
            onReact: room.react,
            onActions: (m) => {
              setActionsFor(m);
              setActionsOpen(true);
            },
            onRetry: (id) => void room.retry(id),
            onDiscard: room.discard,
          }}
        />
      )}

      {room.status === "no_room" ? null : (
        <Composer
          me={username}
          people={items}
          muted={room.mute}
          replyTo={replyTo}
          onCancelReply={() => setReplyId(null)}
          onSend={(body, replyToId) => void room.send(body, replyToId)}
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
        onReact={(reaction) => actionsFor && room.react(actionsFor.id, reaction)}
        onClose={() => setActionsOpen(false)}
        onClosed={() => {
          if (!focusAfterClose) return;
          setFocusAfterClose(false);
          composerApi.current?.focus();
        }}
      />
      <RoomPickerSheet
        open={pickingRoom}
        current={room.meta?.programCode ?? null}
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
