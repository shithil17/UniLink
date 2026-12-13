import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { ChatScreen } from "@/components/chat/ChatScreen";
import { meQuery } from "@/lib/queries";

export const Route = createFileRoute("/chat")({
  // `program` is a mod or admin's chosen room; the server ignores it for a student.
  // The router reads `?program=54` as a number, so coerce it back to the code string.
  validateSearch: z.object({ program: z.coerce.string().max(8).optional() }),
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: Chat,
});

function Chat() {
  const { program } = Route.useSearch();
  // A different room starts from scratch: the screen remounts.
  return <ChatScreen key={program ?? "own"} program={program} />;
}
