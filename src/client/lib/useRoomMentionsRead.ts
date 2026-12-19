import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import type { ChatMessage } from "../../shared/schemas/chat";
import { apiPost, queryString } from "./api";
import { mentionsUser } from "./chatView";
import { unreadCountQuery } from "./queries";

// ceiling: the server writes a mention's inbox row just after it broadcasts the message, so the open
// room asks for the unread answer again this long after a message that addresses the person arrives,
// instead of waiting for the next poll. Revisit if the badge flickers before it clears.
export const MENTION_REFRESH_MS = 2500;

const readResult = z.object({ updated: z.number().int().nonnegative() });

/**
 * Opening a course room (shown, loaded) reads the person's unread mention or reply row for it, so one
 * stale row never silences the next mention there. The unread answer says when there is one
 * (`mentionRooms`), so the call is made only then, never on a poll or a page. A mention that arrives
 * while the room stays open and shown is read the same way: a message that addresses the person asks
 * for a fresh unread answer shortly, which lists the room, and the effect reads it.
 */
export function useRoomMentionsRead({
  code,
  ready,
  visible,
  username,
  newest,
}: {
  /** The course room's code; null for a program room. */
  code: string | null;
  ready: boolean;
  visible: boolean;
  username: string | null;
  /** The newest loaded message, to notice one that mentions or replies to the person. */
  newest: ChatMessage | undefined;
}) {
  const queryClient = useQueryClient();
  const unread = useQuery({ ...unreadCountQuery, enabled: code !== null });
  const pending = code !== null && (unread.data?.mentionRooms ?? []).includes(code);
  const read = useMutation({
    mutationFn: (room: string) =>
      apiPost(`/api/chat/rooms/read${queryString({ course: room })}`, readResult),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["inbox"] }),
  });
  const { mutate } = read;

  useEffect(() => {
    if (code !== null && pending && ready && visible) mutate(code);
  }, [code, pending, ready, visible, mutate]);

  const mine = username?.toLowerCase() ?? null;
  const addressesMe =
    newest !== undefined &&
    mine !== null &&
    newest.username.toLowerCase() !== mine &&
    (mentionsUser(newest.body, mine) || newest.replyTo?.message?.username.toLowerCase() === mine);
  const newestId = newest?.id;
  useEffect(() => {
    if (code === null || !ready || !visible || !addressesMe) return;
    const id = setTimeout(
      () => void queryClient.invalidateQueries({ queryKey: unreadCountQuery.queryKey }),
      MENTION_REFRESH_MS,
    );
    return () => clearTimeout(id);
    // `newestId` stands for the message that addresses the person.
  }, [code, ready, visible, addressesMe, newestId, queryClient]);
}
