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
import type { Me } from "../../../shared/schemas/auth";
import type { ChatMessage, ChatRoomRef } from "../../../shared/schemas/chat";
import type { ChatRoomSel } from "@/lib/chatRoute";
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

function msg(
  id: number,
  username: string,
  body: string,
  over: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    clientId: CID(id),
    username,
    body,
    createdAt: NOW - (10 - id) * 60_000,
    expiresAt: NOW + 86_400_000,
    replyTo: null,
    reactions: [],
    myReaction: null,
    attachments: [],
    ...over,
  };
}

/** The sockets the screen opens never connect; the HTTP side is what these cases drive. */
class IdleSocket {
  static OPEN = 1;
  readyState = 0;
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

type Handler = (body: Record<string, unknown>) => Response | Promise<Response>;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let items: ChatMessage[];
/** What the room list answers; a 404 is a course room the person is not in. */
let roomRef: ChatRoomRef;
let denied: boolean;
let muted: { until: number | null; reason: string } | null;
let onPost: Handler;
const posts: Array<Record<string, unknown>> = [];
const deletes: string[] = [];
const puts: Array<{ url: string; reaction: string | null }> = [];
/** Answers a reaction request; the default confirms what was asked for. */
let onPut: (reaction: string | null) => Response | Promise<Response>;

beforeEach(() => {
  items = [];
  roomRef = { kind: "program", code: "42", name: "BS in Computer Science & Engineering" };
  denied = false;
  muted = null;
  posts.length = 0;
  deletes.length = 0;
  puts.length = 0;
  onPut = (reaction) =>
    json(200, {
      reactions: reaction ? [{ reaction, count: 1 }] : [],
      myReaction: reaction,
    });
  toasts.error.mockClear();
  toasts.info.mockClear();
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
        if (denied) return json(404, { error: "not_found", message: "Not found" });
        return json(200, {
          room: roomRef,
          muted,
          items: [...items].reverse(),
          nextCursor: null,
        });
      }
      if (method === "GET" && url.startsWith("/api/chat/rooms/browse")) {
        return json(200, {
          courses: [],
          programs: [
            { programCode: "42", programName: "BS in Computer Science & Engineering" },
            { programCode: "50", programName: "MS in Computer Science & Engineering" },
          ],
        });
      }
      if (method === "GET" && /^\/api\/mod\/chat\/messages\/\d+\/author/.test(url)) {
        return json(200, {
          id: 77,
          username: "alice",
          role: "student",
          bannedAt: null,
          mustChangePassword: false,
          createdAt: 1,
          probingFlaggedAt: null,
          postingBlockedUntil: null,
          mute: null,
        });
      }
      if (method === "POST") {
        const body = JSON.parse(init?.body as string);
        posts.push(body);
        return onPost(body);
      }
      if (method === "PUT") {
        const { reaction } = JSON.parse(init?.body as string) as { reaction: string | null };
        puts.push({ url, reaction });
        return onPut(reaction);
      }
      if (method === "DELETE") {
        deletes.push(url);
        return json(200, { ok: true });
      }
      return json(404, {});
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderChat(me: Me = ME, room: ChatRoomSel = { kind: "program" }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["me"], me);
  const root = createRootRoute({ component: () => <ChatScreen room={room} /> });
  const router = createRouter({
    routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: "/chat" })]),
    history: createMemoryHistory({ initialEntries: ["/chat"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole("log", { name: "Messages" }).catch(() => null);
}

const composer = () => screen.getByLabelText("Message") as HTMLTextAreaElement;
async function write(text: string) {
  const box = await screen.findByLabelText("Message");
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
}

describe("ChatScreen sending", () => {
  it("shows the message at once as sending, then once when the server answers", async () => {
    items = [msg(1, "alice", "hi")];
    let release: (r: Response) => void = () => {};
    onPost = () => new Promise<Response>((r) => (release = r));
    await renderChat();
    await screen.findByText("hi");
    await write("hello there");
    expect(await screen.findByText("Sending…")).toBeTruthy();
    release(
      json(201, {
        status: "published",
        message: msg(2, "me_user", "hello there", { clientId: String(posts[0]!.clientId) }),
      }),
    );
    await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
    expect(screen.getAllByText("hello there")).toHaveLength(1);
  });

  it("keeps an unsent message with Retry, and retries with the same client id", async () => {
    onPost = () => {
      throw new TypeError("offline");
    };
    await renderChat();
    await write("lost message");
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText("Not sent")).toBeTruthy();
    onPost = (body) =>
      json(201, {
        status: "published",
        message: msg(5, "me_user", String(body.body), { clientId: String(body.clientId) }),
      });
    fireEvent.click(retry);
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.clientId).toBe(posts[0]!.clientId);
    await waitFor(() => expect(screen.queryByText("Not sent")).toBeNull());
    expect(screen.getAllByText("lost message")).toHaveLength(1);
  });

  it("toasts a refusal, drops the bubble and puts the text back in the composer", async () => {
    onPost = () => json(422, { error: "message_refused", message: "Take out the phone number." });
    await renderChat();
    await write("call 0123456789");
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Take out the phone number."));
    await waitFor(() => expect(composer().value).toBe("call 0123456789"));
    expect(screen.queryByText("Sending…")).toBeNull();
    // Fixing it and sending again is a new message, not a retry.
    onPost = (body) =>
      json(201, { status: "published", message: msg(7, "me_user", String(body.body)) });
    fireEvent.change(composer(), { target: { value: "call me" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.clientId).not.toBe(posts[0]!.clientId);
  });
});

describe("ChatScreen messages", () => {
  it("highlights a message that mentions the viewer", async () => {
    items = [msg(1, "alice", "hey @me_user look"), msg(2, "bob", "no mention here")];
    await renderChat();
    await screen.findByText("Mentioned you");
    expect(screen.getAllByText("Mentioned you")).toHaveLength(1);
  });

  it("shows a reply to a message that is gone as unavailable", async () => {
    items = [msg(2, "bob", "agreed", { replyTo: { id: 1, message: null } })];
    await renderChat();
    expect(await screen.findByText("Message unavailable")).toBeTruthy();
  });

  it("offers Delete on the viewer's own message only", async () => {
    items = [msg(1, "alice", "from alice"), msg(2, "me_user", "from me")];
    await renderChat();
    await screen.findByText("from me");
    fireEvent.click(screen.getByRole("button", { name: /Message actions, from alice/ }));
    await screen.findByText("Reply");
    expect(screen.queryByText("Delete")).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Reply")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Message actions, your message/ }));
    expect(await screen.findByText("Delete")).toBeTruthy();
    fireEvent.click(screen.getByText("Delete"));
    const confirm = await screen.findByRole("button", { name: "Delete" });
    fireEvent.click(confirm);
    await waitFor(() => expect(deletes).toEqual([`/api/chat/messages/2`]));
    await waitFor(() => expect(screen.queryByText("from me")).toBeNull());
  });
});

describe("ChatScreen muted", () => {
  it("swaps the composer for the mute notice, at the same place", async () => {
    muted = { until: null, reason: "Spam" };
    await renderChat();
    await screen.findByText(/Spam/);
    expect(screen.queryByLabelText("Message")).toBeNull();
    expect(screen.getByText("You're muted in chat")).toBeTruthy();
  });
});

describe("ChatScreen reactions", () => {
  const like = {
    reactions: [{ reaction: "like" as const, count: 1 }],
    myReaction: "like" as const,
  };

  it("picks a reaction from the actions sheet and shows it as a chip", async () => {
    items = [msg(1, "alice", "hello")];
    await renderChat();
    await screen.findByText("hello");
    fireEvent.click(screen.getByRole("button", { name: /Message actions, from alice/ }));
    const love = await screen.findByRole("button", { name: "Love" });
    expect(love.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(love);
    await waitFor(() =>
      expect(puts).toEqual([{ url: "/api/chat/messages/1/reaction", reaction: "love" }]),
    );
    const chip = await screen.findByRole("button", { name: "Love, 1" });
    expect(chip.getAttribute("aria-pressed")).toBe("true");
  });

  it("a tap on my chip removes it, and on another chip swaps it", async () => {
    items = [
      msg(1, "alice", "hello", {
        ...like,
        reactions: [
          { reaction: "like", count: 1 },
          { reaction: "wow", count: 2 },
        ],
      }),
    ];
    await renderChat();
    fireEvent.click(await screen.findByRole("button", { name: "Wow, 2" }));
    await waitFor(() => expect(puts.at(-1)?.reaction).toBe("wow"));
    // Swapped from like to wow: like is gone, wow counts me.
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Like/ })).toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: /^Wow/ }));
    await waitFor(() => expect(puts.at(-1)?.reaction).toBeNull());
  });

  it("rolls back and toasts the server's message when the request fails", async () => {
    items = [msg(1, "alice", "hello", like)];
    onPut = () => json(429, { error: "rate_limited", message: "Slow down a little." });
    await renderChat();
    fireEvent.click(await screen.findByRole("button", { name: "Like, 1" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Slow down a little."));
    const back = await screen.findByRole("button", { name: "Like, 1" });
    expect(back.getAttribute("aria-pressed")).toBe("true");
  });

  it("toasts instead of sending when muted", async () => {
    muted = { until: null, reason: "Spam" };
    items = [msg(1, "alice", "hello", { ...like, myReaction: null })];
    await renderChat();
    fireEvent.click(await screen.findByRole("button", { name: "Like, 1" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(puts).toEqual([]);
  });

  it("drops a message the server says is gone", async () => {
    items = [msg(1, "alice", "hello", { ...like, myReaction: null })];
    onPut = () => json(404, { error: "not_found", message: "That message is no longer there." });
    await renderChat();
    fireEvent.click(await screen.findByRole("button", { name: "Like, 1" }));
    await waitFor(() => expect(screen.queryByText("hello")).toBeNull());
    expect(toasts.error).toHaveBeenCalled();
  });
});

describe("ChatScreen moderation", () => {
  const MOD: Me = { ...ME, username: "mod_1", role: "mod" };

  it("gives a student Report on someone else's message, no Remove and no room picker", async () => {
    items = [msg(1, "alice", "hi")];
    await renderChat();
    await screen.findByText("hi");
    expect(screen.queryByRole("button", { name: /Change room/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Message actions, from alice/ }));
    expect(await screen.findByRole("button", { name: "Report" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove message" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mute in chat" })).toBeNull();
  });

  it("gives a mod Remove and, once the author is known, Mute", async () => {
    items = [msg(1, "alice", "hi")];
    await renderChat(MOD);
    await screen.findByText("hi");
    fireEvent.click(screen.getByRole("button", { name: /Message actions, from alice/ }));
    expect(await screen.findByRole("button", { name: "Remove message" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Mute in chat" })).toBeTruthy();
  });

  it("shows a mod the room name as a control that opens the picker", async () => {
    items = [msg(1, "alice", "hi")];
    await renderChat(MOD);
    fireEvent.click(await screen.findByRole("button", { name: /Change room/ }));
    expect(await screen.findByRole("button", { name: /MS in Computer/ })).toBeTruthy();
  });
});

describe("ChatScreen course rooms", () => {
  it("asks for the course room and says messages last 7 days", async () => {
    roomRef = { kind: "course", code: "CSE225", name: "CSE225" };
    items = [msg(1, "alice", "hi class")];
    await renderChat(ME, { kind: "course", code: "CSE225" });
    await screen.findByText("hi class");
    expect(screen.getByText("Messages and files disappear after 7 days")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "CSE225" })).toBeTruthy();
    const urls = vi.mocked(fetch).mock.calls.map((c) => c[0] as string);
    expect(urls.some((u) => u.startsWith("/api/chat/messages?course=CSE225"))).toBe(true);
  });

  it("keeps the 24-hour line in the program room", async () => {
    items = [msg(1, "alice", "hi")];
    await renderChat();
    await screen.findByText("hi");
    expect(screen.getByText("Messages disappear after 24 hours")).toBeTruthy();
  });

  it("says the chat is not open when the room answers 404, with a way to the routine", async () => {
    denied = true;
    await renderChat(ME, { kind: "course", code: "CSE327" });
    expect(await screen.findByText("This chat isn't open to you")).toBeTruthy();
    expect(screen.getByText("It opens when the course is in your routine this term.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open your routine" }).getAttribute("href")).toBe(
      "/routine",
    );
    // No composer, so nothing can be sent to a room that is closed.
    expect(screen.queryByLabelText("Message")).toBeNull();
  });

  it("lands in the same state when a send answers 404, and drops the unsent bubble", async () => {
    roomRef = { kind: "course", code: "CSE225", name: "CSE225" };
    items = [msg(1, "alice", "hi class")];
    onPost = () => json(404, { error: "not_found", message: "Not found" });
    await renderChat(ME, { kind: "course", code: "CSE225" });
    await screen.findByText("hi class");
    await write("anyone there");
    expect(await screen.findByText("This chat isn't open to you")).toBeTruthy();
    expect(screen.queryByText("Not sent")).toBeNull();
  });

  it("a mod's room name opens the picker with course rooms", async () => {
    roomRef = { kind: "course", code: "CSE225", name: "CSE225" };
    items = [msg(1, "alice", "hi")];
    await renderChat({ ...ME, username: "mod_1", role: "mod" }, { kind: "course", code: "CSE225" });
    fireEvent.click(await screen.findByRole("button", { name: "CSE225. Change room" }));
    expect(await screen.findByLabelText("Search rooms")).toBeTruthy();
  });
});
