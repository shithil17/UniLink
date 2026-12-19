// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ApiError } from "@/lib/api";
import type { ChatRoomSel } from "@/lib/chatRoute";
import { PhotoEncodeError } from "@/lib/imageEncode";
import type { Me } from "../../../shared/schemas/auth";
import type { ChatAttachment, ChatMessage } from "../../../shared/schemas/chat";
import { ChatScreen } from "./ChatScreen";

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast", () => ({
  toast: Object.assign((m: string) => toasts.info(m), toasts),
}));

const up = vi.hoisted(() => ({ start: vi.fn(), send: vi.fn(), encode: vi.fn() }));
vi.mock("@/lib/chatFiles", async (original) => ({
  ...(await original<typeof import("@/lib/chatFiles")>()),
  startChatUpload: up.start,
  sendChatUpload: up.send,
}));
vi.mock("@/lib/imageEncode", async (original) => ({
  ...(await original<typeof import("@/lib/imageEncode")>()),
  encodePhoto: up.encode,
}));

const NOW = Date.now();
const ME: Me = {
  username: "me_user",
  role: "student",
  admissionYear: 22,
  programCode: "42",
  mustChangePassword: false,
};
const COURSE: ChatRoomSel = { kind: "course", code: "CSE225" };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

class IdleSocket {
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

type Posted = { body: string; clientId: string; fileIds?: number[] };
let posts: Posted[];
let onPost: (body: Posted) => Response;
let nextId: number;
/** Every upload the fake server stored, so a send can answer with the files it carries. */
let everStored: ChatAttachment[];

const stored = (over: Partial<ChatAttachment> = {}): ChatAttachment => {
  const file = makeStored(over);
  everStored.push(file);
  return file;
};
const makeStored = (over: Partial<ChatAttachment>): ChatAttachment => ({
  id: nextId++,
  kind: "file",
  name: "notes.pdf",
  size: 2048,
  contentType: "application/pdf",
  width: null,
  height: null,
  durationMs: null,
  ...over,
});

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
      attachments: everStored.filter((a) => body.fileIds?.includes(a.id)),
    } satisfies ChatMessage,
  });

/** The upload being sent right now, for a test to move or end. */
type Running = {
  file: ChatAttachment;
  progress: (fraction: number) => void;
  done: () => void;
  fail: (err: unknown) => void;
  signal: AbortSignal | undefined;
};
let running: Running[];

