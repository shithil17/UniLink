// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  FakeAudioContext,
  FakeRecorder,
  installFakeAudio,
  installFakeMedia,
  removeFakeMedia,
  type FakeMedia,
} from "@/test/fakeMedia";
import { useVoiceRecorder } from "./useVoiceRecorder";
import { claimPlayback, releasePlayback } from "./voicePlayback";

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("./toast", () => ({ toast: Object.assign((m: string) => toasts.info(m), toasts) }));

let media: FakeMedia;
const setup = (options?: Parameters<typeof installFakeMedia>[0]) => {
  media = installFakeMedia(options);
  return renderHook(() => useVoiceRecorder());
};
const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
const settle = () => act(async () => {});

beforeEach(() => {
  vi.useFakeTimers();
  toasts.error.mockClear();
  toasts.info.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  removeFakeMedia();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
});

async function record(hook: ReturnType<typeof setup>, ms: number) {
  await act(async () => hook.result.current.start());
  await tick(ms);
}

describe("what the browser can do", () => {
  it("is unsupported with no usable format, so there is no mic to offer", () => {
    const hook = setup({ supported: [] });
    expect(hook.result.current.supported).toBe(false);
    act(() => hook.result.current.start());
    expect(media.getUserMedia).not.toHaveBeenCalled();
  });

  it("asks for the microphone only when recording starts, in AAC first", async () => {
    const hook = setup({ supported: ["audio/mp4", "audio/webm;codecs=opus"] });
    await settle();
    expect(media.getUserMedia).not.toHaveBeenCalled();
    await record(hook, 0);
    expect(media.getUserMedia).toHaveBeenCalledTimes(1);
    expect(FakeRecorder.instances[0]?.asked).toEqual({
      mimeType: "audio/mp4",
      audioBitsPerSecond: 32_000,
    });
    expect(hook.result.current.phase).toBe("recording");
  });

  it.each([
    ["NotAllowedError", /blocked.*Allow it/],
    ["NotFoundError", /No microphone/],
    ["NotReadableError", /busy/],
  ])("tells a refusal by its cause: %s", async (name, words) => {
    const hook = setup({ deny: name });
    await record(hook, 0);
    expect(toasts.error).toHaveBeenCalledWith(expect.stringMatching(words));
    expect(hook.result.current.phase).toBe("idle");
  });
});

