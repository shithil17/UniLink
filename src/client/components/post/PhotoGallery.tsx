import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  type CarouselApi,
} from "@/components/ui/carousel";
import { focusRing } from "@/components/ui/focus";
import { pressIcon } from "@/components/ui/press";
import {
  dragTilt,
  flingDirection,
  pilePose,
  releaseVelocity,
  shouldFling,
  TAP_SLOP,
  type PointerSample,
  type Pose,
} from "@/lib/cardDeck";
import { photoUrl } from "@/lib/photoForm";
import { cn } from "cn";
import type { PostPhoto } from "../../../shared/schemas/photos";
import { frameRatio } from "./photoFrame";

/** Reduced motion jumps between photos in the lightbox instead of sliding (Embla's setting). */
const MOTION = { breakpoints: { "(prefers-reduced-motion: reduce)": { duration: 0 } } };

/** How long a thrown card takes to leave the pile, and how far it travels (share of card width). */
const FLY_MS = 230;
const FLY_REACH = 0.85;
/** The tilt a thrown card picks up on its way out, in degrees. */
const FLY_TILT = 10;
/** Cards settle with a small spring-like overshoot (about the sheet spring's 7%); a thrown card leaves on the shared ease-out. */
const SETTLE = "transform 420ms cubic-bezier(0.3, 1.15, 0.5, 1), opacity 200ms var(--ease-ui-out)";
const THROW = `transform ${FLY_MS}ms var(--ease-ui-out), opacity 200ms var(--ease-ui-out)`;
const FADE = "opacity 200ms var(--ease-ui-out)";

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReduced(onChange: () => void) {
  const query = window.matchMedia?.(REDUCE_QUERY);
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

function usePrefersReducedMotion() {
  return useSyncExternalStore(
    subscribeReduced,
    () => window.matchMedia?.(REDUCE_QUERY).matches ?? false,
    () => false,
  );
}

/**
 * Sizes a photo to fit whole inside its box (a size container): as wide as the box allows, unless
 * that would make it taller than the box. The height follows from the photo's own ratio.
 */
function fit(ratio: number) {
  return { aspectRatio: ratio, width: `min(100cqw, calc(100cqh * ${ratio}))` };
}

const transformOf = (p: Pose) =>
  `translate3d(${p.x}px, ${p.y}px, 0) rotate(${p.rotate}deg) scale(${p.scale})`;

/** Tracks the selected slide of an Embla API and re-reads it on select and re-init. */
function useSelectedIndex(api: CarouselApi, initial = 0) {
  const [selected, setSelected] = useState(initial);
  useEffect(() => {
    if (!api) return;
    const read = () => setSelected(api.selectedScrollSnap());
    read();
    api.on("select", read);
    api.on("reInit", read);
    return () => {
      api.off("select", read);
      api.off("reInit", read);
    };
  }, [api]);
  return selected;
}

/** What the lightbox needs of a photo. `src` is where it loads from; a post photo leaves it out and loads by `key`. */
export type LightboxPhoto = { key: string; width: number; height: number; src?: string };

/** A photo that fades in once loaded, over a placeholder box that is already its size. */
function FadeImage({ photo, alt, eager }: { photo: LightboxPhoto; alt: string; eager?: boolean }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <img
      ref={(el) => {
        if (el?.complete && el.naturalWidth > 0) setLoaded(true);
      }}
      src={photo.src ?? photoUrl(photo.key)}
      width={photo.width}
      height={photo.height}
      alt={alt}
      decoding="async"
      loading={eager ? "eager" : "lazy"}
      draggable={false}
      onLoad={() => setLoaded(true)}
      className={cn(
        "size-full object-cover transition-opacity duration-200 ease-ui-out select-none motion-reduce:transition-none",
        loaded ? "opacity-100" : "opacity-0",
      )}
    />
  );
}

const roundButton = cn(
  "grid size-11 place-items-center rounded-full bg-surface text-ink outline-none disabled:opacity-40",
  pressIcon,
  focusRing,
);

/** A card on its way out of (or back from under) the pile. */
type Flight = { index: number; x: number; y: number; rotate: number };
type Gesture = { id: number; x: number; y: number; moved: boolean; samples: PointerSample[] };

