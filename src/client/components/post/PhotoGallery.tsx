import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { focusRing } from "@/components/ui/focus";
import { pressIcon } from "@/components/ui/press";
import { photoUrl } from "@/lib/photoForm";
import { cn } from "cn";
import type { PostPhoto } from "../../../shared/schemas/photos";

/** Horizontal travel, in px, that counts as a swipe in the lightbox. */
const SWIPE_DISTANCE = 48;

const roundButton = `grid size-11 place-items-center rounded-full bg-surface text-ink shadow-float outline-none ${pressIcon} ${focusRing}`;

/**
 * The photos of a post: one viewer with a fixed 4:3 frame that fits each photo inside it (tall and
 * wide photos both show whole, nothing shifts). Phones swipe through the photos (scroll-snap) with
 * a "1 / 3" counter and dots; from `md` hover or focus reveals previous/next arrows, the arrow keys
 * work, and a row of small thumbnails selects. Tapping the photo opens a full-screen lightbox. One
 * photo shows no controls. Renders nothing for a post without photos.
 */
export function PhotoGallery({
  photos,
  label,
  className,
}: {
  photos: readonly PostPhoto[];
  label: string;
  className?: string;
}) {
  const [active, setActive] = useState(0);
  const [lightbox, setLightbox] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const count = photos.length;
  const index = Math.min(active, Math.max(count - 1, 0));

  const go = useCallback(
    (next: number) => {
      const target = ((next % count) + count) % count;
      setActive(target);
      const el = scroller.current;
      if (el && typeof el.scrollTo === "function") {
        el.scrollTo({ left: target * el.clientWidth, behavior: "smooth" });
      }
    },
    [count],
  );

  if (count === 0) return null;
  const many = count > 1;

  return (
    <section
      aria-label={`Photos of ${label}`}
      aria-roledescription="carousel"
      className={cn("grid gap-3", className)}
      onKeyDown={(event) => {
        if (!many || lightbox) return;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          go(index - 1);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          go(index + 1);
        }
      }}
    >
      <div className="group/viewer relative aspect-[4/3] overflow-hidden bg-tint max-md:-mx-4 md:rounded-panel">
        <div
          ref={scroller}
          onScroll={(event) => {
            const el = event.currentTarget;
            if (el.clientWidth > 0) setActive(Math.round(el.scrollLeft / el.clientWidth));
          }}
          className="flex size-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {photos.map((photo, i) => (
            <div
              key={photo.key}
              role="group"
              aria-roledescription="slide"
              aria-label={`${i + 1} of ${count}`}
              className="size-full shrink-0 snap-center snap-always"
            >
              <button
                type="button"
                aria-label={`Open photo ${i + 1} large`}
                onClick={() => {
                  setActive(i);
                  setLightbox(true);
                }}
                className={cn("block size-full cursor-zoom-in outline-none", focusRing)}
              >
                <img
                  src={photoUrl(photo.key)}
                  width={photo.width}
                  height={photo.height}
                  alt={`${label}, photo ${i + 1} of ${count}`}
                  decoding="async"
                  loading={i === 0 ? "eager" : "lazy"}
                  draggable={false}
                  className="size-full object-contain"
                />
              </button>
            </div>
          ))}
        </div>
        {many ? (
          <>
            <span
              aria-hidden
              className="pointer-events-none absolute right-3 bottom-3 rounded-full bg-surface px-2.5 py-1 text-xs leading-none font-semibold text-ink tabular-nums"
            >
              {index + 1} / {count}
            </span>
            <button
              type="button"
              aria-label="Previous photo"
              onClick={() => go(index - 1)}
              className={cn(
                roundButton,
                "absolute top-1/2 left-3 hidden -translate-y-1/2 opacity-0 transition-opacity duration-150 group-focus-within/viewer:opacity-100 group-hover/viewer:opacity-100 focus-visible:opacity-100 md:grid",
              )}
            >
              <ChevronLeftIcon aria-hidden strokeWidth={1.75} className="size-5" />
            </button>
            <button
              type="button"
              aria-label="Next photo"
              onClick={() => go(index + 1)}
              className={cn(
                roundButton,
                "absolute top-1/2 right-3 hidden -translate-y-1/2 opacity-0 transition-opacity duration-150 group-focus-within/viewer:opacity-100 group-hover/viewer:opacity-100 focus-visible:opacity-100 md:grid",
              )}
            >
              <ChevronRightIcon aria-hidden strokeWidth={1.75} className="size-5" />
            </button>
          </>
        ) : null}
      </div>
      {many ? (
        <>
          <div aria-hidden className="flex justify-center gap-1.5 md:hidden">
            {photos.map((photo, i) => (
              <span
                key={photo.key}
                className={cn("size-1.5 rounded-full", i === index ? "bg-brand" : "bg-edge")}
              />
            ))}
          </div>
          <ul className="hidden gap-2 md:flex">
            {photos.map((photo, i) => (
              <li key={photo.key}>
                <button
                  type="button"
                  aria-label={`Show photo ${i + 1}`}
                  aria-current={i === index ? "true" : undefined}
                  onClick={() => go(i)}
                  className={cn(
                    "block size-14 overflow-hidden rounded-control bg-tint outline-none",
                    focusRing,
                    i === index ? "inset-ring-2 inset-ring-brand" : "opacity-70 hover:opacity-100",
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
        </>
      ) : null}
      <Lightbox
        open={lightbox}
        onOpenChange={setLightbox}
        photos={photos}
        index={index}
        label={label}
        go={go}
      />
    </section>
  );
}

function Lightbox({
  open,
  onOpenChange,
  photos,
  index,
  label,
  go,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  photos: readonly PostPhoto[];
  index: number;
  label: string;
  go: (index: number) => void;
}) {
  const many = photos.length > 1;
  const start = useRef<number | null>(null);
  const photo = photos[index];

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        // The main viewer scrolls to the photo the lightbox ended on.
        if (!next) go(index);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-scrim transition-opacity duration-200 ease-ui-out data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <DialogPrimitive.Popup
          aria-label={`${label}, photos`}
          onKeyDown={(event) => {
            if (!many) return;
            if (event.key === "ArrowLeft") go(index - 1);
            else if (event.key === "ArrowRight") go(index + 1);
          }}
          onPointerDown={(event) => {
            start.current = event.clientX;
          }}
          onPointerUp={(event) => {
            if (start.current === null || !many) return;
            const dx = event.clientX - start.current;
            start.current = null;
            if (Math.abs(dx) >= SWIPE_DISTANCE) go(index + (dx < 0 ? 1 : -1));
          }}
          className="fixed inset-0 z-50 grid touch-pan-y place-items-center bg-scrim p-4 outline-none transition-opacity duration-200 ease-ui-out data-ending-style:opacity-0 data-starting-style:opacity-0 md:p-10"
        >
          <DialogPrimitive.Title className="sr-only">{label}</DialogPrimitive.Title>
          <DialogPrimitive.Close
            aria-label="Close"
            className={cn(
              roundButton,
              "absolute top-[calc(1rem+env(safe-area-inset-top))] right-4",
            )}
          >
            <XIcon aria-hidden strokeWidth={1.75} className="size-5" />
          </DialogPrimitive.Close>
          {photo ? (
            <img
              src={photoUrl(photo.key)}
              alt={`${label}, photo ${index + 1} of ${photos.length}`}
              draggable={false}
              className="max-h-full max-w-full rounded-row object-contain select-none"
            />
          ) : null}
          {many ? (
            <>
              <span
                aria-hidden
                className="absolute bottom-[calc(1rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 rounded-full bg-surface px-3 py-1.5 text-xs leading-none font-semibold text-ink tabular-nums"
              >
                {index + 1} / {photos.length}
              </span>
              <button
                type="button"
                aria-label="Previous photo"
                onClick={() => go(index - 1)}
                className={cn(
                  roundButton,
                  "absolute top-1/2 left-4 hidden -translate-y-1/2 md:grid",
                )}
              >
                <ChevronLeftIcon aria-hidden strokeWidth={1.75} className="size-5" />
              </button>
              <button
                type="button"
                aria-label="Next photo"
                onClick={() => go(index + 1)}
                className={cn(
                  roundButton,
                  "absolute top-1/2 right-4 hidden -translate-y-1/2 md:grid",
                )}
              >
                <ChevronRightIcon aria-hidden strokeWidth={1.75} className="size-5" />
              </button>
            </>
          ) : null}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
