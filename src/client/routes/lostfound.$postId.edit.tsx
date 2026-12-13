import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate, redirect } from "@tanstack/react-router";
import { LostFoundForm } from "@/components/lostfound/LostFoundForm";
import { ErrorBlock } from "@/components/ui/error-block";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { detailQuery, formPhotos, isOpenPost } from "@/lib/lostFound";
import { meQuery } from "@/lib/queries";

export const Route = createFileRoute("/lostfound/$postId/edit")({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: EditPost,
});

function EditPost() {
  const raw = Route.useParams().postId;
  const id = /^\d+$/.test(raw) ? Number(raw) : 0;
  const navigate = Route.useNavigate();
  const detail = useQuery({ ...detailQuery(id), enabled: id > 0 });
  const back = () => void navigate({ to: "/lostfound/$postId", params: { postId: String(id) } });
  const post = detail.data;

  return (
    <div className="max-w-2xl space-y-5">
      <header>
        <h1 className="text-[28px] leading-[1.15] font-bold tracking-[-0.01em] text-ink md:text-[32px]">
          Edit post
        </h1>
        <p className="mt-1 text-soft">A change to the text or photos is checked again.</p>
      </header>
      {id === 0 ? (
        <Navigate to="/lostfound" replace />
      ) : detail.isError ? (
        <ErrorBlock
          title="The post didn't load"
          message={errorMessage(detail.error)}
          onRetry={() => void detail.refetch()}
          retrying={detail.isRefetching}
        />
      ) : !post ? (
        <div
          role="status"
          aria-label="Loading the post"
          className="grid gap-3 rounded-panel bg-surface p-4"
        >
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : !post.mine ||
        !isOpenPost(post, detail.dataUpdatedAt) ||
        post.status === "pending_review" ? (
        <Navigate to="/lostfound/$postId" params={{ postId: String(id) }} replace />
      ) : (
        <div className="rounded-panel bg-surface p-4 md:rounded-[24px] md:p-5">
          <LostFoundForm
            post={post}
            photos={formPhotos(post.photos)}
            contacts={post.contacts}
            onSaved={back}
            onCancel={back}
          />
        </div>
      )}
    </div>
  );
}
