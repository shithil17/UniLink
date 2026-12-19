// @vitest-environment happy-dom
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vite-plus/test";
import { ApiError } from "@/lib/api";
import { releasePreviews, voiceOf } from "@/lib/chatFiles";
import { installFakeMedia, removeFakeMedia, type FakeMedia } from "@/test/fakeMedia";
import type { ChatAttachment, ChatMessage, ChatMuteState } from "../../../shared/schemas/chat";
import { Composer, type ComposerApi } from "./Composer";

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: Object.assign((m: string) => toasts.info(m), toasts) }));

const up = vi.hoisted(() => ({ start: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/chatFiles", async (original) => ({
  ...(await original<typeof import("@/lib/chatFiles")>()),
  startChatUpload: up.start,
  sendChatUpload: up.send,
}));

/** The second route of these tests, which the generated route tree doesn't know. */
const OTHER = "/other" as "/";

const NOW = Date.now();
const voiceFile = (id = 31): ChatAttachment => ({
  id,
  kind: "voice",
  name: "Voice note.m4a",
  size: 4000,
  contentType: "audio/mp4",
  width: null,
  height: null,
  durationMs: 5000,
});
const original: ChatMessage = {
  id: 12,
  clientId: "00000000-0000-4000-8000-000000000012",
  username: "rafi_2",
  body: "who has the notes",
  createdAt: NOW,
  expiresAt: NOW + 86_400_000,
  replyTo: null,
  reactions: [],
  myReaction: null,
  attachments: [],
};

let media: FakeMedia;
let skew: number;
let onSend: Mock<(body: string, replyToId: number | null, attachments: ChatAttachment[]) => void>;
let setMuted: (m: ChatMuteState | null) => void;
let apiRef: { current: ComposerApi | null };
/** The upload in flight, for a test to move, end or fail. */
let upload: {
  progress: (f: number) => void;
  done: () => void;
  fail: (e: unknown) => void;
  signal: AbortSignal | undefined;
}[];

function Screen({ replyTo = null }: { replyTo?: ChatMessage | null }) {
  const [muted, setMutedState] = useState<ChatMuteState | null>(null);
  useEffect(() => {
    setMuted = setMutedState;
  }, []);
  return (
    <Composer
      me="me_user"
      people={[]}
      muted={muted}
      replyTo={replyTo}
      onCancelReply={() => {}}
      attachTo="CSE225"
      onSend={onSend}
      apiRef={apiRef}
      composerRef={{ current: null }}
    />
  );
}

async function renderComposer(options: { replyTo?: ChatMessage | null; browser?: boolean } = {}) {
  if (options.browser && window.location.pathname !== "/") {
    window.history.pushState({}, "", "/");
  }
  const root = createRootRoute();
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <Screen replyTo={options.replyTo} />,
  });
  const other = createRoute({
    getParentRoute: () => root,
    path: "/other",
    component: () => <p>Somewhere else</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, other]),
    // The real browser history is the one that handles Back, forward and a closing tab.
    history: options.browser
      ? createBrowserHistory()
      : createMemoryHistory({ initialEntries: ["/other", "/"], initialIndex: 1 }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByLabelText("Message");
  return router;
}

beforeEach(() => {
  skew = 0;
  upload = [];
  onSend = vi.fn();
  apiRef = { current: null };
  toasts.error.mockClear();
  toasts.info.mockClear();
  up.start.mockReset();
  up.send.mockReset();
  media = installFakeMedia({ supported: ["audio/mp4"] });
  const real = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => real() + skew);
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q === "(pointer: fine)",
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }));
  URL.createObjectURL = vi.fn(() => "blob:voice");
  URL.revokeObjectURL = vi.fn();
  up.start.mockImplementation(async (_code: string, init: { name: string; size: number }) => ({
    id: 31,
    kind: "voice",
    name: init.name,
    size: init.size,
    contentType: "audio/mp4",
    uploadUrl: "/api/chat/uploads/31",
    expiresAt: NOW + 3_600_000,
  }));
  up.send.mockImplementation(
    (_intent: unknown, _body: Blob, progress: (f: number) => void, signal?: AbortSignal) =>
      new Promise<ChatAttachment>((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("x", "AbortError")));
        upload.push({ progress, done: () => resolve(voiceFile()), fail: reject, signal });
      }),
  );
});
afterEach(() => {
  cleanup();
  releasePreviews();
  removeFakeMedia();
  vi.restoreAllMocks();
});

const mic = () => screen.getByRole("button", { name: "Record a voice note" });
const stopButton = () => screen.findByRole("button", { name: "Stop recording" });

/** Records for `ms` of the monotonic clock and stops into review. */
async function recordFor(ms = 5000) {
  fireEvent.click(mic());
  const stop = await stopButton();
  skew += ms;
  fireEvent.click(stop);
  await screen.findByRole("button", { name: "Send voice note" });
}
const field = () => screen.getByLabelText("Message") as HTMLTextAreaElement;

