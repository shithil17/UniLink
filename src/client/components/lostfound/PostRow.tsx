import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, PackageSearchIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { focusRing } from "@/components/ui/focus";
import { press } from "@/components/ui/press";
import { CATEGORY_LABELS, formatDay, TYPE_LABELS } from "@/lib/lostFound";
import { photoUrl } from "@/lib/photoForm";
import type { LostFoundSummary } from "../../../shared/schemas/lostFound";

/** The 64px cover: the post's first photo, or a plain mark when it has none. The box is fixed so rows never shift as images load. */
export function Cover({ cover }: { cover: LostFoundSummary["cover"] }) {
  return (
    <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-row bg-tint text-faint">
      {cover ? (
        <img
          src={photoUrl(cover.key)}
          alt=""
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
        />
      ) : (
        <PackageSearchIcon aria-hidden strokeWidth={1.75} className="size-6" />
      )}
    </span>
  );
}

/**
 * One post in a list: cover, title, category and place, date. The word Lost or Found is printed, not
 * only colored. `children` adds a trailing line (the owner's state on My posts).
 */
export function PostRow({
  post,
  children,
}: {
  post: LostFoundSummary;
  children?: React.ReactNode;
}) {
  return (
    <li className="border-t border-line first:border-t-0">
      <Link
        to="/lostfound/$postId"
        params={{ postId: String(post.id) }}
        className={`flex min-h-20 items-center gap-3 px-4 py-3 outline-none hover:bg-tint active:bg-tint ${focusRing} focus-visible:-outline-offset-2 ${press}`}
      >
        <Cover cover={post.cover} />
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex items-center gap-2">
            <Badge variant={post.type === "lost" ? "outline" : "soft"}>
              {TYPE_LABELS[post.type]}
            </Badge>
            <span className="min-w-0 truncate text-[13px] leading-[1.3] text-soft">
              {CATEGORY_LABELS[post.category]}
            </span>
          </span>
          <span className="truncate text-[15px] leading-[1.3] font-medium text-ink">
            {post.title}
          </span>
          <span className="truncate text-[13px] leading-[1.3] text-soft">
            {post.place} · {formatDay(post.date)}
          </span>
          {children}
        </span>
        <ChevronRightIcon aria-hidden strokeWidth={1.75} className="size-5 shrink-0 text-faint" />
      </Link>
    </li>
  );
}
