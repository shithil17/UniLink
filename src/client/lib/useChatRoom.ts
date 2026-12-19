import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { z } from "zod";
import {
  chatPage,
  chatReactResult,
  chatSendResult,
  CHAT_PAGE_MAX_SIZE,
  CHAT_RESYNC_MAX_PAGES,
  messagePreview,
  type ChatAttachment,
  type ChatEvent,
  type ChatMuteState,
  type ChatRoomRef,
  type ChatReactionKey,
} from "../../shared/schemas/chat";
import { ApiError, apiDelete, apiGet, apiPost, apiPut, errorMessage, queryString } from "./api";
import {
  chatReducer,
  createFetchOrder,
  emptyChat,
  nextExpiry,
  walkResync,
  type ChatState,
} from "./chatCache";
import { releasePreviews } from "./chatFiles";
import { createReactions } from "./chatReact";
import { roomId, type ChatRoomSel } from "./chatRoute";
import { classifySendFailure, newClientId } from "./chatSend";
import { CHAT_RECONNECTING_DELAY_MS, createChatSocket, type ChatSocket } from "./chatSocket";
import { meQuery } from "./queries";
import { toast } from "./toast";

/** `no_room`: a staff account with no program, who picks a room. `no_access`: a course room the person is not in (404). */
export type ChatRoomStatus = "loading" | "ready" | "error" | "no_room" | "no_access";

type Meta = ChatRoomRef | null;

const okResult = z.object({ ok: z.boolean() });

// A timer longer than this fires at once; a message's 24 hours is far below it.
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The room as the API names it: `?course=` for a course room, `?program=` for a mod's chosen program. */
const roomParams = (room: ChatRoomSel) =>
  room.kind === "course" ? { course: room.code } : { program: room.program };