beforeEach(() => {
  posts = [];
  running = [];
  nextId = 1;
  everStored = [];
  onPost = (body) => published(body);
  toasts.error.mockClear();
  toasts.info.mockClear();
  up.start.mockReset();
  up.send.mockReset();
  up.encode.mockReset();
  up.start.mockImplementation(async (_code: string, init: { name: string; size: number }) => ({
    id: nextId,
    kind: "file",
    name: init.name,
    size: init.size,
    contentType: "application/pdf",
    uploadUrl: "/api/chat/uploads/1",
    expiresAt: NOW + 3_600_000,
  }));
  up.send.mockImplementation(
    (
      intent: { name: string; kind: ChatAttachment["kind"]; size: number },
      _body: Blob,
      progress: (f: number) => void,
      signal?: AbortSignal,
    ) =>
      new Promise<ChatAttachment>((resolve, reject) => {
        const file = stored({ name: intent.name, kind: intent.kind, size: intent.size });
        signal?.addEventListener("abort", () => reject(new DOMException("x", "AbortError")));
        running.push({
          file,
          progress,
          done: () => resolve(file),
          fail: reject,
          signal,
        });
      }),
  );
  vi.stubGlobal("WebSocket", IdleSocket);
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:photo", revokeObjectURL: () => {} }),
  );
  vi.stubGlobal("matchMedia", (q: string) => ({
    // A mouse and keyboard: Enter sends.
    matches: q === "(pointer: fine)",
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "GET" && url.startsWith("/api/chat/messages")) {
        const course = url.includes("course=");
        return json(200, {
          room: course
            ? { kind: "course", code: "CSE225", name: "CSE225" }
            : { kind: "program", code: "42", name: "BS in CSE" },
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
  vi.unstubAllGlobals();
});

async function renderRoom(room: ChatRoomSel = COURSE) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["me"], ME);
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
  await screen.findByLabelText("Message");
}

const pdf = (name = "notes.pdf") => new File(["%PDF-"], name, { type: "application/pdf" });
const pick = (...files: File[]) =>
  fireEvent.change(screen.getByTestId("attach-input"), { target: { files } });
const sendButton = () =>
  screen.getByRole("button", { name: /^Send message$|waits for the uploads|Retry or remove/ });
const field = () => screen.getByLabelText("Message") as HTMLTextAreaElement;
const rows = () =>
  within(screen.getByRole("list", { name: "Files to send" })).getAllByRole("listitem");

describe("the composer's attach button", () => {
  it("is there in a course room and not in a program room", async () => {
    await renderRoom(COURSE);
    expect(screen.getByRole("button", { name: "Attach files" })).toBeTruthy();
    cleanup();
    await renderRoom({ kind: "program" });
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    expect(screen.queryByTestId("attach-input")).toBeNull();
  });
});

describe("picking and uploading files", () => {
  it("shows a row with progress, and Send waits for it (button and Enter)", async () => {
    await renderRoom();
    pick(pdf());
    await waitFor(() => expect(running).toHaveLength(1));
    act(() => running[0]!.progress(0.5));
    expect(await screen.findByText(/Uploading 50%/)).toBeTruthy();
    expect(screen.getByText(/check files for your student id/i)).toBeTruthy();
    fireEvent.change(field(), { target: { value: "here you go" } });
    const send = screen.getByRole("button", { name: "Sending waits for the uploads." });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(posts).toHaveLength(0);
    expect(toasts.info).toHaveBeenCalledWith("Sending waits for the uploads.");

    await act(async () => running[0]!.done());
    await waitFor(() => expect((sendButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(sendButton());
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ body: "here you go", fileIds: [running[0]!.file.id] });
  });

  it("sends a message that is only files", async () => {
    await renderRoom();
    pick(pdf());
    await waitFor(() => expect(running).toHaveLength(1));
    await act(async () => running[0]!.done());
    await waitFor(() => expect((sendButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(sendButton());
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ body: "", fileIds: [running[0]!.file.id] });
    // The pending bubble shows the file at once, not an empty text.
    expect(await screen.findByText("notes.pdf")).toBeTruthy();
  });

  it("offers Retry after a failure, sends again to the same set-up, and blocks Send meanwhile", async () => {
    await renderRoom();
    pick(pdf());
    await waitFor(() => expect(running).toHaveLength(1));
    await act(async () => running[0]!.fail(new ApiError(503, { error: "upload_failed" })));
    expect(await screen.findByText(/Didn't upload/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Retry or remove the file that didn't upload." }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry notes.pdf" }));
    await waitFor(() => expect(running).toHaveLength(2));
    // The server kept the first set-up, so it was not asked for another.
    expect(up.start).toHaveBeenCalledTimes(1);
    await act(async () => running[1]!.done());
    await waitFor(() => expect(screen.getByText(/Ready/)).toBeTruthy());
  });

  it("aborts a running upload when it is removed", async () => {
    await renderRoom();
    pick(pdf());
    await waitFor(() => expect(running).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Cancel notes.pdf" }));
    expect(running[0]!.signal!.aborted).toBe(true);
    expect(screen.queryByRole("list", { name: "Files to send" })).toBeNull();
  });

  it("refuses a sixth file with a toast and keeps five", async () => {
    await renderRoom();
    pick(...["a", "b", "c", "d", "e", "f"].map((n) => pdf(`${n}.pdf`)));
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(toasts.error).toHaveBeenCalledWith("You can attach up to 5 files to a message.");
    // Only a couple run at a time.
    await waitFor(() => expect(running).toHaveLength(2));
  });

  it("refuses a type that can't be shared before uploading", async () => {
    await renderRoom();
    pick(new File(["x"], "setup.exe", { type: "application/octet-stream" }));
    expect(toasts.error).toHaveBeenCalled();
    expect(up.start).not.toHaveBeenCalled();
    expect(screen.queryByRole("list", { name: "Files to send" })).toBeNull();
  });

  it("turns a picked image into a WebP photo before uploading it", async () => {
    const blob = new Blob(["webp"], { type: "image/webp" });
    up.encode.mockResolvedValue({ blob, width: 800, height: 600 });
    await renderRoom();
    const image = new File(["png"], "IMG_1.HEIC", { type: "image/heic" });
    pick(image);
    await waitFor(() => expect(running).toHaveLength(1));
    expect(up.encode).toHaveBeenCalledWith(image);
    expect(up.start).toHaveBeenCalledWith("CSE225", {
      kind: "image",
      name: "IMG_1.HEIC",
      size: blob.size,
    });
    expect(up.send.mock.calls[0]![1]).toBe(blob);
  });

  it("uploads nothing when a photo can't be encoded", async () => {
    up.encode.mockRejectedValue(new PhotoEncodeError("That file isn't a photo we can read."));
    await renderRoom();
    pick(new File(["x"], "broken.png", { type: "image/png" }));
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith("broken.png: That file isn't a photo we can read."),
    );
    expect(up.start).not.toHaveBeenCalled();
    expect(up.send).not.toHaveBeenCalled();
    expect(await screen.findByText(/Didn't upload/)).toBeTruthy();
  });
});

describe("a refused or unsent message with files", () => {
  async function sendOneFile(text = "see this") {
    await renderRoom();
    pick(pdf());
    await waitFor(() => expect(running).toHaveLength(1));
    await act(async () => running[0]!.done());
    await waitFor(() => expect(screen.getByText(/Ready/)).toBeTruthy());
    fireEvent.change(field(), { target: { value: text } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(posts).toHaveLength(1));
  }

  it("puts the text and the uploads back when the rules refuse it, and a fixed send reuses them", async () => {
    onPost = () => json(422, { error: "message_refused", message: "Take out the link." });
    await sendOneFile("see http://x.com");
    await waitFor(() => expect(field().value).toBe("see http://x.com"));
    expect(toasts.error).toHaveBeenCalledWith("Take out the link.");
    // The row is back, already uploaded.
    expect(rows()).toHaveLength(1);
    expect(screen.getByText(/Ready/)).toBeTruthy();
    expect(up.start).toHaveBeenCalledTimes(1);

    onPost = (body) => published(body);
    fireEvent.change(field(), { target: { value: "see the notes" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.clientId).not.toBe(posts[0]!.clientId);
    expect(posts[1]!.fileIds).toEqual(posts[0]!.fileIds);
  });

  it("drops the uploads and keeps the text when the server says a file is gone", async () => {
    onPost = () =>
      json(400, { error: "files_unavailable", message: "One of the files isn't ready." });
    await sendOneFile("with a file");
    await waitFor(() => expect(field().value).toBe("with a file"));
    expect(toasts.error).toHaveBeenCalledWith("One of the files isn't ready.");
    expect(screen.queryByRole("list", { name: "Files to send" })).toBeNull();
  });

  it("retries an unsent message with the same client id and the same file ids", async () => {
    onPost = () => {
      throw new TypeError("offline");
    };
    await sendOneFile("flaky");
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.clientId).toBe(posts[0]!.clientId);
    expect(posts[1]!.fileIds).toEqual(posts[0]!.fileIds);
    expect(posts[0]!.fileIds).toHaveLength(1);
  });
});
