import {
  useInfiniteQuery,
  type UseInfiniteQueryResult,
  type InfiniteData,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, InfoIcon, InboxIcon, SendIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBlock } from "@/components/ui/error-block";
import { SkeletonRows } from "@/components/ui/skeleton";
import { focusRingInset } from "@/components/ui/focus";
import { errorMessage } from "@/lib/api";
import { timeAgo } from "@/lib/inbox";
import {
  fileKeepNotice,
  receivedSharesQuery,
  sentSharesQuery,
  shareBadge,
  shareContentLine,
  shareKeepNotice,
} from "@/lib/resources";
import type { ResourceShareView } from "../../../shared/schemas/resources";

const panel = "overflow-hidden rounded-panel bg-surface md:rounded-[24px]";

// Each list uses a separate API query because a sender and a recipient have different permissions
// and different response data. Pagination keeps a long-lived inbox-like history small on mobile.
type Page = { items: ResourceShareView[]; nextCursor: string | null };

function ShareRow({ share, now }: { share: ResourceShareView; now: number }) {
  const badge = shareBadge(share);
  const who = share.mine
    ? `To ${share.recipientCount ?? 0} student${share.recipientCount === 1 ? "" : "s"}`
    : `From ${share.sender ?? "a student"}`;
  return (
    <li className="border-t border-line first:border-t-0">
      <Link
        to="/resources/shares/$shareId"
        params={{ shareId: String(share.id) }}
        className={`flex min-h-[60px] items-center gap-3 px-4 py-3 hover:bg-tint ${focusRingInset}`}
      >
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex items-baseline justify-between gap-3">
            <span className="truncate text-[15px] font-medium text-ink">{who}</span>
            <time
              dateTime={new Date(share.createdAt).toISOString()}
              className="shrink-0 text-xs text-faint tabular-nums"
            >
              {timeAgo(share.createdAt, now)}
            </time>
          </span>
          <span className="truncate text-[13px] leading-[1.4] text-soft">
            {shareContentLine(share)}
            {share.note ? ` · ${share.note}` : ""}
          </span>
          {badge ? (
            <span>
              <Badge variant={badge.soft ? "soft" : "outline"}>{badge.label}</Badge>
            </span>
          ) : null}
        </span>
        <ChevronRightIcon aria-hidden strokeWidth={1.75} className="size-5 shrink-0 text-faint" />
      </Link>
    </li>
  );
}

function ShareList({
  title,
  query,
  empty,
}: {
  title: string;
  query: UseInfiniteQueryResult<InfiniteData<Page>>;
  empty: { title: string; description: string; icon: typeof InboxIcon; action?: React.ReactNode };
}) {
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  const headingId = `${title.replace(/\s+/g, "-").toLowerCase()}-title`;
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h2 id={headingId} className="text-lg leading-[1.3] font-semibold text-ink">
        {title}
      </h2>
      {query.isPending ? (
        <SkeletonRows rows={2} label={`Loading ${title.toLowerCase()}`} />
      ) : query.isError ? (
        <ErrorBlock
          title={`${title} didn't load`}
          message={errorMessage(query.error)}
          onRetry={() => void query.refetch()}
          retrying={query.isRefetching}
        />
      ) : items.length === 0 ? (
        <div className={panel}>
          <EmptyState
            icon={empty.icon}
            title={empty.title}
            description={empty.description}
            action={empty.action}
          />
        </div>
      ) : (
        <>
          <ul className={panel}>
            {items.map((s) => (
              <ShareRow key={s.id} share={s} now={query.dataUpdatedAt} />
            ))}
          </ul>
          {query.hasNextPage ? (
            <Button
              variant="outline"
              className="w-full"
              loading={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              Show older
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}

/**
 * The Shared tab of Materials: what classmates shared with you, then what you shared. Each row opens
 * the share. A recipient never sees who else got a share; the sender sees counts only.
 */
export function SharedPanel() {
  const received = useInfiniteQuery(receivedSharesQuery);
  const sent = useInfiniteQuery(sentSharesQuery);
  return (
    <div className="space-y-6">
      <p className="flex items-start gap-2 text-[13px] leading-[1.4] text-soft">
        <InfoIcon
          aria-hidden
          strokeWidth={1.75}
          className="mt-px size-[18px] shrink-0 text-faint"
        />
        <span>
          {fileKeepNotice()} {shareKeepNotice()}
        </span>
      </p>
      <ShareList
        title="Shared with you"
        query={received}
        empty={{
          icon: InboxIcon,
          title: "Nothing shared with you yet.",
          description:
            "When a classmate shares a Drive link or files with you, it shows up here and in your inbox.",
        }}
      />
      <ShareList
        title="You shared"
        query={sent}
        empty={{
          icon: SendIcon,
          title: "You haven't shared anything.",
          description: "Send a Drive link or files straight to classmates or a whole batch.",
          action: (
            <Link to="/resources/share" className={buttonVariants({ size: "sm" })}>
              Share something
            </Link>
          ),
        }}
      />
    </div>
  );
}