describe("the mic button", () => {
  it("sits where Send does, and Send takes over once there is text", async () => {
    await renderComposer();
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
    const before = mic();
    fireEvent.change(field(), { target: { value: "hi" } });
    const send = screen.getByRole("button", { name: "Send message" });
    expect(send).toBe(before);
    fireEvent.change(field(), { target: { value: "" } });
    expect(mic()).toBe(before);
  });

  it("is not there when the browser can't record", async () => {
    installFakeMedia({ supported: [] });
    await renderComposer();
    expect(screen.queryByRole("button", { name: "Record a voice note" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send message" })).toBeTruthy();
  });

  it("never asks for the microphone until it is tapped", async () => {
    await renderComposer();
    expect(media.getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(mic());
    await stopButton();
    expect(media.getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("explains a blocked microphone in a toast and stays as it was", async () => {
    removeFakeMedia();
    media = installFakeMedia({ deny: "NotAllowedError" });
    await renderComposer();
    fireEvent.click(mic());
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(expect.stringMatching(/blocked.*Allow it/)),
    );
    expect(mic()).toBeTruthy();
    expect(field()).toBeTruthy();
  });
});

describe("recording and review", () => {
  it("replaces the row while recording and in review: no field, no attach, focus follows", async () => {
    await renderComposer();
    fireEvent.click(mic());
    const stop = await stopButton();
    expect(screen.queryByLabelText("Message")).toBeNull();
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    expect(screen.getByText("Recording")).toBeTruthy();
    expect(document.activeElement).toBe(stop);
    expect(screen.getByRole("status").textContent).toMatch(/Recording started/);
    skew += 3000;
    fireEvent.click(stop);
    const send = await screen.findByRole("button", { name: "Send voice note" });
    expect(send).toBeTruthy();
    expect(screen.getByRole("group", { name: /^Voice note, \d+ seconds?$/ })).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Play voice note" })),
    );
    expect(media.streams[0]?.released).toBe(true);
  });

  it("deleting goes back to the field and puts focus on the mic", async () => {
    await renderComposer();
    await recordFor();
    fireEvent.click(screen.getByRole("button", { name: "Delete voice note" }));
    expect(field()).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(mic()));
    expect(onSend).not.toHaveBeenCalled();
  });

  it("cancelling a recording releases the microphone", async () => {
    await renderComposer();
    fireEvent.click(mic());
    await stopButton();
    fireEvent.click(screen.getByRole("button", { name: "Cancel recording" }));
    expect(media.streams[0]?.released).toBe(true);
    expect(field()).toBeTruthy();
  });

  it("Escape while recording keeps the recording for review instead of destroying it", async () => {
    await renderComposer();
    fireEvent.click(mic());
    const stop = await stopButton();
    skew += 2000;
    fireEvent.keyDown(stop, { key: "Escape" });
    expect(await screen.findByRole("button", { name: "Send voice note" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("button", { name: "Send voice note" }), { key: "Escape" });
    expect(screen.getByRole("button", { name: "Send voice note" })).toBeTruthy();
  });

  it("a mute mid-recording stops, releases and discards, and shows the muted note", async () => {
    await renderComposer();
    fireEvent.click(mic());
    await stopButton();
    act(() => setMuted({ until: null, reason: "Spam" }));
    expect(await screen.findByText("You're muted in chat")).toBeTruthy();
    expect(media.streams[0]?.released).toBe(true);
    expect(screen.queryByRole("button", { name: "Stop recording" })).toBeNull();
  });
});

describe("sending", () => {
  it("uploads with progress, then sends one message: empty body, one file id, and the reply", async () => {
    await renderComposer({ replyTo: original });
    expect(screen.getByText("Replying to rafi_2")).toBeTruthy();
    await recordFor(5000);
    expect(screen.getByText("Replying to rafi_2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send voice note" }));
    await waitFor(() => expect(upload).toHaveLength(1));
    expect(up.start).toHaveBeenCalledWith("CSE225", {
      kind: "voice",
      name: "Voice note.m4a",
      size: 4000,
      durationMs: expect.any(Number),
    });
    const init = up.start.mock.calls[0]![1] as { durationMs: number };
    expect(init.durationMs).toBeGreaterThanOrEqual(5000);
    expect(init.durationMs).toBeLessThanOrEqual(120_000);
    act(() => upload[0]!.progress(0.4));
    expect(
      screen.getByRole("progressbar", { name: "Voice note upload" }).getAttribute("aria-valuenow"),
    ).toBe("40");
    expect(screen.getByRole("button", { name: "Cancel sending" })).toBeTruthy();
    await act(async () => upload[0]!.done());
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend).toHaveBeenCalledWith("", 12, [
      expect.objectContaining({ id: 31, kind: "voice" }),
    ]);
    // The recording stays on this device for the bubble to play from.
    expect(voiceOf(31)).toBeInstanceOf(Blob);
    expect(field()).toBeTruthy();
  });

  it("keeps the recording in review when the upload fails, and a retry reuses the set-up", async () => {
    await renderComposer();
    await recordFor();
    fireEvent.click(screen.getByRole("button", { name: "Send voice note" }));
    await waitFor(() => expect(upload).toHaveLength(1));
    await act(async () => upload[0]!.fail(new ApiError(503, { error: "upload_failed" })));
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Send voice note" })).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send voice note" }));
    await waitFor(() => expect(upload).toHaveLength(2));
    expect(up.start).toHaveBeenCalledTimes(1);
    expect(media.getUserMedia).toHaveBeenCalledTimes(1);
    await act(async () => upload[1]!.done());
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  });

  it("deleting during the upload cancels it", async () => {
    await renderComposer();
    await recordFor();
    fireEvent.click(screen.getByRole("button", { name: "Send voice note" }));
    await waitFor(() => expect(upload).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Cancel sending" }));
    expect(upload[0]!.signal!.aborted).toBe(true);
    expect(field()).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("a refused voice note", () => {
  it("goes back into review, not into the files, and is not uploaded again", async () => {
    await renderComposer();
    await recordFor();
    fireEvent.click(screen.getByRole("button", { name: "Send voice note" }));
    await waitFor(() => expect(upload).toHaveLength(1));
    await act(async () => upload[0]!.done());
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    // The server refuses it (a cooldown, say): the screen hands it back.
    let back = false;
    act(() => {
      back = apiRef.current!.restore("", [voiceFile()]);
    });
    expect(back).toBe(true);
    expect(screen.getByRole("button", { name: "Send voice note" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Files to send" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send voice note" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(up.start).toHaveBeenCalledTimes(1);
    expect(up.send).toHaveBeenCalledTimes(1);
  });

  it("is dropped with a toast when the person has started something else", async () => {
    await renderComposer();
    await recordFor();
    fireEvent.click(screen.getByRole("button", { name: "Send voice note" }));
    await waitFor(() => expect(upload).toHaveLength(1));
    await act(async () => upload[0]!.done());
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    fireEvent.change(field(), { target: { value: "oops, typed" } });
    let back = true;
    act(() => {
      back = apiRef.current!.restore("", [voiceFile()]);
    });
    expect(back).toBe(false);
    expect(toasts.error).toHaveBeenCalledWith(expect.stringMatching(/wasn't sent and was dropped/));
    expect(screen.queryByRole("button", { name: "Send voice note" })).toBeNull();
    expect(field().value).toBe("oops, typed");
  });

  it("is dropped with a toast when its recording is no longer on the device", async () => {
    await renderComposer();
    let back = true;
    act(() => {
      back = apiRef.current!.restore("", [voiceFile(99)]);
    });
    expect(back).toBe(false);
    expect(toasts.error).toHaveBeenCalledWith(expect.stringMatching(/Record it again/));
    expect(screen.queryByRole("list", { name: "Files to send" })).toBeNull();
  });
});

describe("leaving the room with a recording", () => {
  const dialog = () => screen.findByRole("heading", { name: "Discard voice note" });

  it("asks first, and staying keeps the recording", async () => {
    const router = await renderComposer();
    await recordFor();
    act(() => void router.navigate({ to: OTHER }));
    await dialog();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Discard voice note" })).toBeNull(),
    );
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByRole("button", { name: "Send voice note" })).toBeTruthy();
  });

  it("leaving discards it and lets the microphone go", async () => {
    const router = await renderComposer();
    fireEvent.click(mic());
    await stopButton();
    act(() => void router.navigate({ to: OTHER }));
    await dialog();
    expect(screen.getByText(/still recording/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard and leave" }));
    await screen.findByText("Somewhere else");
    expect(router.state.location.pathname).toBe("/other");
    expect(media.streams[0]?.released).toBe(true);
  });

  it("also asks for a replace, which is how switching rooms navigates", async () => {
    const router = await renderComposer();
    await recordFor();
    act(() => void router.navigate({ to: OTHER, replace: true }));
    await dialog();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Discard voice note" })).toBeNull(),
    );
    expect(router.state.location.pathname).toBe("/");
    act(() => void router.navigate({ to: OTHER, replace: true }));
    await dialog();
    fireEvent.click(screen.getByRole("button", { name: "Discard and leave" }));
    await screen.findByText("Somewhere else");
  });

  it("asks for the Back button too", async () => {
    window.history.replaceState({}, "", "/other");
    window.history.pushState({}, "", "/");
    const router = await renderComposer({ browser: true });
    await recordFor();
    act(() => window.history.back());
    await dialog();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Discard voice note" })).toBeNull(),
    );
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByRole("button", { name: "Send voice note" })).toBeTruthy();
  });

  it("does not ask when nothing is recorded", async () => {
    const router = await renderComposer();
    await act(async () => await router.navigate({ to: OTHER }));
    await screen.findByText("Somewhere else");
    expect(screen.queryByRole("heading", { name: "Discard voice note" })).toBeNull();
  });

  it("guards a closing tab only while something is recorded", async () => {
    await renderComposer({ browser: true });
    const closing = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(closing()).toBe(false);
    await recordFor();
    expect(closing()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete voice note" }));
    await waitFor(() => expect(closing()).toBe(false));
  });
});
