import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { ChatScreen } from "@/components/chat/ChatScreen";
import { canonicalCourseCode } from "@/lib/chatRoute";

export const Route = createFileRoute("/chat/course/$code")({
  // `message` is a message to open at, from a mention or reply notification. Anything that is not a
  // message id is dropped, so a mangled link opens the room.
  validateSearch: z.object({ message: z.number().int().positive().optional().catch(undefined) }),
  // `/chat/course/cse225L` opens the CSE225 room, at its own address.
  beforeLoad: ({ params, search }) => {
    const code = canonicalCourseCode(params.code);
    if (code !== null && code !== params.code) {
      throw redirect({ to: "/chat/course/$code", params: { code }, search, replace: true });
    }
  },
  component: CourseChat,
});

function CourseChat() {
  const { code } = Route.useParams();
  const { message } = Route.useSearch();
  return <ChatScreen key={code} room={{ kind: "course", code }} focusMessage={message} />;
}
