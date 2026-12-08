import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { ListIcon, PackageSearchIcon, PlusIcon } from "lucide-react";
import { FeedFilters } from "@/components/lostfound/FeedFilters";
import { PostRow, PostRowSkeleton } from "@/components/lostfound/PostRow";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBlock } from "@/components/ui/error-block";
import { SkeletonRows } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import {
  activeFilterCount,
  feedQuery,
  feedSearch,
  LOST_PROPERTY_NOTE,
  type FeedSearch,
} from "@/lib/lostFound";
import { meQuery } from "@/lib/queries";

export const Route = createFileRoute("/lostfound/")({
  validateSearch: feedSearch,
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: LostFoundFeed,
});

const panel = "overflow-hidden rounded-panel bg-surface md:rounded-[24px]";

function LostFoundFeed() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const list = useInfiniteQuery(feedQuery(search));
  const posts = list.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = activeFilterCount(search) > 0 || search.type !== undefined;

  const change = (patch: Partial<FeedSearch>) =>
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  return (
    <div className="max-w-2xl space-y-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[28px] leading-[1.15] font-bold tracking-[-0.01em] text-ink md:text-[32px]">
            Lost and found
          </h1>
          <p className="mt-1 text-soft">Post what you lost or found, and reach each other.</p>
        </div>
        <Link to="/lostfound/new" className={buttonVariants({ size: "sm", className: "shrink-0" })}>
          <PlusIcon aria-hidden strokeWidth={1.75} />
          New post
        </Link>
      </header>

      <FeedFilters search={search} onChange={change} />

      {list.isPending ? (
        <SkeletonRows rows={4} row={<PostRowSkeleton />} label="Loading posts" />
      ) : list.isError ? (
        <ErrorBlock
          title="Posts didn't load"
          message={errorMessage(list.error)}
          onRetry={() => void list.refetch()}
          retrying={list.isRefetching}
        />
      ) : posts.length === 0 ? (
        <div className={panel}>
          <EmptyState
            icon={PackageSearchIcon}
            title={filtered ? "Nothing matches." : "Nothing posted yet."}
            description={
              filtered
                ? "Try fewer filters or another keyword."
                : "New lost and found posts show up here."
            }
          />
        </div>
      ) : (
        <>
          <ul className={`${panel} ${list.isPlaceholderData ? "opacity-60" : ""}`}>
            {posts.map((post) => (
              <PostRow key={post.id} post={post} />
            ))}
          </ul>
          {list.hasNextPage ? (
            <Button
              variant="outline"
              className="w-full"
              loading={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Show more
            </Button>
          ) : null}
        </>
      )}

      <Link
        to="/lostfound/mine"
        className={buttonVariants({ variant: "outline", className: "w-full" })}
      >
        <ListIcon aria-hidden strokeWidth={1.75} />
        My posts
      </Link>
      <p className="text-[13px] leading-[1.4] text-soft">{LOST_PROPERTY_NOTE}</p>
    </div>
  );
}
