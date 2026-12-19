import "@/index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { page } from "vite-plus/test/browser/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { onPhone, PHONES, sidewaysOverflow } from "@/test/layout";
import type { Me } from "../../shared/schemas/auth";
import { routeTree } from "../routeTree.gen";

vi.mock("@/components/pwa/UpdatePrompt", () => ({ UpdatePrompt: () => null }));
vi.mock("@/components/pwa/InstallHint", () => ({ InstallHint: () => null }));

const me = {
  username: "abcdefghij_klmnopqrs",
  role: "student",
  admissionYear: 22,
  programCode: "42",
  mustChangePassword: false,
} as Me;

const NOW = Date.now();
const latest = (id: number, preview: string) => ({
  id,
  username: "another_student_with_a_long_name",
  preview,
  createdAt: NOW - 60_000,
  expiresAt: NOW + 86_400_000,
});
const rooms = [
  {
    kind: "program",
    code: "42",
    name: "BS in Computer Science and Engineering",
    latest: latest(3, "A long preview that must be cut to one line instead of wrapping around"),
  },
  { kind: "course", code: "CSE225", name: "CSE225", latest: latest(2, "Is the quiz on Sunday?") },
  { kind: "course", code: "MAT120", name: "MAT120", latest: null },
];

class IdleSocket {
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

let items: object[] = [];
const busyRoom = Array.from({ length: 30 }, (_, i) => ({
  id: 30 - i,
  clientId: `00000000-0000-4000-8000-${String(30 - i).padStart(12, "0")}`,
  username: "another_student",
  body: `Message ${30 - i} with enough words in it to wrap onto a second line on a phone`,
  createdAt: NOW - i * 60_000,
  expiresAt: NOW + 86_400_000,
  replyTo: null,
  reactions: [],
  myReaction: null,
  attachments: [],
}));

beforeEach(() => {
  items = [];
  vi.stubGlobal("WebSocket", IdleSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = url.startsWith("/api/chat/messages")
        ? {
            room: { kind: "course", code: "CSE225", name: "CSE225" },
            muted: null,
            items,
            nextCursor: null,
          }
        : url.startsWith("/api/chat/rooms")
          ? { rooms }
          : { count: 0, chatLatestId: null, courseChats: [{ code: "MAT120", latestId: 9 }] };
      return new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(["me"], me);
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await document.fonts.ready;
}

const phone = PHONES.find((p) => p.width === 390)!;

describe("chat list on a phone", () => {
  it("is a normal screen: wordmark, the rows, the tab bar, nothing sideways", async () => {
    await onPhone(phone);
    await open("/chat");
    await screen.findByRole("link", { name: /CSE225/ });
    expect(sidewaysOverflow()).toEqual([]);
    expect(getComputedStyle(document.querySelector("nav[aria-label=Main]")!).display).not.toBe(
      "none",
    );
    // The preview stays on one line, so every row is the same height.
    const rows = screen.getAllByRole("link").filter((l) => l.hasAttribute("data-room-id"));
    expect(new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height))).size).toBe(1);
  });

  it.each([
    ["an empty", []],
    ["a busy", busyRoom],
  ])("hides the list while %s room is open, and the room fills the screen", async (_, messages) => {
    items = messages;
    await onPhone(phone);
    await open("/chat/course/CSE225");
    await screen.findByLabelText("Message");
    // Its wrapper is display: none, so the list has no box at all.
    expect(document.querySelector("section[aria-label=Chats]")!.getBoundingClientRect().width).toBe(
      0,
    );
    const doc = document.documentElement;
    expect(doc.scrollHeight).toBeLessThanOrEqual(doc.clientHeight);
    expect(sidewaysOverflow()).toEqual([]);
    // The composer sits at the very bottom: not under a short room, not pushed off by a long one.
    if (messages.length > 0) await screen.findByText(/^Message 30 /);
    const bar = screen.getByLabelText("Message").closest(".border-t")!.getBoundingClientRect();
    expect(Math.abs(bar.bottom - doc.clientHeight)).toBeLessThanOrEqual(1);
  });
});

describe("chat list from lg", () => {
  it("sits beside the open room, hairline separated, and the page does not scroll", async () => {
    await page.viewport(1440, 900);
    await document.fonts.ready;
    await open("/chat/course/CSE225");
    await screen.findByLabelText("Message");
    const list = document.querySelector("section[aria-label=Chats]")!;
    const room = screen.getByLabelText("Message").getBoundingClientRect();
    expect(getComputedStyle(list).display).not.toBe("none");
    expect(list.getBoundingClientRect().right).toBeLessThanOrEqual(room.left);
    expect(getComputedStyle(list).boxShadow).toBe("none");
    const doc = document.documentElement;
    expect(doc.scrollHeight).toBeLessThanOrEqual(doc.clientHeight);
    expect(room.bottom).toBeLessThanOrEqual(doc.clientHeight);
    // The open row is marked.
    expect((await screen.findByRole("link", { name: /CSE225/ })).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("shows the list and a quiet Pick a chat pane when no room is open", async () => {
    await page.viewport(1440, 900);
    await document.fonts.ready;
    await open("/chat");
    await screen.findByText("Pick a chat");
    expect(await screen.findByRole("link", { name: /CSE225/ })).toBeTruthy();
    const doc = document.documentElement;
    expect(doc.scrollHeight).toBeLessThanOrEqual(doc.clientHeight);
  });
});
