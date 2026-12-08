// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { StatusNote } from "./StatusNote";

afterEach(cleanup);

describe("StatusNote", () => {
  it("says nothing for a published post", () => {
    const { container } = render(<StatusNote status="published" what="ride" />);
    expect(container.innerHTML).toBe("");
  });

  it("says a held post is hidden while a moderator looks", () => {
    render(<StatusNote status="pending_review" what="ride" />);
    expect(screen.getByText(/Hidden while a moderator looks at it/)).toBeTruthy();
  });

  it("shows the rejection reason and asks a moderator to look on request", () => {
    const ask = vi.fn();
    render(
      <StatusNote
        status="rejected"
        what="listing"
        reason="Photo shows a card number."
        onAskModerator={ask}
      />,
    );
    expect(screen.getByText(/Photo shows a card number\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ask a moderator to look" }));
    expect(ask).toHaveBeenCalledOnce();
  });

  it("offers no ask button unless the caller can handle it", () => {
    render(<StatusNote status="rejected" what="listing" />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
