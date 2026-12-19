// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { Notification } from "../../../shared/schemas/inbox";
import { InboxRow } from "./InboxRow";

// These screen tests confirm resource events keep the normal read/open behavior while gaining the
// “Resource sharing” category label, so the feature remains understandable in the shared inbox.
afterEach(cleanup);

const NOW = Date.UTC(2026, 9, 20, 12);
const make = (over: Partial<Notification> = {}): Notification => ({
  id: 1,
  type: "post_rejected",
  payload: {},
  readAt: null,
  createdAt: NOW - 5 * 60_000,
  ...over,
});

describe("InboxRow", () => {
  it("says an unread row is unread in words, and marks it read when opened", () => {
    const onOpen = vi.fn();
    render(<InboxRow n={make()} now={NOW} onOpen={onOpen} />);
    expect(screen.getByText("(unread)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button"));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("keeps a read row from being a control", () => {
    render(<InboxRow n={make({ readAt: NOW })} now={NOW} onOpen={() => {}} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("(unread)")).toBeNull();
    expect(screen.getByText("5 min ago")).toBeTruthy();
  });

  it("shows a removal's kind and the moderator's reason", () => {
    const row = make({
      type: "content_removed",
      payload: { kind: "resource_request", reason: "Not course material" },
      readAt: NOW,
    });
    render(<InboxRow n={row} now={NOW} onOpen={() => {}} />);
    expect(screen.getByText("A moderator removed your request for materials")).toBeTruthy();
    expect(screen.getByText("Reason: Not course material")).toBeTruthy();
    // It opens the Materials screen, so a read row is still a control.
    expect(screen.getByRole("button")).toBeTruthy();
  });

  it("keeps a read row a control when it opens a screen, so it can be opened again", () => {
    const onOpen = vi.fn();
    const row = make({ type: "resource_requested", payload: { requestId: 3 }, readAt: NOW });
    render(<InboxRow n={row} now={NOW} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(screen.queryByText("(unread)")).toBeNull();
  });

  it("labels a direct share as Resource sharing, and a read one still opens", () => {
    render(
      <InboxRow
        n={make({ type: "resource_shared", payload: { shareId: 4 }, readAt: NOW })}
        now={NOW}
        onOpen={() => {}}
      />,
    );
    expect(screen.getByText("Resource sharing")).toBeTruthy();
    expect(screen.getByText("A student shared material with you")).toBeTruthy();
    expect(screen.getByRole("button")).toBeTruthy();
  });

  it("gives no label to a row that is not about resources", () => {
    render(<InboxRow n={make({ type: "push_test" })} now={NOW} onOpen={() => {}} />);
    expect(screen.queryByText("Resource sharing")).toBeNull();
  });
});

describe("InboxRow for a course chat mention", () => {
  it("reads 'Someone replied to you in CSE327' and stays openable once read", () => {
    render(
      <InboxRow
        n={make({
          type: "chat_mentioned",
          payload: { roomKey: "course:2026-fall:CSE327", messageId: 3, reason: "reply" },
          readAt: NOW,
        })}
        now={NOW}
        onOpen={() => {}}
      />,
    );
    expect(screen.getByText("Someone replied to you in CSE327")).toBeTruthy();
    expect(screen.getByText("Course chat")).toBeTruthy();
    expect(screen.getByRole("button")).toBeTruthy();
  });

  it("shows a row with an unknown payload without crashing, as plain words", () => {
    render(
      <InboxRow
        n={make({ type: "chat_mentioned", payload: { junk: 1 } })}
        now={NOW}
        onOpen={() => {}}
      />,
    );
    expect(screen.getByText("Someone wrote to you in a course chat")).toBeTruthy();
  });
});
