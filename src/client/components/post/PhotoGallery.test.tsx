// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { PostPhoto } from "../../../shared/schemas/photos";
import { PhotoGallery } from "./PhotoGallery";

afterEach(cleanup);

const photos: PostPhoto[] = [
  { key: "a", width: 400, height: 900 },
  { key: "b", width: 900, height: 400 },
  { key: "c", width: 600, height: 600 },
];

const counter = (n: number) => screen.getAllByText(`${n} / 3`).length > 0;

describe("PhotoGallery", () => {
  it("renders nothing without photos", () => {
    const { container } = render(<PhotoGallery photos={[]} label="Wallet" />);
    expect(container.innerHTML).toBe("");
  });

  it("shows no controls for a single photo", () => {
    render(<PhotoGallery photos={photos.slice(0, 1)} label="Wallet" />);
    expect(screen.queryByRole("button", { name: "Next photo" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Show photo/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Open photo 1 large" })).toBeTruthy();
  });

  it("selects a photo from its thumbnail and marks it current", () => {
    render(<PhotoGallery photos={photos} label="Wallet" />);
    expect(screen.getByRole("button", { name: "Show photo 1" }).getAttribute("aria-current")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Show photo 3" }));
    expect(screen.getByRole("button", { name: "Show photo 3" }).getAttribute("aria-current")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: "Show photo 1" }).getAttribute("aria-current")).toBe(
      null,
    );
    expect(counter(3)).toBe(true);
  });

  it("moves with the arrow buttons and wraps around", () => {
    render(<PhotoGallery photos={photos} label="Wallet" />);
    fireEvent.click(screen.getByRole("button", { name: "Next photo" }));
    expect(counter(2)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous photo" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous photo" }));
    expect(counter(3)).toBe(true);
  });

  it("moves with the left and right arrow keys", () => {
    render(<PhotoGallery photos={photos} label="Wallet" />);
    const thumb = screen.getByRole("button", { name: "Show photo 1" });
    fireEvent.keyDown(thumb, { key: "ArrowRight" });
    expect(counter(2)).toBe(true);
    fireEvent.keyDown(thumb, { key: "ArrowLeft" });
    expect(counter(1)).toBe(true);
  });

  it("opens a lightbox on the tapped photo and closes it with its button", async () => {
    render(<PhotoGallery photos={photos} label="Wallet" />);
    fireEvent.click(screen.getByRole("button", { name: "Open photo 2 large" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeTruthy();
    expect(screen.getAllByAltText("Wallet, photo 2 of 3").length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitForGone();
  });
});

async function waitForGone() {
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(screen.queryByRole("dialog")).toBeNull();
}
