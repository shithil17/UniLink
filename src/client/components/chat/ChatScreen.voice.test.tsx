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
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { releasePreviews } from "@/lib/chatFiles";
import { installFakeMedia, removeFakeMedia } from "@/test/fakeMedia";
import type { Me } from "../../../shared/schemas/auth";
import type { ChatAttachment, ChatMessage } from "../../../shared/schemas/chat";
import { ChatScreen } from "./ChatScreen";

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: Object.assign((m: string) => toasts.info(m), toasts) }));

const up = vi.hoisted(() => ({ start: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/chatFiles", async (original) => ({
  ...(await original<typeof import("@/lib/chatFiles")>()),
  startChatUpload: up.start,
  sendChatUpload: up.send,
}));

const NOW = Date.now();
const ME: Me = {
  username: "me_user",
  role: "student",
  admissionYear: 22,
  programCode: "42",
  mustChangePassword: false,
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

class IdleSocket {
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

const note: ChatAttachment = {
  id: 31,
  kind: "voice",
  name: "Voice note.m4a",
  size: 4000,
  contentType: "audio/mp4",
  width: null,
  height: null,
  durationMs: 5000,
};

type Posted = { body: string; clientId: string; fileIds?: number[] };
let posts: Posted[];
let onPost: (body: Posted) => Response;
let skew: number;

const published = (body: Posted) =>
  json(201, {
    status: "published",
    message: {
      id: 100,
      clientId: body.clientId,
      username: "me_user",
      body: body.body,
      createdAt: NOW,
      expiresAt: NOW + 86_400_000,
      replyTo: null,
      reactions: [],
      myReaction: null,
      attachments: [note],
    } satisfies ChatMessage,
  });

beforeEach(() => {
  posts = [];
  skew = 0;
  onPost = published;
  toasts.error.mockClear();
  toasts.info.mockClear();
  up.start.mockReset();
  up.send.mockReset();
  up.start.mockResolvedValue({
    ...note,
    uploadUrl: "/api/chat/uploads/31",
    expiresAt: NOW + 3_600_000,
  });
  up.send.mockResolvedValue(note);
  installFakeMedia({ supported: ["audio/mp4"] });
  const real = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => real() + skew);
  vi.stubGlobal("WebSocket", IdleSocket);
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q === "(pointer: fine)",
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }));
  URL.createObjectURL = vi.fn(() => "blob:voice");
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "GET" && url.startsWith("/api/chat/messages")) {
        return json(200, {
          room: { kind: "course", code: "CSE225", name: "CSE225" },
          muted: null,
          items: [],
          nextCursor: null,
        });
      }
      if (method === "POST") {
        const body = JSON.parse(init?.body as string) as Posted;
        posts.push(body);
        return onPost(body);
      }
      return json(404, {});
    }),
  );
});
afterEach(() => {
  cleanup();
  releasePreviews();
  removeFakeMedia();
  vi.restoreAllMocks();
});

async function renderRoom() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["me"], ME);
  const root = createRootRoute({
    component: () => <ChatScreen room={{ kind: "course", code: "CSE225" }} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: "/chat" })]),
    history: createMemoryHistory({ initialEntries: ["/chat"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByLabelText("Message");
}

async function recordAndSend() {
  await renderRoom();
  fireEvent.click(screen.getByRole("button", { name: "Record a voice note" }));
  const stop = await screen.findByRole("button", { name: "Stop recording" });
  skew += 5000;
  fireEvent.click(stop);
  fireEvent.click(await screen.findByRole("button", { name: "Send voice note" }));
  await waitFor(() => expect(posts).toHaveLength(1));
}

describe("sending a voice note in a course room", () => {
  it("posts one message with no text and the one stored file, shown as a player", async () => {
    await recordAndSend();
    expect(posts[0]).toMatchObject({ body: "", fileIds: [31] });
    const bubble = await screen.findByRole("group", { name: "Voice note, 5 seconds" });
    expect(bubble).toBeTruthy();
    // The recording stays on this device: playing it asks the server for nothing.
    expect(
      vi.mocked(fetch).mock.calls.filter(([u]) => typeof u === "string" && u.includes("/files/")),
    ).toEqual([]);
  });

  it("puts a refused note back in review, and sending it again reuses the upload", async () => {
    onPost = () => json(422, { error: "message_refused", message: "Wait a moment." });
    await recordAndSend();
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Wait a moment."));
    expect(await screen.findByRole("button", { name: "Send voice note" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Files to send" })).toBeNull();
    expect(
      screen.queryByRole("group", { name: /Voice note, 5 seconds/ })?.closest("li"),
    ).toBeNull();

    onPost = published;
    fireEvent.click(screen.getByRole("button", { name: "Send voice note" }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ body: "", fileIds: [31] });
    expect(posts[1]!.clientId).not.toBe(posts[0]!.clientId);
    expect(up.start).toHaveBeenCalledTimes(1);
    expect(up.send).toHaveBeenCalledTimes(1);
  });

  it("shows the muted note and drops the voice note when the server says the sender is muted", async () => {
    onPost = () =>
      json(403, { error: "muted", message: "You're muted.", until: null, reason: "Spam" });
    await recordAndSend();
    expect(await screen.findByText("You're muted in chat")).toBeTruthy();
    expect(toasts.error).toHaveBeenCalledWith("You're muted.");
    expect(screen.queryByRole("button", { name: "Send voice note" })).toBeNull();
  });

  it("offers Retry on an unsent voice note, with the same client id and file", async () => {
    onPost = () => {
      throw new TypeError("offline");
    };
    await recordAndSend();
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual(posts[0]);
  });
});
