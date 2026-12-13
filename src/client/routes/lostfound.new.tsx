import { createFileRoute, redirect } from "@tanstack/react-router";
import { LostFoundForm } from "@/components/lostfound/LostFoundForm";
import { meQuery } from "@/lib/queries";

export const Route = createFileRoute("/lostfound/new")({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: NewPost,
});

function NewPost() {
  const navigate = Route.useNavigate();
  return (
    <div className="max-w-2xl space-y-5">
      <header>
        <h1 className="text-[28px] leading-[1.15] font-bold tracking-[-0.01em] text-ink md:text-[32px]">
          New post
        </h1>
        <p className="mt-1 text-soft">Tell students what you lost or found.</p>
      </header>
      <div className="rounded-panel bg-surface p-4 md:rounded-[24px] md:p-5">
        <LostFoundForm
          onSaved={(post) =>
            void navigate({ to: "/lostfound/$postId", params: { postId: String(post.id) } })
          }
          onCancel={() => void navigate({ to: "/lostfound" })}
        />
      </div>
    </div>
  );
}
