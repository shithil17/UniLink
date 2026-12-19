// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { releasePreviews, rememberPreview } from "@/lib/chatFiles";
import type { ChatRow } from "@/lib/chatView";
import type { ChatAttachment, ChatMessage } from "../../../shared/schemas/chat";
import { MessageAttachments } from "./Attachments";
import { MessageBubble } from "./MessageBubble";

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast", () => ({
  toast: Object.assign((m: string) => toasts.info(m), toasts),
}));

// The viewer uses Embla, which needs layout. This is a small model of its API: a selected slide and
// the select event.
vi.mock("embla-carousel-react", async () => {
  const React = await import("react");
  type Listener = (api: unknown) => void;
  function useEmblaCarousel(opts: { startIndex?: number } = {}) {
    const [pair] = React.useState(() => {
      let node: HTMLElement | null = null;
      let selected = opts.startIndex ?? 0;
      const listeners = new Set<Listener>();
      const count = () => node?.querySelectorAll("[data-slot=carousel-item]").length ?? 1;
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
      return [
        (el: HTMLElement | null) => {
          node = el;
        },
        api,
      ] as const;
    });
    return pair;
  }
  return { default: useEmblaCarousel };
});

beforeEach(() => {
  toasts.error.mockClear();
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  cleanup();
  releasePreviews();
  vi.unstubAllGlobals();
});

const photo = (id: number, width = 800, height = 600): ChatAttachment => ({
  id,
  kind: "image",
  name: `p${id}.webp`,
  size: 1000,
  contentType: "image/webp",
  width,
  height,
  durationMs: null,
});
const pdf = (id = 9): ChatAttachment => ({
  id,
  kind: "file",
  name: "week-3-notes.pdf",
  size: 2_500_000,
  contentType: "application/pdf",
  width: null,
  height: null,
  durationMs: null,
});

