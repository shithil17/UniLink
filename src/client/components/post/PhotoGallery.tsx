import { useState } from "react";
import { focusRing } from "@/components/ui/focus";
import { photoUrl } from "@/lib/photoForm";
import { cn } from "cn";
import type { PostPhoto } from "../../../shared/schemas/photos";

/**
 * The photos of a post on its detail screen: one large view and, with more than one photo, a row of
 * thumbnails to switch between them. The viewer keeps one fixed 4:3 box and fits each photo inside it,
 * so switching never moves the page, and the box exists before the image loads. Renders nothing for a
 * post without photos.
 */
export function PhotoGallery({ photos, label }: { photos: readonly PostPhoto[]; label: string }) {
  const [active, setActive] = useState(0);
  if (photos.length === 0) return null;
  const current = photos[Math.min(active, photos.length - 1)];
  return (
    <section aria-label={`Photos of ${label}`} className="flex flex-col gap-3">
      <div className="aspect-[4/3] overflow-hidden rounded-panel bg-tint">
        <img
          key={current.key}
          src={photoUrl(current.key)}
          width={current.width}
          height={current.height}
          alt={`${label}, photo ${active + 1} of ${photos.length}`}
          decoding="async"
          className="size-full object-contain"
        />
      </div>
      {photos.length > 1 ? (
        <ul className="grid grid-cols-3 gap-3">
          {photos.map((photo, index) => (
            <li key={photo.key} className="min-w-0">
              <button
                type="button"
                aria-label={`Show photo ${index + 1}`}
                aria-pressed={index === active}
                onClick={() => setActive(index)}
                className={cn(
                  "block aspect-square w-full overflow-hidden rounded-row bg-tint",
                  `outline-none ${focusRing}`,
                  index === active ? "inset-ring-2 inset-ring-brand" : "opacity-80",
                )}
              >
                <img
                  src={photoUrl(photo.key)}
                  alt=""
                  loading="lazy"
                  className="size-full object-cover"
                />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
