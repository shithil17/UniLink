import { createFileRoute, Outlet, redirect, useRouterState } from "@tanstack/react-router";
import { ChatList } from "@/components/chat/ChatList";
import { parseChatLocation } from "@/lib/chatRoute";
import { meQuery } from "@/lib/queries";

export const Route = createFileRoute("/chat")({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: ChatLayout,
});

/**
 * The list and the open room. On phones and up to `md` they are separate screens: the list at `/chat`,
 * a room (which fills the screen) at its own address. From `lg` the list stays mounted on the left,
 * hairline separated, with the room or a quiet "pick a chat" pane beside it. The list is never
 * unmounted while a room is open, so its poll and scroll stay.
 */
function ChatLayout() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const inRoom = parseChatLocation(pathname, undefined)?.kind === "room";
  return (
    <div className={`lg:flex lg:h-full lg:min-h-0 ${inRoom ? "h-full" : ""}`}>
      <div className={inRoom ? "hidden lg:contents" : "mx-auto max-w-2xl lg:contents"}>
        <ChatList />
      </div>
      <div className={`min-w-0 lg:flex-1 ${inRoom ? "h-full" : "hidden lg:block lg:h-full"}`}>
        <Outlet />
      </div>
    </div>
  );
}