describe("photos", () => {
  it("reserves the photo's shape before it loads, from its stored size, and says where it is from", () => {
    render(<MessageAttachments attachments={[photo(1, 400, 900)]} author="alice" />);
    const img = screen.getByRole("img", { name: "Photo from alice" });
    expect(img.getAttribute("width")).toBe("400");
    expect(img.getAttribute("height")).toBe("900");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("src")).toBe("/api/chat/files/1");
    // A very tall photo is boxed at 3:4, not at its own 4:9.
    const box = img.closest("button")!;
    expect(parseFloat(box.style.aspectRatio)).toBeCloseTo(3 / 4);
  });

  it("clamps a very wide photo and keeps a normal one as it is", () => {
    render(
      <>
        <MessageAttachments attachments={[photo(1, 3000, 400)]} author="a" />
        <MessageAttachments attachments={[photo(2, 800, 600)]} author="b" />
      </>,
    );
    const boxes = screen.getAllByRole("button").map((b) => parseFloat(b.style.aspectRatio));
    expect(boxes[0]).toBeCloseTo(8 / 5);
    expect(boxes[1]).toBeCloseTo(800 / 600);
  });

  it("lays two to five photos out as a two-column grid with the odd one wide", () => {
    render(<MessageAttachments attachments={[photo(1), photo(2), photo(3)]} author="alice" />);
    const tiles = screen.getAllByRole("button");
    expect(tiles).toHaveLength(3);
    expect(tiles[0]!.parentElement!.className).toContain("grid-cols-2");
    expect(tiles[2]!.className).toContain("col-span-2");
    expect(tiles[0]!.className).toContain("aspect-square");
  });

  it("shows the local copy of a photo just sent instead of asking the server", () => {
    rememberPreview(1, "blob:local");
    render(<MessageAttachments attachments={[photo(1)]} author="me" />);
    expect(screen.getByRole("img", { name: "Photo from me" }).getAttribute("src")).toBe(
      "blob:local",
    );
  });

  it("opens full screen on a tap and closes again", async () => {
    render(<MessageAttachments attachments={[photo(1), photo(2)]} author="alice" />);
    fireEvent.click(screen.getAllByRole("button", { name: "Photo from alice" })[1]!);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Photo from alice");
    expect(dialog.textContent).toContain("Photo 2 of 2");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes the viewer with Escape", async () => {
    render(<MessageAttachments attachments={[photo(1)]} author="alice" />);
    fireEvent.click(screen.getByRole("button", { name: "Photo from alice" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says quietly when a photo does not load, in the same box", () => {
    render(<MessageAttachments attachments={[photo(1)]} author="alice" />);
    fireEvent.error(screen.getByRole("img", { name: "Photo from alice" }));
    expect(screen.getByRole("img", { name: "Photo unavailable" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("files", () => {
  it("shows a file as a row with its type, name and size, and downloads it", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL() {} }),
    );
    const fetchMock = vi.fn(async () => new Response("%PDF-", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<MessageAttachments attachments={[pdf()]} author="alice" />);
    expect(screen.getByText("week-3-notes.pdf")).toBeTruthy();
    expect(screen.getByText("PDF · 2.4 MB")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Download week-3-notes.pdf" }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith("/api/chat/files/9?download=1");
    click.mockRestore();
  });

  it("toasts a download that is refused instead of saving the error", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "not_found", message: "That file is gone." }), {
            status: 404,
          }),
      ),
    );
    render(<MessageAttachments attachments={[pdf()]} author="alice" />);
    fireEvent.click(screen.getByRole("button", { name: "Download week-3-notes.pdf" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("That file is gone."));
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it("shows a voice note as a player with its length, not a file row", () => {
    const voice: ChatAttachment = {
      ...pdf(4),
      kind: "voice",
      name: "Voice note.m4a",
      contentType: "audio/mp4",
      durationMs: 5000,
    };
    render(<MessageAttachments attachments={[voice]} author="alice" />);
    expect(screen.getByRole("group", { name: "Voice note, 5 seconds" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Play voice note" })).toBeTruthy();
    expect(screen.getByText("0:05")).toBeTruthy();
    expect(screen.queryByText("Voice note.m4a")).toBeNull();
  });

  it("renders nothing for no attachments", () => {
    const { container } = render(<MessageAttachments attachments={[]} author="alice" />);
    expect(container.innerHTML).toBe("");
  });
});

describe("a bubble with attachments", () => {
  const message = (over: Partial<ChatMessage> = {}): ChatMessage => ({
    id: 5,
    clientId: "00000000-0000-4000-8000-000000000005",
    username: "alice",
    body: "",
    createdAt: Date.now(),
    expiresAt: Date.now() + 1000,
    replyTo: null,
    reactions: [],
    myReaction: null,
    attachments: [photo(1), pdf()],
    ...over,
  });
  const row = (m: ChatMessage): Extract<ChatRow, { kind: "message" }> => ({
    kind: "message",
    key: `c-${m.clientId}`,
    message: m,
    mine: false,
    continues: false,
  });
  const draw = (m: ChatMessage) =>
    render(
      <MessageBubble
        row={row(m)}
        me="me_user"
        highlighted={false}
        canJump={() => false}
        onJump={() => {}}
        onActions={() => {}}
        onReact={() => {}}
        onRetry={() => {}}
        onDiscard={() => {}}
      />,
    );

  it("draws no empty text block when the message is only attachments", () => {
    const { container } = draw(message());
    expect(container.querySelector("p.whitespace-pre-wrap")).toBeNull();
    expect(screen.getByRole("img", { name: "Photo from alice" })).toBeTruthy();
    expect(screen.getByText("week-3-notes.pdf")).toBeTruthy();
  });

  it("draws the text under the photos when there is some", () => {
    const { container } = draw(message({ body: "look at this" }));
    expect(container.querySelector("p.whitespace-pre-wrap")?.textContent).toBe("look at this");
  });

  it("keeps the actions button, which a photo tap never presses", async () => {
    const onActions = vi.fn();
    render(
      <MessageBubble
        row={row(message())}
        me="me_user"
        highlighted={false}
        canJump={() => false}
        onJump={() => {}}
        onActions={onActions}
        onReact={() => {}}
        onRetry={() => {}}
        onDiscard={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Photo from alice" }));
    expect(onActions).not.toHaveBeenCalled();
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Message actions/ }));
    expect(onActions).toHaveBeenCalledTimes(1);
  });
});
