import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  CircleCheckIcon,
  LockIcon,
  PackageSearchIcon,
  PencilIcon,
  RefreshCwIcon,
} from "lucide-react";
import { ContactButtons } from "@/components/lostfound/ContactButtons";
import { DeletePostButton } from "@/components/post/DeletePostButton";
import { PhotoGallery } from "@/components/post/PhotoGallery";
import { ReportButton } from "@/components/post/ReportButton";
import { StatusNote } from "@/components/post/StatusNote";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBlock } from "@/components/ui/error-block";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, errorMessage } from "@/lib/api";
import {
  canRenew,
  CATEGORY_LABELS,
  detailQuery,
  expiryNote,
  formatDay,
  isOpenPost,
  LOST_PROPERTY_NOTE,
  RENEWED_ALREADY,
  TYPE_LABELS,
  useAskModerator,
  useRefreshLostFound,
  useRenew,
  useResolve,
} from "@/lib/lostFound";
import { meQuery } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { useConfirm } from "@/lib/useConfirm";
import { rejectReasonMessage } from "../../shared/rejectReasons";
import type { LostFoundDetail } from "../../shared/schemas/lostFound";

export const Route = createFileRoute("/lostfound/$postId/")({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: PostScreen,
});

const panel = "overflow-hidden rounded-panel bg-surface md:rounded-[24px]";

function PostScreen() {
  const raw = Route.useParams().postId;
  const id = /^\d+$/.test(raw) ? Number(raw) : 0;
  const detail = useQuery({ ...detailQuery(id), enabled: id > 0 });
  const gone = id === 0 || (detail.error instanceof ApiError && detail.error.status === 404);

  return (
    <div className="max-w-5xl space-y-4 md:space-y-6">
      <Link
        to="/lostfound"
        className={buttonVariants({ variant: "ghost", size: "sm", className: "-ml-4" })}
      >
        <ArrowLeftIcon aria-hidden strokeWidth={1.75} />
        Lost and found
      </Link>
      {gone ? (
        <div className={panel}>
          <EmptyState
            icon={PackageSearchIcon}
            title="This post isn't available."
            description="It was resolved, it expired or it was removed."
            action={
              <Link to="/lostfound" className={buttonVariants({ variant: "outline", size: "sm" })}>
                Back to the feed
              </Link>
            }
          />
        </div>
      ) : detail.isPending ? (
        <div
          role="status"
          aria-label="Loading the post"
          className="grid gap-4 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] md:gap-8"
        >
          <div className="grid content-start gap-2">
            <div className="px-6 pt-4 pb-8">
              <Skeleton className="aspect-square w-full rounded-panel md:rounded-[24px]" />
            </div>
            <div className="h-11" />
          </div>
          <div className="grid content-start gap-3">
            <Skeleton className="h-6 w-20" />
            <Skeleton className="h-9 w-3/5" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-36 w-full" />
          </div>
        </div>
      ) : detail.isError ? (
        <ErrorBlock
          title="The post didn't load"
          message={errorMessage(detail.error)}
          onRetry={() => void detail.refetch()}
          retrying={detail.isRefetching}
        />
      ) : (
        <PostDetail post={detail.data} now={detail.dataUpdatedAt} />
      )}
    </div>
  );
}

