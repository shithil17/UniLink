// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ContactButtons } from "./ContactButtons";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ContactButtons", () => {
  it("renders each contact as a full-width link with its icon inside, in a wrapping row", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ phone: "+8801712345678" }), { status: 200 })),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ContactButtons postId={3} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show contact details" }));
    const link = await waitFor(() => screen.getByRole("link", { name: /Call/ }));
    expect(link.querySelector("svg")).toBeTruthy();
    expect(link.className).toContain("w-full");
    expect(link.className).toContain("gap-2");
    const list = link.closest("ul");
    // A fixed 3-column grid squeezed the label until it overflowed the border; the row must flex and wrap.
    expect(list?.className).toContain("sm:flex-wrap");
    expect(list?.className).not.toContain("grid-cols");
    expect(link.closest("li")?.className).toContain("sm:flex-auto");
  });
});
