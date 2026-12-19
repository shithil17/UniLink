// @vitest-environment happy-dom
import "@/index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { Me } from "../../shared/schemas/auth";
import { routeTree } from "../routeTree.gen";

vi.mock("@/components/pwa/UpdatePrompt", () => ({ UpdatePrompt: () => null }));
vi.mock("@/components/pwa/InstallHint", () => ({ InstallHint: () => null }));

const me: Me = {
  username: "mod_1",
  role: "mod",
  admissionYear: 22,
  programCode: "42",
  mustChangePassword: false,
};

class IdleSocket {
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(path: string) {
  vi.stubGlobal("WebSocket", IdleSocket);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = url.startsWith("/api/chat/messages")
        ? {
            room: { kind: "course", code: "CSE225", name: "CSE225" },
            muted: null,
            items: [],
            nextCursor: null,
          }
        : url.startsWith("/api/chat/rooms")
          ? { rooms: [], programs: [], courses: [] }
          : { count: 0, chatLatestId: null, courseChats: [] };
      return new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
      });
    }),
  );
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
  await vi.waitFor(() => expect(router.state.status).toBe("idle"));
  await screen.findAllByRole("heading");
  return router;
}

describe("chat routes", () => {
  it("sends an old /chat?program= link to the program room, keeping the program", async () => {
    const router = await open("/chat?program=54");
    expect(router.state.location.pathname).toBe("/chat/program");
    expect(router.state.location.search).toEqual({ program: "54" });
  });

  it("opens the list at /chat", async () => {
    const router = await open("/chat");
    expect(router.state.location.pathname).toBe("/chat");
    expect(screen.getByRole("heading", { level: 1, name: "Chat" })).toBeTruthy();
  });

  it("opens a lab's course address as its theory course's room, at the canonical address", async () => {
    const router = await open("/chat/course/cse225L");
    expect(router.state.location.pathname).toBe("/chat/course/CSE225");
  });
});