function PostDetail({ post, now }: { post: LostFoundDetail; now: number }) {
  const navigate = Route.useNavigate();
  const refresh = useRefreshLostFound();
  const resolve = useResolve(post.id);
  const renew = useRenew(post.id);
  const ask = useAskModerator(post.id);
  const { ask: confirm, element } = useConfirm();
  const status = post.status ?? "published";
  const open = isOpenPost(post, now);
  const renewals = post.renewals ?? 0;

  const rows: [string, string][] = [
    ["Category", CATEGORY_LABELS[post.category]],
    ["Place", post.place],
    ["Date", formatDay(post.date)],
  ];

  const hasPhotos = post.photos.length > 0;

  return (
    <div
      className={
        hasPhotos
          ? "grid gap-5 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] md:items-start md:gap-8"
          : "grid max-w-2xl gap-5"
      }
    >
      <PhotoGallery photos={post.photos} label={post.title} className="md:sticky md:top-9" />
      <div className="grid min-w-0 gap-5">
        <header className="grid gap-2">
          <div className="flex items-center gap-2">
            <Badge variant={post.type === "lost" ? "outline" : "soft"}>
              {TYPE_LABELS[post.type]}
            </Badge>
            {post.state === "resolved" ? (
              <Badge>
                <CircleCheckIcon aria-hidden />
                Resolved
              </Badge>
            ) : null}
          </div>
          <h1 className="text-[28px] leading-[1.15] font-bold tracking-[-0.01em] break-words text-ink md:text-[32px]">
            {post.title}
          </h1>
        </header>

        {post.mine ? (
          <StatusNote
            status={status}
            what="post"
            reason={post.reviewCategory ? rejectReasonMessage(post.reviewCategory) : null}
            asking={ask.isPending}
            onAskModerator={() =>
              ask.mutate(undefined, {
                onSuccess: () => toast.success("A moderator will take another look."),
                onError: (err) => toast.error(errorMessage(err)),
              })
            }
          />
        ) : null}

        <p className="text-[15px] leading-[1.5] break-words whitespace-pre-line text-ink">
          {post.description}
        </p>

        <dl className={panel}>
          {rows.map(([label, value]) => (
            <div
              key={label}
              className="flex items-baseline justify-between gap-4 border-t border-line px-4 py-3 first:border-t-0"
            >
              <dt className="text-[13px] leading-[1.3] text-soft">{label}</dt>
              <dd className="min-w-0 text-right text-[15px] leading-[1.3] break-words text-ink">
                {value}
              </dd>
            </div>
          ))}
        </dl>

        {post.mine ? (
          <>
            {post.verificationDetail ? (
              <section
                className="grid gap-1 rounded-panel bg-surface px-4 py-3"
                aria-label="Verification detail"
              >
                <h2 className="flex items-center gap-2 text-[13px] leading-[1.3] font-medium text-soft">
                  <LockIcon aria-hidden strokeWidth={1.75} className="size-4" />
                  Verification detail, only you can see this
                </h2>
                <p className="text-[15px] leading-[1.4] break-words text-ink">
                  {post.verificationDetail}
                </p>
              </section>
            ) : null}
            <section
              aria-label="Manage this post"
              className="grid gap-3 rounded-panel bg-surface p-4"
            >
              <p className="text-[13px] leading-[1.4] text-soft">
                {expiryNote(post, now)}{" "}
                {open
                  ? canRenew(renewals)
                    ? "You can renew it once."
                    : "Already renewed once."
                  : ""}
              </p>
              {open ? (
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    className="col-span-2"
                    loading={resolve.isPending}
                    onClick={() =>
                      confirm({
                        title: "Mark as resolved",
                        confirmLabel: "Mark resolved",
                        lead: "Use this once the item is back with its owner.",
                        facts: [],
                        effects: ["The post leaves the feed for everyone else at once."],
                        run: async () => {
                          await resolve.mutateAsync();
                          toast.success("Marked as resolved.");
                        },
                      })
                    }
                  >
                    <CircleCheckIcon aria-hidden strokeWidth={1.75} />
                    Mark resolved
                  </Button>
                  {status === "pending_review" ? (
                    // A moderator is looking at it (the note above says so): an edit would only be refused.
                    <Button variant="outline" size="sm" disabled>
                      <PencilIcon aria-hidden strokeWidth={1.75} />
                      Edit
                    </Button>
                  ) : (
                    <Link
                      to="/lostfound/$postId/edit"
                      params={{ postId: String(post.id) }}
                      className={buttonVariants({ variant: "outline", size: "sm" })}
                    >
                      <PencilIcon aria-hidden strokeWidth={1.75} />
                      Edit
                    </Link>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    aria-disabled={!canRenew(renewals)}
                    loading={renew.isPending}
                    onClick={() => {
                      if (!canRenew(renewals)) {
                        toast.error(RENEWED_ALREADY);
                        return;
                      }
                      renew.mutate(undefined, {
                        onSuccess: () => toast.success("Renewed for another 30 days."),
                        onError: (err) => toast.error(errorMessage(err)),
                      });
                    }}
                  >
                    <RefreshCwIcon aria-hidden strokeWidth={1.75} />
                    Renew
                  </Button>
                </div>
              ) : null}
              <div className="flex justify-end border-t border-line pt-3">
                <DeletePostButton
                  path={`/api/lostfound/${post.id}`}
                  what="post"
                  onDeleted={() => {
                    void refresh();
                    void navigate({ to: "/lostfound/mine" });
                  }}
                />
              </div>
            </section>
          </>
        ) : (
          <>
            <section aria-label="Contact" className="grid gap-3">
              <ContactButtons postId={post.id} />
              <p className="text-[13px] leading-[1.4] text-soft">{LOST_PROPERTY_NOTE}</p>
            </section>
            <ReportButton target={{ type: "lost_found", id: post.id }} what="post" />
          </>
        )}
      </div>
      {element}
    </div>
  );
}