/**
 * The photos of a post as a pile of loose prints. Each photo sits whole on a `surface` card whose
 * ratio comes from the set (see `frameRatio`); the cards behind the top one peek out, lower, smaller
 * and tilted. Drag or flick the top card in any direction: past a distance or speed it is thrown off
 * and slides back under the pile, otherwise it springs back. Previous/next buttons, the arrow keys
 * and a counter do the same. Reduced motion crossfades instead. Tapping the top card opens a
 * full-screen lightbox at that photo. One photo is a single card with no controls. Renders nothing
 * for a post without photos.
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
  const count = photos.length;
  const many = count > 1;
  const reduced = usePrefersReducedMotion();
  const [top, setTop] = useState(0);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [flight, setFlight] = useState<Flight | null>(null);
  const [lightbox, setLightbox] = useState(false);
  const deck = useRef<HTMLDivElement>(null);
  const cards = useRef<(HTMLButtonElement | null)[]>([]);
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const reach = () => Math.max(deck.current?.getBoundingClientRect().width ?? 0, 300) * FLY_REACH;

  /** Throws the top card off in `direction` and tucks it under the pile. */
  const next = useCallback(
    (direction = { x: -1, y: 0 }) => {
      if (!many || busy.current) return;
      setDrag(null);
      if (reduced) {
        setTop((t) => (t + 1) % count);
        return;
      }
      busy.current = true;
      const distance = reach();
      setFlight({
        index: top,
        x: direction.x * distance,
        y: direction.y * distance,
        rotate: (direction.x || 1) * FLY_TILT,
      });
      timer.current = setTimeout(() => {
        setTop((top + 1) % count);
        setFlight(null);
        busy.current = false;
      }, FLY_MS);
    },
    [many, reduced, count, top],
  );

  /** Pulls the bottom card out from under the pile and lays it on top. */
  const prev = useCallback(() => {
    if (!many || busy.current) return;
    setDrag(null);
    const target = (top - 1 + count) % count;
    if (reduced) {
      setTop(target);
      return;
    }
    busy.current = true;
    setFlight({ index: target, x: -reach(), y: 0, rotate: -FLY_TILT });
    timer.current = setTimeout(() => {
      setTop(target);
      setFlight(null);
      busy.current = false;
    }, FLY_MS);
  }, [many, reduced, count, top]);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || busy.current) return;
    const t = performance.now();
    gesture.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      samples: [{ t, x: event.clientX, y: event.clientY }],
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) > TAP_SLOP) g.moved = true;
    g.samples.push({ t: performance.now(), x: event.clientX, y: event.clientY });
    if (g.samples.length > 12) g.samples.shift();
    if (g.moved && many && !reduced) setDrag({ x: dx, y: dy });
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    gesture.current = null;
    if (!g.moved) return; // A tap: the click handler opens the lightbox.
    suppressClick.current = true;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (many && shouldFling(dx, dy, releaseVelocity(g.samples))) next(flingDirection(dx, dy));
    else setDrag(null);
  };

  const onPointerCancel = () => {
    gesture.current = null;
    setDrag(null);
  };

  if (count === 0) return null;
  const frame = frameRatio(photos);

  return (
    <section
      aria-label={`Photos of ${label}`}
      aria-roledescription={many ? "carousel" : undefined}
      className={cn("grid min-w-0 content-start gap-2", className)}
      onKeyDown={(event) => {
        if (!many || lightbox) return;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          prev();
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          next();
        }
      }}
    >
      {/* The padding leaves room for the tilted cards behind, so the deck's box never changes. */}
      <div className={many ? "px-6 pt-4 pb-8" : undefined}>
        <div ref={deck} style={{ aspectRatio: frame }} className="relative isolate">
          {photos.map((photo, i) => {
            const depth = (i - top + count) % count;
            const isTop = depth === 0;
            const flying = flight?.index === i;
            const dragging = isTop && drag !== null && !flying;
            const pose: Pose = flying
              ? { x: flight.x, y: flight.y, scale: 1, rotate: flight.rotate, opacity: 1 }
              : dragging
                ? { x: drag.x, y: drag.y, scale: 1, rotate: dragTilt(drag.x), opacity: 1 }
                : pilePose(depth, i, reduced);
            return (
              <button
                key={photo.key}
                ref={(el) => {
                  cards.current[i] = el;
                }}
                type="button"
                tabIndex={isTop ? 0 : -1}
                aria-hidden={isTop ? undefined : true}
                aria-label={`Open photo ${i + 1} large`}
                onPointerDown={isTop ? onPointerDown : undefined}
                onPointerMove={isTop ? onPointerMove : undefined}
                onPointerUp={isTop ? onPointerUp : undefined}
                onPointerCancel={isTop ? onPointerCancel : undefined}
                onClick={() => {
                  if (!isTop) return;
                  if (suppressClick.current) {
                    suppressClick.current = false;
                    return;
                  }
                  setLightbox(true);
                }}
                style={{
                  zIndex: count - depth,
                  transform: transformOf(pose),
                  opacity: pose.opacity,
                  transition: dragging ? "none" : reduced ? FADE : flying ? THROW : SETTLE,
                }}
                className={cn(
                  "absolute inset-0 grid place-items-center rounded-panel bg-surface p-2.5 [container-type:size] will-change-transform md:rounded-[24px] md:p-3",
                  many ? "shadow-float" : null,
                  isTop
                    ? cn(
                        "cursor-zoom-in",
                        many && !reduced ? "touch-pan-y active:cursor-grabbing" : null,
                      )
                    : "pointer-events-none",
                  focusRing,
                )}
              >
                <span
                  style={fit(photo.width / photo.height)}
                  className="pointer-events-none block overflow-hidden rounded-control bg-tint"
                >
                  <FadeImage
                    photo={photo}
                    eager={i === 0}
                    alt={`${label}, photo ${i + 1} of ${count}`}
                  />
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {many ? (
        <div className="flex items-center justify-center gap-4">
          <button type="button" aria-label="Previous photo" onClick={prev} className={roundButton}>
            <ChevronLeftIcon aria-hidden strokeWidth={1.75} className="size-5" />
          </button>
          <p
            aria-live="polite"
            className="min-w-14 text-center text-sm font-medium text-soft tabular-nums"
          >
            <span className="sr-only">Photo </span>
            {`${top + 1} / ${count}`}
          </p>
          <button
            type="button"
            aria-label="Next photo"
            onClick={() => next()}
            className={roundButton}
          >
            <ChevronRightIcon aria-hidden strokeWidth={1.75} className="size-5" />
          </button>
        </div>
      ) : null}
      <Lightbox
        open={lightbox}
        onClose={(at) => {
          setLightbox(false);
          setTop(at);
        }}
        returnFocus={(at) => cards.current[at] ?? null}
        photos={photos}
        start={top}
        label={label}
      />
    </section>
  );
}

/**
 * The full-screen photo viewer: previous and next by button, arrow key or swipe, Close or Escape, focus
 * kept inside and given back to `returnFocus` on close. Shared by post photos and chat photos.
 */
export function Lightbox({
  open,
  onClose,
  returnFocus,
  photos,
  start,
  label,
}: {
  open: boolean;
  onClose: (index: number) => void;
  /** The element that gets focus back on close: the deck card of the photo the lightbox ended on. */
  returnFocus: (index: number) => HTMLElement | null;
  photos: readonly LightboxPhoto[];
  start: number;
  label: string;
}) {
  const [api, setApi] = useState<CarouselApi>();
  const index = useSelectedIndex(api, start);
  const count = photos.length;
  const many = count > 1;

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose(api?.selectedScrollSnap() ?? start);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-scrim transition-opacity duration-200 ease-ui-out data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none" />
        <DialogPrimitive.Popup
          finalFocus={() => returnFocus(api?.selectedScrollSnap() ?? start)}
          onKeyDown={(event) => {
            if (!many) return;
            if (event.key === "ArrowLeft") api?.scrollPrev();
            else if (event.key === "ArrowRight") api?.scrollNext();
          }}
          className="fixed inset-0 z-50 flex flex-col bg-app outline-none transition-opacity duration-200 ease-ui-out data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none"
        >
          <div className="flex items-center gap-3 px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3 md:px-6 md:pt-5">
            <div className="min-w-0 flex-1">
              <DialogPrimitive.Title className="truncate text-base font-semibold text-ink">
                {label}
              </DialogPrimitive.Title>
              {many ? (
                <p aria-live="polite" className="text-sm text-soft tabular-nums">
                  {`Photo ${index + 1} of ${count}`}
                </p>
              ) : null}
            </div>
            <DialogPrimitive.Close
              aria-label="Close"
              className={cn(
                "grid size-11 shrink-0 place-items-center rounded-full bg-surface text-ink outline-none",
                pressIcon,
                focusRing,
              )}
            >
              <XIcon aria-hidden strokeWidth={1.75} className="size-5" />
            </DialogPrimitive.Close>
          </div>
          <Carousel
            setApi={setApi}
            keyboard={false}
            opts={{ startIndex: start, watchDrag: many, ...MOTION }}
            aria-label={`Photos of ${label}`}
            className="min-h-0 flex-1"
          >
            <CarouselContent className="ml-0 h-full" viewportClassName="h-full">
              {photos.map((photo, i) => (
                <CarouselItem
                  key={photo.key}
                  aria-label={`${i + 1} of ${count}`}
                  className="h-full pl-0"
                >
                  <div className="grid size-full place-items-center px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] [container-type:size] md:px-24 md:pb-8">
                    <span
                      style={fit(photo.width / photo.height)}
                      className="block overflow-hidden rounded-row bg-tint"
                    >
                      <FadeImage photo={photo} eager alt={`${label}, photo ${i + 1} of ${count}`} />
                    </span>
                  </div>
                </CarouselItem>
              ))}
            </CarouselContent>
            {many ? (
              <>
                <CarouselPrevious className="max-md:hidden md:left-6" />
                <CarouselNext className="max-md:hidden md:right-6" />
              </>
            ) : null}
          </Carousel>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
