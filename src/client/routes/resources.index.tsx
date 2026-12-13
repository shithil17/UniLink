import { useInfiniteQuery, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { BookOpenCheckIcon, HandHelpingIcon, InfoIcon, PlusIcon, SendIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { HelpableList } from "@/components/resources/HelpableList";
import { MyRequestPanel } from "@/components/resources/MyRequestPanel";
import { ReportSheet, type ReportTarget } from "@/components/post/ReportSheet";
import { SharedPanel } from "@/components/resources/SharedPanel";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBlock } from "@/components/ui/error-block";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton, SkeletonRows } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { errorMessage } from "@/lib/api";
import { meQuery } from "@/lib/queries";
import {
  acceptLinkConfirm,
  fileKeepNotice,
  helpableRequestsQuery,
  myRequestsQuery,
  purgeNotice,
  useDecideLink,
  useMarkSubmissionReceived,
} from "@/lib/resources";
import { toast } from "@/lib/toast";
import { useConfirm } from "@/lib/useConfirm";
import type { HelpableResourceRequestList } from "../../shared/schemas/resources";

type Tab = "help" | "mine" | "shared";

// Materials now brings three connected jobs into one place: find requests to answer, manage one's
// own requests, and review direct shares. It reuses the current tab URL so notifications can open the
// right activity and browser back/forward still behaves as expected.
export const Route = createFileRoute("/resources/")({
  validateSearch: z.object({ tab: z.enum(["help", "mine", "shared"]).optional() }),
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: Materials,
});

const panel = "overflow-hidden rounded-panel bg-surface md:rounded-[24px]";

function Materials() {
  const { tab = "mine" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const helpable = useQuery(helpableRequestsQuery);
  // Only requests the student has not answered yet count as waiting.
  const waiting = helpable.data?.items.filter((r) => r.myLinks === 0).length ?? 0;
  const setTab = (next: Tab) =>
    void navigate({
      search: (previous) => ({ ...previous, tab: next === "mine" ? undefined : next }),
      replace: true,
    });

  return (
    <div className="max-w-2xl space-y-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[28px] leading-[1.15] font-bold tracking-[-0.01em] text-ink md:text-[32px]">
            Materials
          </h1>
          <p className="mt-1 text-soft">
            Ask for notes, send them to someone who asked, or share them with classmates.
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2 sm:flex-row">
          <Link to="/resources/new" className={buttonVariants({ size: "sm" })}>
            <PlusIcon aria-hidden strokeWidth={1.75} />
            New request
          </Link>
          <Link
            to="/resources/share"
            className={buttonVariants({ size: "sm", variant: "secondary" })}
          >
            <SendIcon aria-hidden strokeWidth={1.75} />
            Share
          </Link>
        </div>
      </header>

      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
        <TabsList aria-label="Materials view" className="w-full sm:w-[26rem]">
          <TabsTrigger value="help">
            Help others
            {waiting > 0 ? (
              <Badge variant="count">
                <span aria-hidden>{waiting}</span>
                <span className="sr-only">{waiting} waiting</span>
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="mine">My requests</TabsTrigger>
          <TabsTrigger value="shared">Shared</TabsTrigger>
        </TabsList>
      </Tabs>

      {tab === "help" ? (
        <HelpOthers query={helpable} />
      ) : tab === "shared" ? (
        <SharedPanel />
      ) : (
        <MyRequests />
      )}
    </div>
  );
}

function HelpOthers({ query }: { query: UseQueryResult<HelpableResourceRequestList> }) {
  if (query.isPending) {
    return <SkeletonRows rows={3} label="Loading requests you can help with" />;
  }
  if (query.isError) {
    return (
      <ErrorBlock
        title="Requests didn't load"
        message={errorMessage(query.error)}
        onRetry={() => void query.refetch()}
        retrying={query.isRefetching}
      />
    );
  }
  if (query.data.items.length === 0) {
    return (
      <div className={panel}>
        <EmptyState
          icon={BookOpenCheckIcon}
          title="Nothing to help with right now."
          description="Requests for courses you've recorded show up here."
        />
      </div>
    );
  }
  return <HelpableList items={query.data.items} now={query.dataUpdatedAt} />;
}

function MyRequests() {
  const list = useInfiniteQuery(myRequestsQuery);
  const accept = useDecideLink("accept");
  const reject = useDecideLink("reject");
  const markReceived = useMarkSubmissionReceived();
  const { ask, element } = useConfirm();
  const [report, setReport] = useState<ReportTarget | null>(null);

  const requests = list.data?.pages.flatMap((p) => p.items) ?? [];
  const now = list.dataUpdatedAt;
  const notice = purgeNotice();
  // One shared busy state prevents overlapping accept/reject/receipt actions from presenting stale
  // request state while TanStack Query refreshes the associated history.
  const busy = accept.isPending || reject.isPending || markReceived.isPending;

  return (
    <div className="space-y-5">
      <p className="flex items-start gap-2 text-[13px] leading-[1.4] text-soft">
        <InfoIcon
          aria-hidden
          strokeWidth={1.75}
          className="mt-px size-[18px] shrink-0 text-faint"
        />
        <span>
          {notice.open} {notice.fulfilled} {fileKeepNotice()}
        </span>
      </p>

      {list.isPending ? (
        <div role="status" aria-label="Loading your requests" className={`${panel} grid gap-3 p-4`}>
          <Skeleton className="h-5 w-2/5" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      ) : list.isError ? (
        <ErrorBlock
          title="Your requests didn't load"
          message={errorMessage(list.error)}
          onRetry={() => void list.refetch()}
          retrying={list.isRefetching}
        />
      ) : requests.length === 0 ? (
        <div className={panel}>
          <EmptyState
            icon={HandHelpingIcon}
            title="No requests yet."
            description="Ask for a course's notes and students who took it are told."
            action={
              <Link to="/resources/new" className={buttonVariants({ size: "sm" })}>
                New request
              </Link>
            }
          />
        </div>
      ) : (
        <>
          <div className="space-y-3">
            {requests.map((r) => (
              <MyRequestPanel
                key={r.id}
                request={r}
                now={now}
                busy={busy}
                onReport={setReport}
                onAccept={(link) =>
                  ask(
                    acceptLinkConfirm(link.uploader, async () => {
                      await accept.mutateAsync(link.id);
                      toast.success("Link accepted. Thanks for closing the loop.");
                    }),
                  )
                }
                onReject={(link) =>
                  reject.mutate(link.id, {
                    onSuccess: () => toast.success("Turned down"),
                    onError: (err) => toast.error(errorMessage(err)),
                  })
                }
                onReceived={(link) =>
                  markReceived.mutate(link.id, {
                    onSuccess: () =>
                      toast.success(
                        "Marked received. The sender is told, and the files are deleted soon.",
                      ),
                    onError: (err) => toast.error(errorMessage(err)),
                  })
                }
              />
            ))}
          </div>
          {list.hasNextPage ? (
            <Button
              variant="outline"
              className="w-full"
              loading={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Show older
            </Button>
          ) : null}
        </>
      )}
      {element}
      <ReportSheet
        target={report}
        what={report?.type === "resource_submission" ? "link or files" : "request"}
        onClose={() => setReport(null)}
      />
    </div>
  );
}
