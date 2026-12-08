import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { PackageSearchIcon } from "lucide-react";
import { PostRow, PostRowSkeleton } from "@/components/lostfound/PostRow";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBlock } from "@/components/ui/error-block";
import { SkeletonRows } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { mineQuery, postState } from "@/lib/lostFound";
import { meQuery } from "@/lib/queries";
import { timeLeft } from "@/lib/resources";

export const Route = createFileRoute("/lostfound/mine")({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: MyPosts,
});

const panel = "overflow-hidden rounded-panel bg-surface md:rounded-[24px]";

function MyPosts() {
  const list = useInfiniteQuery(mineQuery);
  const posts = list.data?.pages.flatMap((p) => p.items) ?? [];
  const now = list.dataUpdatedAt;

  return (
    <div className="max-w-2xl space-y-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[28px] leading-[1.15] font-bold tracking-[-0.01em] text-ink md:text-[32px]">
            My posts
          </h1>
          <p className="mt-1 text-soft">Your lost and found posts, and where each stands.</p>
        </div>
        <Link
          to="/lostfound"
          className={buttonVariants({ variant: "outline", size: "sm", className: "shrink-0" })}
        >
          Feed
        </Link>
      </header>

      {list.isPending ? (
        <SkeletonRows rows={3} row={<PostRowSkeleton />} label="Loading your posts" />
      ) : list.isError ? (
        <ErrorBlock
          title="Your posts didn't load"
          message={errorMessage(list.error)}
          onRetry={() => void list.refetch()}
          retrying={list.isRefetching}
        />
      ) : posts.length === 0 ? (
        <div className={panel}>
          <EmptyState
            icon={PackageSearchIcon}
            title="No posts yet."
            description="Lost or found something? Post it here."
            action={
              <Link to="/lostfound/new" className={buttonVariants({ size: "sm" })}>
                New post
              </Link>
            }
          />
        </div>
      ) : (
        <>
          <ul className={panel}>
            {posts.map((post) => {
              const state = postState(post, now);
              return (
                <PostRow key={post.id} post={post}>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-[1.3] text-soft">
                    <Badge variant={state.tone === "live" ? "soft" : "outline"}>
                      {state.label}
                    </Badge>
                    {state.tone === "live" ? <span>{timeLeft(post.expiresAt, now)}</span> : null}
                  </span>
                </PostRow>
              );
            })}
          </ul>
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
    </div>
  );
}
