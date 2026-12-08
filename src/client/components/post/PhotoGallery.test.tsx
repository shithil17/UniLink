// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { PostPhoto } from "../../../shared/schemas/photos";
import { PhotoGallery } from "./PhotoGallery";
import { frameRatio } from "./photoFrame";

// The lightbox uses Embla. happy-dom has no layout, so Embla is replaced by a tiny model of its API: a selected slide,
// `scrollTo`/`scrollPrev`/`scrollNext` and the `select` event.
vi.mock("embla-carousel-react", async () => {
  const React = await import("react");
  type Opts = { startIndex?: number };
  type Listener = (api: unknown) => void;
  const makeApi = (opts: Opts, count: () => number) => {
    let selected = opts.startIndex ?? 0;
    const listeners = new Set<Listener>();
    // Like Embla, listeners get the API itself (the shared carousel reads canScrollPrev/Next from it).
    const go = (i: number) => {
      selected = Math.max(0, Math.min(i, count() - 1));
      listeners.forEach((l) => l(api));
    };
    const api = {
      selectedScrollSnap: () => selected,
      scrollTo: go,
      scrollPrev: () => go(selected - 1),
      scrollNext: () => go(selected + 1),
      canScrollPrev: () => selected > 0,
      canScrollNext: () => selected < count() - 1,
      on: (_e: string, l: Listener) => listeners.add(l),
      off: (_e: string, l: Listener) => listeners.delete(l),
    };
    return api;
  };

  function useEmblaCarousel(opts: Opts = {}) {
    const [pair] = React.useState(() => {
      let node: HTMLElement | null = null;
      const api = makeApi(
        opts,
        () => node?.querySelectorAll("[data-slot=carousel-item]").length ?? 1,
      );
      const ref = (el: HTMLElement | null) => {
        node = el;
      };
      return [ref, api] as const;
    });
    return pair;
  }
  return { default: useEmblaCarousel };
});

afterEach(cleanup);

const photos: PostPhoto[] = [
  { key: "a", width: 400, height: 900 },
  { key: "b", width: 900, height: 400 },
  { key: "c", width: 600, height: 600 },
];

/** The deck's counter under the pile. */
const counter = () => screen.getByText(/^\d \/ 3$/).textContent?.replace("Photo ", "");
/** The top card of the deck: the only card that is not hidden. */
const topCard = () => screen.getByRole("button", { name: /^Open photo \d large$/ });
/** Lets a thrown card finish its flight (it is tucked under the pile on a timer). */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 300)));

/** Presses on the top card and drags it by (dx, dy) before letting go. */
function drag(dx: number, dy: number) {
  const card = topCard();
  fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(card, { pointerId: 1, clientX: 100 + dx / 2, clientY: 100 + dy / 2 });
  fireEvent.pointerMove(card, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy });
  fireEvent.pointerUp(card, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy });
  fireEvent.click(card);
}

describe("frameRatio", () => {
  const p = (width: number, height: number) => ({ key: `${width}x${height}`, width, height });

  it("fits the typical photo: a screenshot among photos gets a square card", () => {
    expect(frameRatio([p(600, 1300), p(1200, 900), p(900, 900)])).toBe(1);
  });

  it("keeps the card between 4:5 and 4:3", () => {
    expect(frameRatio([p(600, 1300)])).toBe(4 / 5);
    expect(frameRatio([p(1600, 900), p(1600, 900)])).toBe(4 / 3);
  });

  it("averages the middle two of an even set", () => {
    expect(frameRatio([p(900, 900), p(1200, 900)])).toBeCloseTo(7 / 6);
  });
});

describe("PhotoGallery", () => {
  it("renders nothing without photos", () => {
    const { container } = render(<PhotoGallery photos={[]} label="Wallet" />);
    expect(container.innerHTML).toBe("");
  });

  it("shows one card and no controls or counter for a single photo", () => {
    render(<PhotoGallery photos={photos.slice(0, 1)} label="Wallet" />);
    expect(screen.queryByRole("button", { name: "Next photo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Previous photo" })).toBeNull();
    expect(screen.queryByText(/ \/ 1$/)).toBeNull();
    expect(topCard().getAttribute("aria-label")).toBe("Open photo 1 large");
  });

  it("advances the deck with next and goes back with previous", async () => {
    render(<PhotoGallery photos={photos} label="Wallet" />);
    expect(counter()).toBe("1 / 3");
    fireEvent.click(screen.getByRole("button", { name: "Next photo" }));
    await settle();
    expect(counter()).toBe("2 / 3");
    expect(topCard().getAttribute("aria-label")).toBe("Open photo 2 large");
    fireEvent.click(screen.getByRole("button", { name: "Previous photo" }));
    await settle();
    expect(counter()).toBe("1 / 3");
  });

  it("moves with the left and right arrow keys, wrapping around the pile", async () => {
    render(<PhotoGallery photos={photos} label="Wallet" />);
    fireEvent.keyDown(topCard(), { key: "ArrowLeft" });
    await settle();
    expect(counter()).toBe("3 / 3");
    fireEvent.keyDown(topCard(), { key: "ArrowRight" });
    await settle();
    expect(counter()).toBe("1 / 3");
  });

  it("throws the top card off when it is dragged past the threshold, in any direction", async () => {
    render(<PhotoGallery photos={photos} label="Wallet" />);
    drag(0, -160);
    await settle();
    expect(counter()).toBe("2 / 3");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("springs a short drag back without advancing or opening the lightbox", async () => {
    render(<PhotoGallery photos={photos} label="Wallet" />);
    drag(12, 0);
    await settle();
    expect(counter()).toBe("1 / 3");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the lightbox at the top card, and closing it keeps the photo it ended on", async () => {
    render(<PhotoGallery photos={photos} label="Wallet" />);
    fireEvent.click(screen.getByRole("button", { name: "Next photo" }));
    await settle();
    fireEvent.click(topCard());
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByText("Photo 2 of 3")).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(screen.getByText("Photo 3 of 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(counter()).toBe("3 / 3");
  });
});
