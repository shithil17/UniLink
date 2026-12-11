// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { COVER_NUMBER_NOTE, ID_WARNING, LOST_PROPERTY_NOTE, PHOTO_NOTE } from "@/lib/lostFound";
import { toast } from "@/lib/toast";
import type { LostFoundDetail } from "../../../shared/schemas/lostFound";
import { LostFoundForm } from "./LostFoundForm";

vi.mock("@/lib/toast", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const found: LostFoundDetail = {
  id: 3,
  type: "found",
  title: "Blue wallet",
  category: "id_or_card",
  description: "Near the library",
  place: "Library",
  date: "2026-12-01",
  state: "open",
  createdAt: 1,
  expiresAt: 2,
  cover: null,
  mine: true,
  resolvedAt: null,
  photos: [],
  status: "published",
  verificationDetail: "Has a red sticker inside",
};

function setup(post?: LostFoundDetail) {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LostFoundForm post={post} onSaved={() => {}} onCancel={() => {}} />
    </QueryClientProvider>,
  );
  return { fetchMock };
}

describe("LostFoundForm", () => {
  it("warns up front that student IDs and card numbers are rejected, and points to lost property", () => {
    setup();
    expect(screen.getByText(ID_WARNING)).toBeTruthy();
    expect(screen.getByText(LOST_PROPERTY_NOTE)).toBeTruthy();
  });

  it("shows the verification field only for found posts", () => {
    setup();
    expect(screen.queryByLabelText(/Verification detail/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "I found something" }));
    expect(screen.getByLabelText(/Verification detail/)).toBeTruthy();
    expect(screen.getByText(/Only you can see it/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "I lost something" }));
    expect(screen.queryByLabelText(/Verification detail/)).toBeNull();
  });

  it("toasts the first schema error and sends nothing for an empty form", async () => {
    const { fetchMock } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("edits a found ID or card post with its detail, the cover note and a fixed type", () => {
    setup(found);
    expect((screen.getByLabelText(/Verification detail/) as HTMLTextAreaElement).value).toBe(
      "Has a red sticker inside",
    );
    expect(screen.getByText(COVER_NUMBER_NOTE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
    expect(
      screen.getByRole("radiogroup", { name: "What happened" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("states the photo rules and holds the note's height when the category swaps it", () => {
    setup();
    const general = screen.getByText(PHOTO_NOTE);
    expect(general.textContent).toMatch(/Up to 3 photos. The first one is the cover./);
    expect(general.textContent).toMatch(/No documents and no faces/);
    expect(general.className).toContain("min-h-[4.2em]");
    expect(COVER_NUMBER_NOTE).toMatch(/Up to 3 photos. The first one is the cover./);
    expect(COVER_NUMBER_NOTE).toMatch(/No faces/);
    expect(COVER_NUMBER_NOTE).not.toMatch(/No documents/);
  });

  it("fills the place from a quick pick, marks it, and still takes typed text", () => {
    setup();
    const place = screen.getByLabelText("Place") as HTMLInputElement;
    const library = screen.getByRole("button", { name: "Library" });
    expect(library.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(library);
    expect(place.value).toBe("Library");
    expect(library.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Gate 8" }));
    expect(place.value).toBe("Gate 8");
    expect(library.getAttribute("aria-pressed")).toBe("false");
    fireEvent.change(place, { target: { value: "Behind the gym" } });
    expect(place.value).toBe("Behind the gym");
  });
});
