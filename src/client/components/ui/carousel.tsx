import useEmblaCarousel, { type UseEmblaCarouselType } from "embla-carousel-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import * as React from "react";
import { cn } from "cn";
import { focusRing } from "./focus";
import { pressIcon } from "./press";

type CarouselApi = UseEmblaCarouselType[1];
type CarouselOptions = Parameters<typeof useEmblaCarousel>[0];
type CarouselPlugin = Parameters<typeof useEmblaCarousel>[1];

type CarouselProps = {
  opts?: CarouselOptions;
  plugins?: CarouselPlugin;
  orientation?: "horizontal" | "vertical";
  setApi?: (api: CarouselApi) => void;
  /** Left/right (up/down) arrow keys scroll the carousel while focus is inside it. Default on. */
  keyboard?: boolean;
};

type CarouselContextProps = {
  carouselRef: ReturnType<typeof useEmblaCarousel>[0];
  api: ReturnType<typeof useEmblaCarousel>[1];
  scrollPrev: () => void;
  scrollNext: () => void;
  canScrollPrev: boolean;
  canScrollNext: boolean;
  orientation: "horizontal" | "vertical";
} & Pick<CarouselProps, "opts">;

const CarouselContext = React.createContext<CarouselContextProps | null>(null);

function useCarousel() {
  const context = React.useContext(CarouselContext);
  if (!context) throw new Error("useCarousel must be used within a <Carousel />");
  return context;
}

function Carousel({
  orientation = "horizontal",
  opts,
  setApi,
  plugins,
  keyboard = true,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & CarouselProps) {
  const [carouselRef, api] = useEmblaCarousel(
    { ...opts, axis: orientation === "horizontal" ? "x" : "y" },
    plugins,
  );
  // Scroll state lives in Embla, so read it as an external store: the snapshot is a bitmask
  // (1 = can scroll prev, 2 = can scroll next) that stays referentially stable between changes.
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      if (!api) return () => {};
      api.on("reInit", onChange);
      api.on("select", onChange);
      return () => {
        api.off("reInit", onChange);
        api.off("select", onChange);
      };
    },
    [api],
  );
  const scrollState = React.useSyncExternalStore(
    subscribe,
    () => (api ? (api.canScrollPrev() ? 1 : 0) | (api.canScrollNext() ? 2 : 0) : 0),
    () => 0,
  );
  const canScrollPrev = (scrollState & 1) !== 0;
  const canScrollNext = (scrollState & 2) !== 0;

  const scrollPrev = React.useCallback(() => api?.scrollPrev(), [api]);
  const scrollNext = React.useCallback(() => api?.scrollNext(), [api]);

  const handleKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!keyboard) return;
      const [prev, next] =
        orientation === "horizontal" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
      if (event.key === prev) {
        event.preventDefault();
        scrollPrev();
      } else if (event.key === next) {
        event.preventDefault();
        scrollNext();
      }
    },
    [keyboard, orientation, scrollPrev, scrollNext],
  );

  React.useEffect(() => {
    if (api) setApi?.(api);
  }, [api, setApi]);

  return (
    <CarouselContext.Provider
      value={{
        carouselRef,
        api,
        opts,
        orientation,
        scrollPrev,
        scrollNext,
        canScrollPrev,
        canScrollNext,
      }}
    >
      <div
        onKeyDownCapture={handleKeyDown}
        className={cn("relative", className)}
        role="region"
        aria-roledescription="carousel"
        data-slot="carousel"
        {...props}
      >
        {children}
      </div>
    </CarouselContext.Provider>
  );
}

function CarouselContent({
  className,
  viewportClassName,
  ...props
}: React.ComponentProps<"div"> & { viewportClassName?: string }) {
  const { carouselRef, orientation } = useCarousel();

  return (
    <div
      ref={carouselRef}
      className={cn("overflow-hidden", viewportClassName)}
      data-slot="carousel-content"
    >
      <div
        className={cn("flex", orientation === "horizontal" ? "-ml-2" : "-mt-2 flex-col", className)}
        {...props}
      />
    </div>
  );
}

function CarouselItem({ className, ...props }: React.ComponentProps<"div">) {
  const { orientation } = useCarousel();

  return (
    <div
      role="group"
      aria-roledescription="slide"
      data-slot="carousel-item"
      className={cn(
        "min-w-0 shrink-0 grow-0 basis-full",
        orientation === "horizontal" ? "pl-2" : "pt-2",
        className,
      )}
      {...props}
    />
  );
}

/** A 44px floating round button (floating layer, so it carries the float shadow). */
const carouselButton = `absolute z-10 grid size-11 place-items-center rounded-full bg-surface text-ink shadow-float outline-none disabled:pointer-events-none disabled:invisible ${pressIcon} ${focusRing}`;

function CarouselPrevious({ className, ...props }: React.ComponentProps<"button">) {
  const { orientation, scrollPrev, canScrollPrev } = useCarousel();

  return (
    <button
      type="button"
      data-slot="carousel-previous"
      aria-label="Previous photo"
      disabled={!canScrollPrev}
      onClick={scrollPrev}
      className={cn(
        carouselButton,
        orientation === "horizontal"
          ? "top-1/2 left-3 -translate-y-1/2"
          : "top-3 left-1/2 -translate-x-1/2 rotate-90",
        className,
      )}
      {...props}
    >
      <ChevronLeftIcon aria-hidden strokeWidth={1.75} className="size-5" />
    </button>
  );
}

function CarouselNext({ className, ...props }: React.ComponentProps<"button">) {
  const { orientation, scrollNext, canScrollNext } = useCarousel();

  return (
    <button
      type="button"
      data-slot="carousel-next"
      aria-label="Next photo"
      disabled={!canScrollNext}
      onClick={scrollNext}
      className={cn(
        carouselButton,
        orientation === "horizontal"
          ? "top-1/2 right-3 -translate-y-1/2"
          : "bottom-3 left-1/2 -translate-x-1/2 rotate-90",
        className,
      )}
      {...props}
    >
      <ChevronRightIcon aria-hidden strokeWidth={1.75} className="size-5" />
    </button>
  );
}

export {
  type CarouselApi,
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselPrevious,
  CarouselNext,
};
