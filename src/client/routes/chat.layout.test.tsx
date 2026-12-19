import "@/index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AppLayout } from "@/components/layout/AppLayout";
import { ChatScreen } from "@/components/chat/ChatScreen";
import { onPhone, PHONES, sidewaysOverflow } from "@/test/layout";
import type { Me } from "../../shared/schemas/auth";
import type { ChatMessage } from "../../shared/schemas/chat";

// The PWA prompts talk to the service worker, which the test frame does not have.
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
// Enough long messages that the list must scroll inside itself, never the page.
const allItems: ChatMessage[] = Array.from({ length: 30 }, (_, i) => ({
  id: i + 1,
  clientId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  username: i % 2 ? "abcdefghij_klmnopqrs" : "another_student_with_a_long_name",
  body: `Message ${i} with a long unbroken word ${"x".repeat(60)} and then some ordinary words to wrap`,
  createdAt: NOW - (31 - i) * 60_000,
  expiresAt: NOW + 60_000,
  replyTo: null,
  reactions: [],
  myReaction: null,
  attachments: [],
}));

class IdleSocket {
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

let items = allItems;
let muted: { until: number | null; reason: string } | null = null;
beforeEach(() => {
  items = allItems;
  muted = null;
  vi.stubGlobal("WebSocket", IdleSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.startsWith("/api/chat/messages")
        ? new Response(
            JSON.stringify({
              room: { kind: "program", code: "42", name: "BS in Computer Science and Engineering" },
              muted,
              items: [...items].reverse(),
              nextCursor: null,
            }),
            { headers: { "content-type": "application/json" } },
          )
        : new Promise<Response>(() => {}),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderChat() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } },
  });
  client.setQueryData(["me"], me);
  client.setQueryData(["inbox", "unread-count"], { count: 0, chatLatestId: null, courseChats: [] });
  const root = createRootRoute({
    component: () => (
      <AppLayout>
        <Outlet />
      </AppLayout>
    ),
  });
  const chat = createRoute({
    getParentRoute: () => root,
    path: "/chat/program",
    component: () => <ChatScreen room={{ kind: "program" }} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([chat]),
    history: createMemoryHistory({ initialEntries: ["/chat/program"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  if (muted) await screen.findByText("You're muted in chat");
  else await screen.findByLabelText("Message");
  await screen.findByText(new RegExp(`Message ${items.length - 1} `));
}

const WIDTHS = [320, 360, 390, 430];

describe.each(PHONES.filter((p) => WIDTHS.includes(p.width)))(
  "Chat on $name ($width px)",
  (phone) => {
    it("fills the screen without scrolling the page, with the composer on screen", async () => {
      await onPhone(phone);
      await renderChat();
      const doc = document.documentElement;
      expect(doc.scrollHeight).toBeLessThanOrEqual(doc.clientHeight);
      expect(sidewaysOverflow()).toEqual([]);
      const box = screen.getByLabelText("Message").getBoundingClientRect();
      expect(box.bottom).toBeLessThanOrEqual(doc.clientHeight);
      expect(box.top).toBeGreaterThanOrEqual(0);
      // The floating tab bar steps aside so it never covers the composer.
      const nav = document.querySelector("nav[aria-label=Main]")!;
      expect(getComputedStyle(nav).display).toBe("none");
    });
  },
);

describe("The composer when a mute starts or ends", () => {
  it("is exactly as tall muted as it is ready to type, so nothing above it moves", async () => {
    await onPhone(PHONES[4]);
    await renderChat();
    const ready = screen.getByLabelText("Message").closest(".border-t")!.getBoundingClientRect();
    cleanup();
    muted = { until: null, reason: "A reason long enough to need a second line of text here" };
    await renderChat();
    const note = (await screen.findByText("You're muted in chat")).closest(".border-t")!;
    expect(note.getBoundingClientRect().height).toBe(ready.height);
  });
});

describe("Chat with few messages", () => {
  it("keeps them against the composer, and gives the page no scrollbar strip", async () => {
    await onPhone(PHONES[4]);
    items = allItems.slice(0, 2);
    await renderChat();
    const composer = screen.getByLabelText("Message").closest("form")!.getBoundingClientRect();
    const lastText = screen.getByText(/Message 1 /).getBoundingClientRect();
    expect(composer.top - lastText.bottom).toBeLessThan(80);
    expect(document.documentElement.style.scrollbarGutter).toBe("auto");
  });
});
