import { createFileRoute, redirect } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";
import { z } from "zod";
import { EmptyState } from "@/components/ui/empty-state";

export const Route = createFileRoute("/chat/")({
  // Old links to a staff member's picked room were `/chat?program=54`.
  validateSearch: z.object({ program: z.coerce.string().max(8).optional() }),
  beforeLoad: ({ search }) => {
    if (search.program) {
      throw redirect({ to: "/chat/program", search: { program: search.program }, replace: true });
    }
  },
  component: PickAChat,
});

/** The pane beside the list from `lg` when no room is open. Phones never see it: the list is the screen. */
function PickAChat() {
  return (
    <div className="grid h-full place-items-center bg-app">
      <EmptyState
        icon={MessagesSquareIcon}
        title="Pick a chat"
        description="Choose one from the list to read it."
      />
    </div>
  );
}