describe("recording", () => {
  it("pauses whatever is playing when a recording starts", async () => {
    const hook = setup();
    const turn = { pause: vi.fn() };
    claimPlayback(turn);
    await record(hook, 0);
    expect(turn.pause).toHaveBeenCalledTimes(1);
    releasePlayback(turn);
  });

  it("stops into review with the length and the real format, and lets the microphone go at once", async () => {
    const hook = setup();
    await record(hook, 5000);
    expect(hook.result.current.elapsedMs).toBeGreaterThanOrEqual(4750);
    act(() => hook.result.current.stop());
    expect(media.streams[0]?.released).toBe(true);
    await settle();
    const { phase, note } = hook.result.current;
    expect(phase).toBe("review");
    expect(note?.ext).toBe("m4a");
    expect(note?.durationMs).toBe(5000);
    expect(hook.result.current.announce.text).toMatch(/stopped/i);
  });

  it("names the file by what the recorder reported, not what was asked for", async () => {
    const hook = setup({ supported: ["audio/mp4"] });
    FakeRecorder.produces = "audio/webm;codecs=opus";
    await record(hook, 3000);
    act(() => hook.result.current.stop());
    await settle();
    expect(hook.result.current.note?.ext).toBe("webm");
  });

  it("drops a recording in a format the server doesn't take, with a toast", async () => {
    const hook = setup();
    FakeRecorder.produces = "audio/ogg;codecs=opus";
    await record(hook, 3000);
    act(() => hook.result.current.stop());
    await settle();
    expect(hook.result.current.phase).toBe("idle");
    expect(toasts.error).toHaveBeenCalledWith(expect.stringMatching(/format that can't be sent/));
    expect(media.streams[0]?.released).toBe(true);
  });

  it("stops by itself at 2 minutes and goes to review, never over the server's limit", async () => {
    const hook = setup();
    await record(hook, 119_000);
    expect(hook.result.current.phase).toBe("recording");
    await tick(1500);
    await settle();
    expect(hook.result.current.phase).toBe("review");
    expect(hook.result.current.note?.durationMs).toBeLessThanOrEqual(120_000);
    expect(hook.result.current.note?.durationMs).toBe(120_000);
    expect(media.streams[0]?.released).toBe(true);
    expect(hook.result.current.announce.text).toMatch(/2 minute limit/);
  });

  it("announces 10 seconds left once, without announcing each second", async () => {
    const hook = setup();
    await record(hook, 109_000);
    const before = hook.result.current.announce.n;
    await tick(1200);
    expect(hook.result.current.announce.text).toBe("10 seconds left.");
    await tick(3000);
    expect(hook.result.current.announce.n).toBe(before + 1);
  });

  it("throws away a recording under a second, in plain words, and lets the microphone go", async () => {
    const hook = setup();
    await record(hook, 400);
    act(() => hook.result.current.stop());
    await settle();
    expect(hook.result.current.phase).toBe("idle");
    expect(hook.result.current.note).toBeNull();
    expect(toasts.info).toHaveBeenCalledWith(expect.stringMatching(/at least a second/));
    expect(media.streams[0]?.released).toBe(true);
  });

  it("refuses a recording over the server's size cap with a toast", async () => {
    const hook = setup();
    FakeRecorder.bytes = 2 * 1024 * 1024 + 1;
    await record(hook, 3000);
    act(() => hook.result.current.stop());
    await settle();
    expect(hook.result.current.phase).toBe("idle");
    expect(toasts.error).toHaveBeenCalledWith(expect.stringMatching(/too big/));
  });
});

describe("the microphone is let go on every path", () => {
  it("on discard while recording, and in review", async () => {
    const hook = setup();
    await record(hook, 3000);
    act(() => hook.result.current.discard());
    expect(media.streams[0]?.released).toBe(true);
    expect(hook.result.current.phase).toBe("idle");
    await settle();
    expect(hook.result.current.note).toBeNull();
  });

  it("when the screen goes away mid-recording", async () => {
    const hook = setup();
    await record(hook, 3000);
    hook.unmount();
    expect(media.streams[0]?.released).toBe(true);
  });

  it("when a permission prompt is answered after the person left", async () => {
    const hook = setup({ hold: true });
    await act(async () => hook.result.current.start());
    expect(hook.result.current.phase).toBe("asking");
    hook.unmount();
    const stream = media.answer();
    await settle();
    expect(stream.released).toBe(true);
    expect(FakeRecorder.instances).toHaveLength(0);
  });

  it("when a permission prompt is answered after it was cancelled", async () => {
    const hook = setup({ hold: true });
    await act(async () => hook.result.current.start());
    act(() => hook.result.current.discard());
    const stream = media.answer();
    await settle();
    expect(stream.released).toBe(true);
    expect(hook.result.current.phase).toBe("idle");
    expect(FakeRecorder.instances).toHaveLength(0);
  });

  it("when the track ends by itself: the recording goes to review", async () => {
    const hook = setup();
    await record(hook, 4000);
    act(() => media.streams[0]?.tracks[0]?.end());
    await settle();
    expect(hook.result.current.phase).toBe("review");
    expect(hook.result.current.note?.durationMs).toBe(4000);
    expect(media.streams[0]?.released).toBe(true);
  });

  it("when the recorder stops by itself first, then the track ends: settles once", async () => {
    const hook = setup();
    await record(hook, 5000);
    act(() => FakeRecorder.instances[0]?.stopBySelf());
    await settle();
    expect(hook.result.current.phase).toBe("review");
    expect(hook.result.current.note?.durationMs).toBe(5000);
    expect(media.streams[0]?.released).toBe(true);
    act(() => media.streams[0]?.tracks[0]?.end());
    await settle();
    expect(hook.result.current.phase).toBe("review");
    expect(hook.result.current.note?.durationMs).toBe(5000);
  });

  it("when the track ends first, then the recorder stops by itself: settles once", async () => {
    const hook = setup();
    await record(hook, 3000);
    act(() => media.streams[0]?.tracks[0]?.end());
    act(() => FakeRecorder.instances[0]?.stopBySelf());
    await settle();
    expect(hook.result.current.phase).toBe("review");
    expect(hook.result.current.note?.durationMs).toBe(3000);
  });

  it("when the recorder stops by itself with no track event at all: goes to review and frees the mic", async () => {
    const hook = setup();
    await record(hook, 2000);
    act(() => FakeRecorder.instances[0]?.stopBySelf());
    await settle();
    expect(hook.result.current.phase).toBe("review");
    expect(media.streams[0]?.released).toBe(true);
    await tick(200_000);
    expect(hook.result.current.phase).toBe("review");
  });

  it("does nothing when the recorder stops by itself after a discard", async () => {
    const hook = setup();
    await record(hook, 2000);
    const rec = FakeRecorder.instances[0];
    act(() => hook.result.current.discard());
    act(() => rec?.stopBySelf());
    await settle();
    expect(hook.result.current.phase).toBe("idle");
    expect(hook.result.current.note).toBeNull();
  });
});

describe("hiding the app", () => {
  const hide = () => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  it("stops a recording and keeps it for review", async () => {
    const hook = setup();
    await record(hook, 6000);
    act(hide);
    await settle();
    expect(hook.result.current.phase).toBe("review");
    expect(hook.result.current.note?.durationMs).toBe(6000);
    expect(media.streams[0]?.released).toBe(true);
  });

  it("calls off a permission prompt that is still open", async () => {
    const hook = setup({ hold: true });
    await act(async () => hook.result.current.start());
    act(hide);
    expect(hook.result.current.phase).toBe("idle");
    const stream = media.answer();
    await settle();
    expect(stream.released).toBe(true);
  });
});

describe("the waveform meter", () => {
  const open = () => FakeAudioContext.instances;
  const hide = () => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  it("opens one context per recording and never connects it to the speakers", async () => {
    installFakeAudio();
    const hook = setup();
    await record(hook, 1000);
    expect(open()).toHaveLength(1);
    expect(open()[0]?.connectedToSpeakers).toBe(false);
    act(() => hook.result.current.stop());
    await settle();
    act(() => hook.result.current.discard());
    await record(hook, 0);
    act(() => hook.result.current.discard());
    await record(hook, 1000);
    expect(open()).toHaveLength(3);
    expect(
      open()
        .slice(0, 2)
        .every((c) => c.closed),
    ).toBe(true);
  });

  it("samples the level on a steady interval into live, and gives the note its peaks", async () => {
    installFakeAudio();
    const hook = setup();
    await record(hook, 3000);
    const { samples } = hook.result.current.live.current;
    expect(samples.length).toBeGreaterThan(30);
    expect(samples.every((v) => v > 0.3 && v < 0.7)).toBe(true);
    act(() => hook.result.current.stop());
    await settle();
    const peaks = hook.result.current.note?.peaks;
    expect(peaks).toHaveLength(48);
    expect(Math.max(...(peaks ?? []))).toBe(31);
  });

  it("resumes a suspended context", async () => {
    installFakeAudio();
    const hook = setup();
    const resumed = async () => {
      open()[0]!.state = "suspended";
      await tick(200);
    };
    await record(hook, 0);
    await resumed();
    expect(open()[0]?.resumed).toBeGreaterThan(0);
  });

  it.each([
    ["stop", async (hook: ReturnType<typeof setup>) => act(() => hook.result.current.stop())],
    ["the 2 minute limit", async () => tick(121_000)],
    ["a track ending by itself", async () => act(() => media.streams[0]!.tracks[0]!.end())],
    ["discard", async (hook: ReturnType<typeof setup>) => act(() => hook.result.current.discard())],
    ["leaving the screen", async (hook: ReturnType<typeof setup>) => hook.unmount()],
    ["hiding the app", async () => act(hide)],
    ["the recorder failing", async () => act(() => FakeRecorder.instances[0]!.onerror?.())],
  ])("closes the context on %s", async (_, end) => {
    installFakeAudio();
    const hook = setup();
    await record(hook, 3000);
    expect(open()[0]?.closed).toBe(false);
    await end(hook);
    await settle();
    expect(open().every((c) => c.closed)).toBe(true);
    expect(media.streams[0]?.released).toBe(true);
  });

  it("opens no context for a permission prompt answered after the person left", async () => {
    installFakeAudio();
    const hook = setup({ hold: true });
    await act(async () => hook.result.current.start());
    hook.unmount();
    media.answer();
    await settle();
    expect(open()).toHaveLength(0);
  });

  it.each([
    ["is missing", undefined],
    ["throws", "new" as const],
    ["can't make a source", "source" as const],
  ])("still records when Web Audio %s, with flat bars and no peaks", async (_, throwOn) => {
    if (throwOn) installFakeAudio({ throwOn });
    const hook = setup();
    await record(hook, 3000);
    expect(hook.result.current.phase).toBe("recording");
    expect(hook.result.current.live.current.samples.every((v) => v === 0)).toBe(true);
    act(() => hook.result.current.stop());
    await settle();
    expect(hook.result.current.phase).toBe("review");
    expect(hook.result.current.note?.peaks).toBeNull();
    expect(open().every((c) => c.closed)).toBe(true);
  });
});
