import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { ExternalLinkIcon, FlagIcon, LockKeyholeIcon, PackageCheckIcon } from "lucide-react";
import { useState } from "react";
import { DeliveredFiles } from "@/components/resources/DeliveredFiles";
import { ReportSheet } from "@/components/post/ReportSheet";
import { StatusNote } from "@/components/post/StatusNote";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBlock } from "@/components/ui/error-block";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, errorMessage } from "@/lib/api";
import { timeAgo } from "@/lib/inbox";
import { meQuery } from "@/lib/queries";
import {
  fileKeepNotice,
  linkHost,
  safeLink,
  shareBadge,
  shareContentLine,
  shareDetailQuery,
  useMarkShareReceived,
  useWithdrawShare,
} from "@/lib/resources";
import { toast } from "@/lib/toast";
import { useConfirm } from "@/lib/useConfirm";
import type { ResourceShareView } from "../../shared/schemas/resources";

export const Route = createFileRoute("/resources/shares/$shareId")({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: ShareDetailScreen,
});

const panel = "overflow-hidden rounded-panel bg-surface md:rounded-[24px]";

// The same route serves both sides of a share. The API decides whether the current session is the
// sender or a recipient and returns only that person's view; the screen then exposes only actions
// valid for that side (recipient receipt/report, or sender withdrawal).
/** What a recipient is told when a share can't be used any more. Null while it can. */
function unavailableLine(share: ResourceShareView): string | null {
  if (share.state === "removed") return "A moderator removed this share.";
  if (share.state === "withdrawn") return "The sender withdrew this share.";
  if (share.state === "expired") return "The files have expired and were deleted.";
  return null;
}

function ShareDetailScreen() {
  const raw = Route.useParams().shareId;
  const id = /^\d+$/.test(raw) ? Number(raw) : 0;
  const detail = useQuery({ ...shareDetailQuery(id), enabled: id > 0 });
  const gone = id === 0 || (detail.error instanceof ApiError && detail.error.status === 404);

  return (
    <div className="max-w-2xl space-y-5">
      <h1 className="text-[28px] leading-[1.15] font-bold tracking-[-0.01em] text-ink md:text-[32px]">
        {detail.data?.mine ? "You shared" : "Shared with you"}
      </h1>
      {gone ? (
        <div className={panel}>
          <EmptyState
            icon={LockKeyholeIcon}
            title="This share isn't available."
            description="It may have been removed, or it was never shared with you."
            action={
              <Link to="/inbox" className={buttonVariants({ variant: "outline", size: "sm" })}>
                Back to inbox
              </Link>
            }
          />
        </div>
      ) : detail.isPending ? (
        <div role="status" aria-label="Loading the share" className={`${panel} grid gap-3 p-4`}>
          <Skeleton className="h-5 w-2/5" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : detail.isError ? (
        <ErrorBlock
          title="The share didn't load"
          message={errorMessage(detail.error)}
          onRetry={() => void detail.refetch()}
          retrying={detail.isRefetching}
        />
      ) : (
        <ShareBody share={detail.data} now={detail.dataUpdatedAt} />
      )}
    </div>
  );
}

function ShareBody({ share, now }: { share: ResourceShareView; now: number }) {
  const markReceived = useMarkShareReceived();
  const withdraw = useWithdrawShare();
  const { ask, element } = useConfirm();
  const [reporting, setReporting] = useState(false);
  const badge = shareBadge(share);
  const href = share.url ? safeLink(share.url) : null;
  const usable = share.state === "active" && share.status === "published";
  const blocked = unavailableLine(share);

  return (
    <>
      <section aria-label="The share" className={`${panel} grid gap-3 px-4 py-4`}>
        <div className="flex items-start justify-between gap-3">
          <span className="grid min-w-0 gap-0.5">
            <span className="truncate text-[15px] font-semibold text-ink">
              {share.mine
                ? `To ${share.recipientCount ?? 0} student${share.recipientCount === 1 ? "" : "s"}`
                : `From ${share.sender}`}
            </span>
            <span className="text-[13px] leading-[1.3] text-soft">{shareContentLine(share)}</span>
          </span>
          <span className="grid shrink-0 justify-items-end gap-1.5">
            <time
              dateTime={new Date(share.createdAt).toISOString()}
              className="text-xs text-faint tabular-nums"
            >
              {timeAgo(share.createdAt, now)}
            </time>
            {badge ? <Badge variant={badge.soft ? "soft" : "outline"}>{badge.label}</Badge> : null}
          </span>
        </div>
        {share.note ? (
          <p className="text-[15px] leading-[1.4] break-words text-ink">{share.note}</p>
        ) : null}
        {share.mine ? <StatusNote status={share.status} what="share" /> : null}
        {blocked && !share.mine ? (
          <p className="text-[13px] leading-[1.4] text-soft">{blocked}</p>
        ) : null}
        <DeliveredFiles files={share.files} canDownload={usable} />
        <div className="flex flex-wrap items-center gap-2">
          {href && usable && share.url ? (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <ExternalLinkIcon aria-hidden />
              Open on {linkHost(share.url)}
            </a>
          ) : null}
          {!share.mine && share.receivedAt !== null ? (
            <Badge variant="soft">
              <PackageCheckIcon aria-hidden />
              Received
            </Badge>
          ) : !share.mine && usable ? (
            <Button
              size="sm"
              variant="secondary"
              loading={markReceived.isPending}
              onClick={() =>
                markReceived.mutate(share.id, {
                  onSuccess: () => toast.success("Marked received. Thanks!"),
                  onError: (err) => toast.error(errorMessage(err)),
                })
              }
            >
              Mark received
            </Button>
          ) : null}
          {share.mine && share.state !== "withdrawn" && share.state !== "removed" ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                ask({
                  title: "Withdraw this share",
                  confirmLabel: "Withdraw",
                  destructive: true,
                  lead: "Students can't open it any more, and its files are deleted.",
                  facts: [
                    { label: "Sent to", value: String(share.recipientCount ?? 0) },
                    { label: "Received by", value: String(share.receivedCount ?? 0) },
                  ],
                  effects: ["Anyone who already downloaded a file keeps their copy."],
                  run: async () => {
                    await withdraw.mutateAsync(share.id);
                    toast.success("Share withdrawn");
                  },
                })
              }
            >
              Withdraw
            </Button>
          ) : null}
        </div>
      </section>
      <p className="flex items-start gap-2 text-[13px] leading-[1.4] text-soft">
        <LockKeyholeIcon
          aria-hidden
          strokeWidth={1.75}
          className="mt-px size-[18px] shrink-0 text-faint"
        />
        {share.mine
          ? `Each student has their own copy of this in their inbox. ${fileKeepNotice()}`
          : `Only you and the sender can see this; you can't see who else got it. ${fileKeepNotice()}`}
      </p>
      {!share.mine && share.state !== "removed" ? (
        <Button variant="ghost" size="sm" onClick={() => setReporting(true)}>
          <FlagIcon aria-hidden strokeWidth={1.75} />
          Report this share
        </Button>
      ) : null}
      <ReportSheet
        target={reporting ? { type: "resource_share", id: share.id } : null}
        what="share"
        onClose={() => setReporting(false)}
      />
      {element}
    </>
  );
}