function socketUrl(room: ChatRoomSel) {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}/api/chat/socket${queryString(roomParams(room))}`;
}

/**
 * Everything a room needs: the loaded messages, the live socket, the resync after every open and on
 * return to the foreground, older pages, sending with its pending bubbles, deleting, the mute and
 * the dropping of expired messages. The rules live in `chatCache`, `chatSocket` and `chatSend`; this
 * wires them to React, the network and the clock.
 */
export function useChatRoom({
  room,
  restore,
}: {
  /** The room to open. A program room's `program` is a mod or admin's chosen room; a student's always comes from the server. */
  room: ChatRoomSel;
  /** Gives a refused message back to the composer: its text, its reply, and the uploads it carried (they are still stored). */
  restore: (body: string, replyToId: number | null, attachments: ChatAttachment[]) => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [state, dispatch] = useReducer(chatReducer, emptyChat);
  const stateRef = useRef<ChatState>(state);
  const restoreRef = useRef(restore);
  // Kept in step after each render, so callbacks read the latest without being recreated.
  useEffect(() => {
    stateRef.current = state;
    restoreRef.current = restore;
  });

  // The local copies of photos sent from this room are freed when it closes.
  useEffect(() => releasePreviews, []);

  const [status, setStatus] = useState<ChatRoomStatus>("loading");
  const [meta, setMeta] = useState<Meta>(null);
  const [mute, setMute] = useState<ChatMuteState | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [down, setDown] = useState(true);
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Events that arrive while a fetch is in flight, per fetch, so each one can be replayed over its snapshot.
  const buffers = useRef(new Set<ChatEvent[]>());
  const socketRef = useRef<ChatSocket | null>(null);
  const loadedOnce = useRef(false);
  const olderBusy = useRef(false);
  // Resyncs can overlap. One that started earlier must not be applied after a later one was.
  const resyncOrder = useRef(createFetchOrder());

  // The room's identity as a string, so the callbacks below do not change on every render.
  const key = roomId(room);
  const roomRef = useRef(room);
  useEffect(() => {
    roomRef.current = room;
  });
  const listPath = useCallback(
    (cursor?: string, limit?: number) =>
      `/api/chat/messages${queryString({ ...roomParams(roomRef.current), cursor, limit: limit?.toString() })}` as const,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );

  /** A lost session goes the way the rest of the app handles it: look at who is signed in now. */
  const lostSession = useCallback(async () => {
    const user = await queryClient.fetchQuery({ ...meQuery, staleTime: 0 }).catch(() => null);
    if (user === null) {
      queryClient.setQueryData(meQuery.queryKey, null);
      await navigate({ to: "/login" });
    } else if (user.mustChangePassword) {
      await navigate({ to: "/change-password" });
    } else {
      await navigate({ to: "/" });
    }
  }, [navigate, queryClient]);

  /**
   * Refetches the latest page, walks back over older pages until every row held is re-confirmed, and
   * merges the lot in one step. Throws on failure, with nothing applied.
   */
  const resync = useCallback(async () => {
    const buffer: ChatEvent[] = [];
    buffers.current.add(buffer);
    const seq = resyncOrder.current.start();
    try {
      const page = await apiGet(listPath(), chatPage);
      const walked = await walkResync(
        stateRef.current,
        page,
        (cursor) => apiGet(listPath(cursor, CHAT_PAGE_MAX_SIZE), chatPage),
        CHAT_RESYNC_MAX_PAGES,
      );
      if (!resyncOrder.current.accept(seq)) return;
      dispatch({ type: "resync", page: { ...page, ...walked }, buffered: buffer });
      setMeta(page.room);
      setMute(page.muted);
      setStatus("ready");
      loadedOnce.current = true;
    } finally {
      buffers.current.delete(buffer);
    }
  }, [listPath]);

  const handleFetchError = useCallback(
    (err: unknown): "lost" | "no_room" | "other" => {
      if (err instanceof ApiError && err.status === 400 && err.code === "no_room") {
        setStatus("no_room");
        return "no_room";
      }
      // 404: not in this course room (never was, or the course left the routine). Settled, so the
      // socket is torn down and nothing reconnects.
      if (err instanceof ApiError && err.status === 404) {
        setStatus("no_access");
        return "no_room";
      }
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        void lostSession();
        return "lost";
      }
      return "other";
    },
    [lostSession],
  );

  // First load, and again after a retry. A different room remounts the screen (it is keyed on the room).
  useEffect(() => {
    let current = true;
    resync().catch((err: unknown) => {
      if (!current) return;
      if (handleFetchError(err) === "other") setStatus("error");
    });
    return () => {
      current = false;
    };
  }, [attempt, resync, handleFetchError]);

  const noRoom = status === "no_room" || status === "no_access";
  // The live socket: only while this screen is mounted and shown.
  useEffect(() => {
    if (noRoom) return;
    const socket = createChatSocket({
      url: () => socketUrl(roomRef.current),
      onEvent: (event) => {
        dispatch({ type: "event", event });
        for (const buffer of buffers.current) buffer.push(event);
      },
      onOpen: () => {
        resync().catch((err: unknown) => {
          // The room says live but may be missing messages: try the whole connection again.
          if (handleFetchError(err) === "other") socket.reconnect();
        });
      },
      onFailedToOpen: () => {
        // No socket at all (a refused upgrade, or a network that blocks sockets): HTTP still works,
        // and still tells a lost session apart.
        resync().catch(handleFetchError);
      },
      onStatus: (open) => {
        setDown(!open);
        if (open) setSlow(false);
        // Dropping or opening, the contiguous run stops growing until the next resync lands.
        dispatch({ type: "desync" });
      },
      onSessionClosed: async () => {
        try {
          await resync();
          return true;
        } catch (err) {
          return handleFetchError(err) === "other";
        }
      },
    });
    socketRef.current = socket;
    const onVisibility = () => {
      const visible = document.visibilityState !== "hidden";
      socket.setVisible(visible);
      // Back in front: catch up on what was missed, without waiting for the socket to reopen.
      if (visible && loadedOnce.current) resync().catch(handleFetchError);
    };
    // Focus alone only ends a "replaced" pause: the socket is live, so there is nothing to refetch.
    const onFocus = () => socket.setVisible(document.visibilityState !== "hidden");
    socket.setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      socket.destroy();
      socketRef.current = null;
    };
  }, [key, noRoom, resync, handleFetchError]);

  // "Reconnecting..." appears only once the socket has been down for a moment.
  useEffect(() => {
    if (!down) return;
    const id = setTimeout(() => setSlow(true), CHAT_RECONNECTING_DELAY_MS);
    return () => clearTimeout(id);
  }, [down]);

  // Expired messages leave on a timer set for the next expiry, not on a render loop.
  useEffect(() => {
    const next = nextExpiry(state.items);
    if (next === null) return;
    const id = setTimeout(
      () => dispatch({ type: "expire", now: Date.now() }),
      Math.min(MAX_TIMER_MS, Math.max(0, next - Date.now()) + 20),
    );
    return () => clearTimeout(id);
  }, [state.items]);

  // A mute lifts itself when its time is up.
  useEffect(() => {
    if (!mute || mute.until === null) return;
    const id = setTimeout(
      () => setMute(null),
      Math.min(MAX_TIMER_MS, Math.max(0, mute.until - Date.now()) + 20),
    );
    return () => clearTimeout(id);
  }, [mute]);

  /** True when nothing went wrong (a page arrived, or there was nothing to load); false when the page failed. */
  const loadOlder = useCallback(async (): Promise<boolean> => {
    const cursor = stateRef.current.nextCursor;
    if (!cursor || olderBusy.current) return true;
    olderBusy.current = true;
    setLoadingOlder(true);
    const buffer: ChatEvent[] = [];
    buffers.current.add(buffer);
    try {
      const page = await apiGet(listPath(cursor), chatPage);
      dispatch({ type: "older", page, buffered: buffer, cursor });
      return true;
    } catch (err) {
      if (handleFetchError(err) === "other") toast.error("Older messages didn't load. Try again.");
      return false;
    } finally {
      buffers.current.delete(buffer);
      olderBusy.current = false;
      setLoadingOlder(false);
    }
  }, [listPath, handleFetchError]);

  const post = useCallback(
    async (
      clientId: string,
      body: string,
      replyToId: number | null,
      attachments: ChatAttachment[],
    ) => {
      try {
        const result = await apiPost(
          `/api/chat/messages${queryString(roomParams(roomRef.current))}`,
          chatSendResult,
          {
            body,
            clientId,
            ...(replyToId ? { replyToId } : {}),
            ...(attachments.length > 0 ? { fileIds: attachments.map((a) => a.id) } : {}),
          },
        );
        if (result.status === "published") {
          dispatch({ type: "sent", message: result.message });
          // A resync in flight may have read the list before this message existed.
          for (const buffer of buffers.current) {
            buffer.push({ type: "message", message: result.message });
          }
        } else {
          dispatch({ type: "pendingRemove", clientId });
          toast("A moderator will look at your message before it shows up.");
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          // The room closed to them (the course left their routine): nothing to resend.
          dispatch({ type: "pendingRemove", clientId });
          setStatus("no_access");
          return;
        }
        const failure = classifySendFailure(err);
        if (failure.kind === "unsent") {
          dispatch({ type: "pendingStatus", clientId, status: "failed" });
          return;
        }
        dispatch({ type: "pendingRemove", clientId });
        if (err instanceof ApiError && err.code === "files_unavailable") {
          // A file is missing, used or expired: the text comes back, the files do not.
          toast.error(errorMessage(err));
          restoreRef.current(body, replyToId, []);
          return;
        }
        if (failure.kind === "session") {
          void lostSession();
          return;
        }
        if (failure.kind === "gone") {
          // The message is deleted or expired: nothing to fix and resend, so the text is not restored.
          toast.error(failure.message);
          return;
        }
        if (failure.kind === "muted") setMute(failure.mute);
        toast.error(failure.message);
        // The message goes back to the composer to be fixed (the uploads were not used up); the fixed
        // message gets a new client id.
        restoreRef.current(body, replyToId, attachments);
      }
    },
    [lostSession],
  );

  const send = useCallback(
    (body: string, replyToId: number | null, attachments: ChatAttachment[] = []) => {
      const clientId = newClientId();
      const original = replyToId
        ? stateRef.current.items.find((m) => m.id === replyToId)
        : undefined;
      dispatch({
        type: "pendingAdd",
        pending: {
          clientId,
          body,
          replyToId,
          replyTo: replyToId
            ? {
                id: replyToId,
                message: original
                  ? {
                      username: original.username,
                      body: messagePreview(original.body, original.attachments),
                      createdAt: original.createdAt,
                      expiresAt: original.expiresAt,
                    }
                  : null,
              }
            : null,
          attachments,
          createdAt: Date.now(),
          status: "sending",
        },
      });
      return post(clientId, body, replyToId, attachments);
    },
    [post],
  );

  /** Sends an unsent message again with the SAME client id, so a first attempt that did arrive is not posted twice. */
  const retry = useCallback(
    (clientId: string) => {
      const pending = stateRef.current.pending.find((p) => p.clientId === clientId);
      if (!pending || pending.status === "sending") return;
      dispatch({ type: "pendingStatus", clientId, status: "sending" });
      return post(clientId, pending.body, pending.replyToId, pending.attachments);
    },
    [post],
  );

  const discard = useCallback((clientId: string) => {
    dispatch({ type: "pendingRemove", clientId });
  }, []);

  /** The author's delete. Throws when it fails, so the confirm sheet can show it. */
  const remove = useCallback(async (id: number) => {
    try {
      await apiDelete(`/api/chat/messages/${id}`, okResult);
    } catch (err) {
      // Already gone (or never theirs): the screen should not keep showing it either way.
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
    const event: ChatEvent = { type: "removed", id };
    dispatch({ type: "event", event });
    for (const buffer of buffers.current) buffer.push(event);
  }, []);

  // A muted person can see reactions but not change them.
  const muteRef = useRef(mute);
  useEffect(() => {
    muteRef.current = mute;
  });

  const reactions = useRef<ReturnType<typeof createReactions> | null>(null);
  useEffect(() => {
    const drop = (id: number) => {
      const event: ChatEvent = { type: "removed", id };
      dispatch({ type: "event", event });
      for (const buffer of buffers.current) buffer.push(event);
    };
    reactions.current = createReactions({
      mine: (id) => stateRef.current.items.find((m) => m.id === id)?.myReaction,
      move: (id, reaction) => dispatch({ type: "react", id, reaction }),
      put: (id, reaction) =>
        apiPut(`/api/chat/messages/${id}/reaction`, chatReactResult, { reaction }),
      settle: (id, result) => {
        dispatch({ type: "reacted", id, result });
        // A resync in flight may have read the list before this reaction existed.
        for (const buffer of buffers.current) {
          buffer.push({ type: "reactions", id, reactions: result.reactions });
        }
      },
      fail: (id, err) => {
        if (err instanceof ApiError && err.status === 404) {
          // The server says it is gone: drop it, and nothing else.
          drop(id);
          toast.error("That message is gone, so it can't be reacted to.");
          return;
        }
        const failure = classifySendFailure(err);
        if (failure.kind === "session") {
          void lostSession();
          return;
        }
        if (failure.kind === "muted") {
          setMute(failure.mute);
          toast.error(failure.message);
          return;
        }
        toast.error(
          failure.kind === "refused" ? failure.message : "Couldn't save your reaction. Try again.",
        );
      },
    });
  }, [lostSession]);

  /** A tap on a reaction: the same one removes mine, another swaps it. */
  const react = useCallback(
    (id: number, reaction: ChatReactionKey) => {
      if (muteRef.current) {
        toast.error("You're muted in chat, so you can't react right now.");
        return;
      }
      void reactions.current?.tap(id, reaction);
    },
    [reactions],
  );

  return {
    react,
    status,
    meta,
    mute,
    state,
    hasOlder: state.nextCursor !== null,
    loadingOlder,
    reconnecting: down && slow && status === "ready",
    send,
    retry,
    discard,
    remove,
    loadOlder,
    reload: () => {
      setStatus("loading");
      setAttempt((n) => n + 1);
    },
  };
}
