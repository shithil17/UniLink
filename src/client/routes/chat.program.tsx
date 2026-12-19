import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ChatScreen } from "@/components/chat/ChatScreen";

export const Route = createFileRoute("/chat/program")({
  // `program` is a mod or admin's chosen room; the server ignores it for a student.
  // The router reads `?program=54` as a number, so coerce it back to the code string.
  validateSearch: z.object({ program: z.coerce.string().max(8).optional() }),
  component: ProgramChat,
});

function ProgramChat() {
  const { program } = Route.useSearch();
  // A different room starts from scratch: the screen remounts.
  return <ChatScreen key={program ?? "own"} room={{ kind: "program", program }} />;
}
