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
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AppLayout } from "@/components/layout/AppLayout";
import { ChatScreen } from "@/components/chat/ChatScreen";
import { onPhone, PHONES, sidewaysOverflow } from "@/test/layout";
import type { Me } from "../../shared/schemas/auth";

vi.mock("@/components/pwa/UpdatePrompt", () => ({ UpdatePrompt: () => null }));
vi.mock("@/components/pwa/InstallHint", () => ({ InstallHint: () => null }));

const me = {
  username: "abcdefghij_klmnopqrs",
  role: "student",
  admissionYear: 22,
  programCode: "42",
  mustChangePassword: false,
} as Me;

class IdleSocket {
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

beforeEach(() => {
  vi.stubGlobal("WebSocket", IdleSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
      if (url.startsWith("/api/chat/messages")) {
        return json({
          room: { kind: "course", code: "CSE327", name: "CSE327", notificationsOff: false },
          muted: null,
          items: [],
          nextCursor: null,
        });
      }
      if (init?.method === "PUT") return json({ on: false });
      return new Promise<Response>(() => {});
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderRoom() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } },
  });
  client.setQueryData(["me"], me);
  client.setQueryData(["inbox", "unread-count"], {
    count: 0,
    chatLatestId: null,
    courseChats: [],
    mentionRooms: [],
  });
  const root = createRootRoute({
    component: () => (
      <AppLayout>
        <Outlet />
      </AppLayout>
    ),
  });
  const chat = createRoute({
    getParentRoute: () => root,
    path: "/chat/course/$code",
    component: () => <ChatScreen room={{ kind: "course", code: "CSE327" }} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([chat]),
    history: createMemoryHistory({ initialEntries: ["/chat/course/CSE327"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return screen.findByRole("button", { name: "Notifications for CSE327" });
}

describe.each(PHONES.filter((p) => [320, 360, 390].includes(p.width)))(
  "The course room header on $name ($width px)",
  (phone) => {
    it("fits the back button, the title and a 44px bell, and flipping it moves nothing", async () => {
      await onPhone(phone);
      const bell = await renderRoom();
      const title = screen.getByRole("heading", { level: 1 });
      const back = screen.getByRole("button", { name: "Back" });
      const before = bell.getBoundingClientRect();
      expect(before.width).toBeGreaterThanOrEqual(44);
      expect(before.height).toBeGreaterThanOrEqual(44);
      expect(sidewaysOverflow()).toEqual([]);
      // Title fully visible between the back button and the bell.
      const t = title.getBoundingClientRect();
      expect(t.left).toBeGreaterThanOrEqual(back.getBoundingClientRect().right - 1);
      expect(t.right).toBeLessThanOrEqual(before.left + 1);
      expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
      const titleBefore = t.width;
      fireEvent.click(bell);
      await waitFor(() => expect(bell.getAttribute("aria-pressed")).toBe("false"));
      const after = bell.getBoundingClientRect();
      expect([after.left, after.top, after.width, after.height]).toEqual([
        before.left,
        before.top,
        before.width,
        before.height,
      ]);
      expect(title.getBoundingClientRect().width).toBe(titleBefore);
    });
  },
);
