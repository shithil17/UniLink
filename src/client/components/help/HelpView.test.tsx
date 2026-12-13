// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { HelpSection } from "@/lib/helpContent";
import { HelpView } from "./HelpView";

afterEach(cleanup);

const sections: HelpSection[] = [
  { id: "t-privacy", title: "Privacy", items: [{ q: "Who sees my ID?", a: "No one else." }] },
  {
    id: "t-routine",
    title: "Routine",
    items: [{ q: "Where do classes come from?", a: "You add them once." }],
  },
];

const ready = (email: string | null) => ({ kind: "ready", email }) as const;

describe("HelpView", () => {
  it("lists every topic with a jump chip and a count", () => {
    render(<HelpView sections={sections} contact={ready(null)} />);
    expect(screen.getByRole("heading", { name: "Privacy" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Routine" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Routine" })).toBeTruthy();
    expect(screen.getByText("2 answers in 2 topics")).toBeTruthy();
  });

  it("filters as you type, disables chips for hidden topics, and opens the matches", () => {
    render(<HelpView sections={sections} contact={ready(null)} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search help" }), {
      target: { value: "classes" },
    });
    expect(screen.queryByRole("heading", { name: "Privacy" })).toBeNull();
    expect(screen.getByText("1 answer matches")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Privacy" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Where do classes come from?").closest("details")?.open).toBe(true);
  });

  it("shows an empty state when nothing matches", () => {
    render(<HelpView sections={sections} contact={ready(null)} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "marketplace" } });
    expect(screen.getByText("No answers match")).toBeTruthy();
    expect(screen.getByText("0 answers match")).toBeTruthy();
  });

  it("links to the admins' email when one is set, and explains when it is not", () => {
    render(<HelpView sections={sections} contact={ready("admins@example.com")} />);
    const link = screen.getByRole("link", { name: /Email the admins/ });
    expect(link.getAttribute("href")).toBe("mailto:admins@example.com");
    cleanup();
    render(<HelpView sections={sections} contact={ready(null)} />);
    expect(screen.getByText(/There is no admin contact yet/)).toBeTruthy();
  });

  it("offers a retry when the contact fails to load", () => {
    const onRetry = vi.fn();
    render(<HelpView sections={sections} contact={{ kind: "error", onRetry, retrying: false }} />);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
