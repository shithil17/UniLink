// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Me } from "../../../shared/schemas/auth";
import type { ChatMessage } from "../../../shared/schemas/chat";
import { ChatScreen } from "./ChatScreen";

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast", () => ({
  toast: Object.assign((m: string) => toasts.info(m), toasts),
}));

const NOW = Date.now();
const ME: Me = {
  username: "me_user",
  role: "student",
  admissionYear: 22,
  programCode: "42",
  mustChangePassword: false,
};
const CID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const msg = (id: number, body = `message ${id}`): ChatMessage => ({
  id,
  clientId: CID(id),
  username: "alice",
  body,
  createdAt: NOW - (100 - id) * 60_000,
  expiresAt: NOW + 86_400_000,
  replyTo: null,
  reactions: [],
  myReaction: null,
  attachments: [],
});

class IdleSocket {
  static OPEN = 1;
  readyState = 0;
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The ids in the room, ascending; pages are PAGE long, newest first. */
let ids: number[];
let notificationsOff: boolean | undefined;
let olderFails: boolean;
let mentionRooms: string[];
let onSwitch: (on: boolean) => Response;
const reads: string[] = [];
const switches: boolean[] = [];
const messageUrls: string[] = [];
const PAGE = 3;
const scrolled: string[] = [];

beforeEach(() => {
  ids = [1, 2, 3, 4, 5, 6, 7, 8];
  notificationsOff = false;
  olderFails = false;
  mentionRooms = [];
  onSwitch = (on) => json(200, { on });
  reads.length = 0;
  switches.length = 0;
  messageUrls.length = 0;
  scrolled.length = 0;
  for (const t of [toasts.error, toasts.info, toasts.success]) t.mockClear();
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.getAttribute("data-message-id") ?? "?");
  };
  vi.stubGlobal("WebSocket", IdleSocket);
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "GET" && url.startsWith("/api/chat/messages")) {
        messageUrls.push(url);
        const cursor = new URL(url, "http://x").searchParams.get("cursor");
        if (cursor && olderFails) return json(500, { error: "server_error", message: "Down" });
        const below = cursor ? ids.filter((i) => i < Number(cursor)) : ids;
        const page = below.slice(-PAGE).reverse();
        const rest = below.length > PAGE;
        return json(200, {
          room: {
            kind: "course",
            code: "CSE327",
            name: "CSE327",
            ...(notificationsOff === undefined ? {} : { notificationsOff }),
          },
          muted: null,
          items: page.map((i) => msg(i)),
          nextCursor: rest ? String(page.at(-1)) : null,
        });
      }
      if (method === "GET" && url === "/api/inbox/unread-count") {
        return json(200, { count: 1, chatLatestId: null, courseChats: [], mentionRooms });
      }
      if (method === "POST" && url.startsWith("/api/chat/rooms/read")) {
        reads.push(url);
        return json(200, { updated: 1 });
      }
      if (method === "PUT" && url.startsWith("/api/chat/rooms/notifications")) {
        const { on } = JSON.parse(init?.body as string) as { on: boolean };
        switches.push(on);
        return onSwitch(on);
      }
      return json(404, {});
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderRoom(search = "") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["me"], ME);
  const root = createRootRoute();
  const course = createRoute({
    getParentRoute: () => root,
    path: "/chat/course/$code",
    validateSearch: z.object({ message: z.number().int().positive().optional().catch(undefined) }),
    component: function Room() {
      const { code } = course.useParams();
      const { message } = course.useSearch();
      return <ChatScreen key={code} room={{ kind: "course", code }} focusMessage={message} />;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([course]),
    history: createMemoryHistory({ initialEntries: [`/chat/course/CSE327${search}`] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole("log", { name: "Messages" });
  return router;
}

const searchOf = (router: { state: { location: { search: unknown } } }) =>
  router.state.location.search as { message?: number };

describe("opening a room at a linked message", () => {
  it("scrolls to a message on the first page, marks and focuses it, then takes the parameter off", async () => {
    const router = await renderRoom("?message=7");
    await waitFor(() => expect(scrolled).toEqual(["7"]));
    expect(document.activeElement?.getAttribute("data-message-id")).toBe("7");
    await waitFor(() => expect(searchOf(router).message).toBeUndefined());
    expect(toasts.info).not.toHaveBeenCalled();
    // Another resync or render does not run it again.
    await new Promise((r) => setTimeout(r, 50));
    expect(scrolled).toEqual(["7"]);
  });

  it("loads older pages until it finds a message that is not on the first page", async () => {
    await renderRoom("?message=1");
    await waitFor(() => expect(scrolled).toEqual(["1"]));
    // 8 messages in pages of 3: the first page plus two older ones.
    expect(messageUrls.filter((u) => u.includes("cursor="))).toHaveLength(2);
  });

  it("says the message is gone when the loaded range passes its id, and leaves the room at the bottom", async () => {
    ids = [1, 3, 4, 5, 6, 7, 8];
    const router = await renderRoom("?message=2");
    await waitFor(() => expect(toasts.info).toHaveBeenCalledTimes(1));
    expect(String(toasts.info.mock.calls[0][0])).toMatch(/gone/i);
    expect(scrolled).toEqual([]);
    await waitFor(() => expect(searchOf(router).message).toBeUndefined());
  });

  it('stops after one failed older page: one failure toast, no "gone", the parameter cleared', async () => {
    olderFails = true;
    const router = await renderRoom("?message=1");
    await waitFor(() => expect(searchOf(router).message).toBeUndefined());
    await new Promise((r) => setTimeout(r, 100));
    expect(messageUrls.filter((u) => u.includes("cursor="))).toHaveLength(1);
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(String(toasts.error.mock.calls[0][0])).toMatch(/Older messages/);
    expect(toasts.info).not.toHaveBeenCalled();
    expect(scrolled).toEqual([]);
  });

  it("opens the plain room with no parameter, and when the parameter is not an id", async () => {
    await renderRoom("?message=abc");
    await screen.findByText("message 8");
    expect(scrolled).toEqual([]);
    expect(toasts.info).not.toHaveBeenCalled();
  });

  it("runs again for a second link to the same room, and not for the same one twice by itself", async () => {
    const router = await renderRoom("?message=7");
    await waitFor(() => expect(scrolled).toEqual(["7"]));
    await waitFor(() => expect(searchOf(router).message).toBeUndefined());
    await router.navigate({
      to: "/chat/course/$code",
      params: { code: "CSE327" },
      search: { message: 6 },
    });
    await waitFor(() => expect(scrolled).toEqual(["7", "6"]));
    await waitFor(() => expect(searchOf(router).message).toBeUndefined());
  });
});

describe("the notifications switch", () => {
  const bell = () => screen.findByRole("button", { name: "Notifications for CSE327" });

  it("flips at once, tells what it did, and never says mute", async () => {
    await renderRoom();
    const button = await bell();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-pressed")).toBe("false"));
    await waitFor(() => expect(switches).toEqual([false]));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    const text = String(toasts.success.mock.calls[0][0]);
    expect(text).toContain("CSE327");
    expect(text.toLowerCase()).not.toContain("mute");
    expect(text).toContain("unread dot");
    fireEvent.click(button);
    await waitFor(() => expect(switches).toEqual([false, true]));
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  it("puts the switch back and says why when the server refuses", async () => {
    onSwitch = () => json(429, { error: "rate_limited", message: "Too many changes. Try later." });
    await renderRoom();
    const button = await bell();
    fireEvent.click(button);
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  it("starts off when the room says notifications are off, and is absent without a switch", async () => {
    notificationsOff = true;
    await renderRoom();
    expect((await bell()).getAttribute("aria-pressed")).toBe("false");
    cleanup();
    notificationsOff = undefined;
    await renderRoom();
    expect(screen.queryByRole("button", { name: /Notifications for/ })).toBeNull();
  });
});

describe("reading the room's mention on opening", () => {
  it("reads it once when the unread answer lists this room", async () => {
    mentionRooms = ["CSE327"];
    await renderRoom();
    await waitFor(() => expect(reads).toEqual(["/api/chat/rooms/read?course=CSE327"]));
    await new Promise((r) => setTimeout(r, 50));
    expect(reads).toHaveLength(1);
  });

  it("makes no call when there is no unread mention for the room", async () => {
    mentionRooms = ["CSE115"];
    await renderRoom();
    await screen.findByText("message 8");
    await new Promise((r) => setTimeout(r, 50));
    expect(reads).toEqual([]);
  });
});
