import { useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { HelpView, type ContactState } from "@/components/help/HelpView";
import { helpSections } from "@/lib/helpContent";
import { helpContactQuery, meQuery } from "@/lib/queries";

export const Route = createFileRoute("/help")({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: Help,
});

function Help() {
  const contactQuery = useQuery(helpContactQuery);
  const contact: ContactState = contactQuery.isError
    ? {
        kind: "error",
        onRetry: () => void contactQuery.refetch(),
        retrying: contactQuery.isFetching,
      }
    : contactQuery.data
      ? { kind: "ready", email: contactQuery.data.email }
      : { kind: "loading" };
  return <HelpView sections={helpSections} contact={contact} />;
}
