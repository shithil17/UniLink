// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { installFakeMedia, removeFakeMedia } from "@/test/fakeMedia";
import type { ChatAttachment } from "../../shared/schemas/chat";
import { useVoiceNote } from "./useVoiceNote";

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("./toast", () => ({ toast: Object.assign((m: string) => toasts.info(m), toasts) }));

const up = vi.hoisted(() => ({ start: vi.fn(), send: vi.fn() }));
vi.mock("./chatFiles", async (original) => ({
  ...(await original<typeof import("./chatFiles")>()),
  startChatUpload: up.start,
  sendChatUpload: up.send,
}));

const intent = (id: number) => ({
  id,
  kind: "voice" as const,
  name: "v.m4a",
  size: 4000,
  contentType: "audio/mp4",
  uploadUrl: `/api/chat/uploads/${id}`,
  expiresAt: Date.now() + 60_000,
});
const attachment = (id: number): ChatAttachment => ({
  id,
  kind: "voice",
  name: "v.m4a",
  size: 4000,
  contentType: "audio/mp4",
  width: null,
  height: null,
  durationMs: 5000,
});

const settle = () => act(async () => {});

beforeEach(() => {
  vi.useFakeTimers();
  installFakeMedia({ supported: ["audio/mp4"] });
  up.start.mockReset();
  up.send.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  removeFakeMedia();
});

async function record(
  hook: ReturnType<typeof renderHook<ReturnType<typeof useVoiceNote>, unknown>>,
) {
  await act(async () => hook.result.current.start());
  await act(async () => void vi.advanceTimersByTime(5000));
  await act(async () => hook.result.current.stop());
  await settle();
}

describe("a voice note cancelled while its set-up is in flight", () => {
  it("does not leave its set-up behind for the next note", async () => {
    const hook = renderHook(() => useVoiceNote("CSE225"));
    let resolveFirst!: (i: ReturnType<typeof intent>) => void;
    up.start.mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)));
    await record(hook);
    expect(hook.result.current.note).not.toBeNull();

    let first: Promise<ChatAttachment | null>;
    act(() => {
      first = hook.result.current.upload();
    });
    // Cancel while the set-up POST is still out, then the POST lands late.
    act(() => hook.result.current.discard());
    await act(async () => resolveFirst(intent(1)));
    expect(await first!).toBeNull();
    expect(up.send).not.toHaveBeenCalled();

    // A new note must make its own set-up, and upload against it.
    up.start.mockResolvedValueOnce(intent(2));
    up.send.mockResolvedValueOnce(attachment(2));
    await record(hook);
    let stored: ChatAttachment | null = null;
    await act(async () => {
      stored = await hook.result.current.upload();
    });
    expect(up.start).toHaveBeenCalledTimes(2);
    expect(up.send.mock.calls[0][0].id).toBe(2);
    expect(stored).toEqual(attachment(2));
  });
});
