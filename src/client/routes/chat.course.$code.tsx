import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChatScreen } from "@/components/chat/ChatScreen";
import { canonicalCourseCode } from "@/lib/chatRoute";

export const Route = createFileRoute("/chat/course/$code")({
  // `/chat/course/cse225L` opens the CSE225 room, at its own address.
  beforeLoad: ({ params }) => {
    const code = canonicalCourseCode(params.code);
    if (code !== null && code !== params.code) {
      throw redirect({ to: "/chat/course/$code", params: { code }, replace: true });
    }
  },
  component: CourseChat,
});

function CourseChat() {
  const { code } = Route.useParams();
  return <ChatScreen key={code} room={{ kind: "course", code }} />;
}
