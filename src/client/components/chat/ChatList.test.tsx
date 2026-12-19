// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { markChatRead } from "@/lib/chatUnread";
import type { Me } from "../../../shared/schemas/auth";
import { ChatList } from "./ChatList";

const NOW = Date.now();
const ME: Me = {
  username: "me_user",
  role: "student",
  admissionYear: 22,
  programCode: "42",
  mustChangePassword: false,
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const latest = (id: number, username: string, preview: string, ago = 60_000) => ({
  id,
  username,
  preview,
  createdAt: NOW - ago,
  expiresAt: NOW + 86_400_000,
});

let rooms: unknown[];
let failRooms: boolean;
let poll: { count: number; chatLatestId: number | null; courseChats: unknown[] };

beforeEach(() => {
  failRooms = false;
  rooms = [];
  poll = { count: 0, chatLatestId: null, courseChats: [] };
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.startsWith("/api/chat/rooms/browse")) {
        return json({ programs: [{ programCode: "42", programName: "BS in CSE" }], courses: [] });
      }
      if (url.startsWith("/api/chat/rooms")) {
        return failRooms ? new Response("{}", { status: 500 }) : json({ rooms });
      }
      if (url.startsWith("/api/inbox/unread-count")) return json(poll);
      return new Response("{}", { status: 404 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function renderList(me: Me = ME, path = "/chat") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], me);
  const root = createRootRoute({ component: ChatList });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/chat" }),
      createRoute({ getParentRoute: () => root, path: "/chat/program" }),
      createRoute({ getParentRoute: () => root, path: "/chat/course/$code" }),
      createRoute({ getParentRoute: () => root, path: "/routine" }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "Chat" });
  return router;
}

const program = { kind: "program", code: "42", name: "BS in CSE", latest: null };
const course = (code: string, l: ReturnType<typeof latest> | null) => ({
  kind: "course",
  code,
  name: code,
  latest: l,
});

describe("ChatList", () => {
  it("shows the program room first, then the courses in the server's order, each with a preview", async () => {
    rooms = [
      course("MAT120", latest(5, "alice", "see you")),
      program,
      course("CSE225", latest(4, "me_user", "thanks")),
    ];
    await renderList();
    const links = await screen.findAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      "/chat/program",
      "/chat/course/MAT120",
      "/chat/course/CSE225",
    ]);
    expect(within(links[0]).getByText("BS in CSE")).toBeTruthy();
    expect(within(links[0]).getByText("No messages yet")).toBeTruthy();
    expect(within(links[1]).getByText("alice: see you")).toBeTruthy();
    expect(within(links[2]).getByText("You: thanks")).toBeTruthy();
  });

  it("hides an expired preview and shows no time for it", async () => {
    rooms = [course("CSE225", { ...latest(4, "alice", "old news"), expiresAt: NOW - 1 })];
    await renderList();
    await screen.findByText("No messages yet");
    expect(screen.queryByText(/old news/)).toBeNull();
  });

  it("marks a room unread in words and a dot, and clears it once read", async () => {
    rooms = [program, course("CSE225", latest(9, "alice", "hello"))];
    poll = { count: 0, chatLatestId: null, courseChats: [{ code: "CSE225", latestId: 9 }] };
    await renderList();
    const row = (await screen.findByRole("link", { name: /CSE225/ })) as HTMLElement;
    await screen.findByTestId("room-dot");
    expect(within(row).getByText(/Unread\./)).toBeTruthy();
    expect(screen.getAllByTestId("room-dot")).toHaveLength(1);
    markChatRead("me_user", 9, { kind: "course", code: "CSE225" });
    await vi.waitFor(() => expect(screen.queryByTestId("room-dot")).toBeNull());
  });

  it("keeps the program room's read mark separate from the course rooms'", async () => {
    rooms = [program, course("CSE225", latest(9, "alice", "hello"))];
    poll = { count: 0, chatLatestId: 8, courseChats: [{ code: "CSE225", latestId: 9 }] };
    markChatRead("me_user", 9, { kind: "course", code: "CSE225" });
    await renderList();
    await screen.findByTestId("room-dot");
    const dots = screen.getAllByTestId("room-dot");
    expect(dots).toHaveLength(1);
    expect(screen.getByRole("link", { name: /BS in CSE/ }).contains(dots[0])).toBe(true);
  });

  it("marks the open room with aria-current and gives it no dot", async () => {
    rooms = [program, course("CSE225", latest(9, "alice", "hello"))];
    poll = { count: 0, chatLatestId: null, courseChats: [{ code: "CSE225", latestId: 9 }] };
    await renderList(ME, "/chat/course/CSE225");
    const row = await screen.findByRole("link", { name: /CSE225/ });
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(screen.queryByTestId("room-dot")).toBeNull();
    expect(screen.getByRole("link", { name: /BS in CSE/ }).getAttribute("aria-current")).toBeNull();
  });

  it("with no courses shows the program room and a way to the routine", async () => {
    rooms = [program];
    await renderList();
    const add = await screen.findByRole("link", { name: "Add your classes to open their chats" });
    expect(add.getAttribute("href")).toBe("/routine");
    expect(screen.getByRole("link", { name: /BS in CSE/ })).toBeTruthy();
  });

  it("drops the routine link once there is a course room", async () => {
    rooms = [program, course("CSE225", null)];
    await renderList();
    await screen.findByRole("link", { name: /CSE225/ });
    expect(screen.queryByText("Add your classes to open their chats")).toBeNull();
  });

  it("says the chats did not load and offers Retry", async () => {
    failRooms = true;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["me"], ME);
    const root = createRootRoute({ component: ChatList });
    const router = createRouter({
      routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: "/chat" })]),
      history: createMemoryHistory({ initialEntries: ["/chat"] }),
    });
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("The chats didn't load")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("gives no Browse rooms button to a student, and one to a mod that opens the picker", async () => {
    rooms = [program];
    await renderList();
    expect(screen.queryByRole("button", { name: /Browse rooms/ })).toBeNull();
    cleanup();
    await renderList({ ...ME, username: "mod_1", role: "mod" });
    fireEvent.click(await screen.findByRole("button", { name: /Browse rooms/ }));
    expect(await screen.findByLabelText("Search rooms")).toBeTruthy();
  });

  it("shows an admin without a program no program room, only the picker", async () => {
    rooms = [];
    await renderList({ ...ME, username: "root", role: "admin", programCode: null });
    expect(await screen.findByText("Pick a room")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("button", { name: /Browse rooms/ })).toBeTruthy();
  });
});
