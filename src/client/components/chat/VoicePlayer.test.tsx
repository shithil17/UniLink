// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { releasePreviews, rememberVoice } from "@/lib/chatFiles";
import { stopAllVoice } from "@/lib/voicePlayback";
import { VoicePlayer } from "./VoicePlayer";

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: Object.assign((m: string) => toasts.info(m), toasts) }));

class FakeAudio extends EventTarget {
  static all: FakeAudio[] = [];
  static play: (audio: FakeAudio) => Promise<void> = async () => {};
  src = "";
  preload = "";
  currentTime = 0;
  duration = Number.NaN;
  paused = true;
  ended = false;
  playCalls = 0;
  constructor() {
    super();
    FakeAudio.all.push(this);
  }
  play() {
    this.playCalls += 1;
    return FakeAudio.play(this).then(() => {
      this.paused = false;
      this.dispatchEvent(new Event("play"));
    });
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
  removeAttribute() {}
  load() {}
}

const revoke = vi.fn();
const file = { id: 7, name: "Voice note.webm" };
let fetches: string[];
const reply = (status = 200) =>
  vi.fn(async (url: string) => {
    fetches.push(url);
    return status === 200
      ? new Response(new Blob(["audio"], { type: "audio/webm" }), { status })
      : new Response(JSON.stringify({ error: "not_found", message: "That file is gone." }), {
          status,
        });
  });
const rejection = (name: string) => () => Promise.reject(Object.assign(new Error(name), { name }));

beforeEach(() => {
  fetches = [];
  FakeAudio.all = [];
  revoke.mockClear();
  FakeAudio.play = async () => {};
  toasts.error.mockClear();
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("fetch", reply());
  URL.createObjectURL = vi.fn(() => "blob:voice");
  URL.revokeObjectURL = revoke;
});
afterEach(() => {
  cleanup();
  stopAllVoice();
  releasePreviews();
  vi.unstubAllGlobals();
});

const play = () => screen.getByRole("button", { name: /^(Play|Pause) voice note/ });
const tap = async () => act(async () => void fireEvent.click(play()));

describe("VoicePlayer", () => {
  it("loads on the first tap only, then plays and pauses from what it has", async () => {
    render(<VoicePlayer durationMs={65_000} file={file} />);
    expect(fetches).toEqual([]);
    expect(screen.getByText("1:05")).toBeTruthy();
    await tap();
    await waitFor(() => expect(play().getAttribute("aria-label")).toBe("Pause voice note"));
    expect(fetches).toEqual(["/api/chat/files/7"]);
    await tap();
    expect(play().getAttribute("aria-label")).toBe("Play voice note");
    await tap();
    expect(fetches).toHaveLength(1);
    expect(FakeAudio.all).toHaveLength(1);
    expect(FakeAudio.all[0]?.playCalls).toBe(2);
  });

  it("plays a recording held on this device without fetching, including a note just sent", async () => {
    const blob = new Blob(["a"], { type: "audio/mp4" });
    const { unmount } = render(<VoicePlayer durationMs={4000} blob={blob} />);
    await tap();
    expect(fetches).toEqual([]);
    expect(FakeAudio.all[0]?.playCalls).toBe(1);
    unmount();
    rememberVoice(7, blob);
    render(<VoicePlayer durationMs={4000} file={file} />);
    await tap();
    expect(fetches).toEqual([]);
  });

  it("plays one note at a time across the page", async () => {
    render(
      <>
        <VoicePlayer durationMs={4000} blob={new Blob(["a"])} label="First note" />
        <VoicePlayer durationMs={4000} blob={new Blob(["b"])} label="Second note" />
      </>,
    );
    await act(
      async () => void fireEvent.click(screen.getByRole("button", { name: "Play first note" })),
    );
    expect(screen.getByRole("button", { name: "Pause first note" })).toBeTruthy();
    await act(
      async () => void fireEvent.click(screen.getByRole("button", { name: "Play second note" })),
    );
    expect(screen.getByRole("button", { name: "Pause second note" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Play first note" })).toBeTruthy();
  });

  it("seeks with the bar, before and after it has loaded", async () => {
    render(<VoicePlayer durationMs={60_000} file={file} />);
    const bar = screen.getByRole("slider", { name: "Voice note position" });
    fireEvent.change(bar, { target: { value: "30000" } });
    expect(screen.getByText("0:30")).toBeTruthy();
    await tap();
    await waitFor(() => expect(FakeAudio.all[0]?.currentTime).toBe(30));
    fireEvent.change(bar, { target: { value: "10000" } });
    expect(FakeAudio.all[0]?.currentTime).toBe(10);
  });

  it("uses the stored length when the file has none (WebM), and resets at the end", async () => {
    render(<VoicePlayer durationMs={20_000} file={file} />);
    const bar = screen.getByRole("slider", { name: "Voice note position" }) as HTMLInputElement;
    expect(bar.max).toBe("20000");
    await tap();
    const audio = FakeAudio.all[0]!;
    audio.duration = Number.POSITIVE_INFINITY;
    audio.currentTime = 5;
    act(() => void audio.dispatchEvent(new Event("timeupdate")));
    expect(screen.getByText("0:05")).toBeTruthy();
    expect(bar.max).toBe("20000");
    audio.ended = true;
    act(() => void audio.dispatchEvent(new Event("ended")));
    expect(screen.getByText("0:20")).toBeTruthy();
    expect(bar.value).toBe("0");
    expect(play().getAttribute("aria-label")).toBe("Play voice note");
  });

  it("toasts a load that fails and stays ready for another try", async () => {
    vi.stubGlobal("fetch", reply(404));
    render(<VoicePlayer durationMs={4000} file={file} />);
    await tap();
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("That file is gone."));
    expect(play().getAttribute("aria-label")).toBe("Play voice note");
    expect(FakeAudio.all).toHaveLength(0);
  });

  it("when it won't play, says so, and turns the button into Download", async () => {
    FakeAudio.play = rejection("NotSupportedError");
    render(<VoicePlayer durationMs={4000} file={file} />);
    await tap();
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        expect.stringMatching(/won't play.*download/i),
        expect.objectContaining({ action: expect.objectContaining({ label: "Download" }) }),
      ),
    );
    expect(screen.getByRole("button", { name: "Download voice note" })).toBeTruthy();
  });

  it("reports an unplayable note once when the error event and the rejection both fire", async () => {
    FakeAudio.play = (el) => {
      el.dispatchEvent(new Event("error"));
      return rejection("NotSupportedError")();
    };
    render(<VoicePlayer durationMs={4000} file={file} />);
    await tap();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Download voice note" })).toBeTruthy(),
    );
    await act(async () => {});
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });

  it("offers no download for a recording that isn't stored yet", async () => {
    FakeAudio.play = rejection("NotSupportedError");
    render(<VoicePlayer durationMs={4000} blob={new Blob(["a"])} />);
    await tap();
    await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
    expect(toasts.error.mock.calls[0]?.[1]).toBeUndefined();
    expect(screen.getByRole("button", { name: "Play voice note" })).toBeTruthy();
  });

  it("stays quietly ready when the phone refuses play() after the fetch, and plays on the next tap", async () => {
    FakeAudio.play = rejection("NotAllowedError");
    render(<VoicePlayer durationMs={4000} file={file} />);
    await tap();
    await waitFor(() => expect(FakeAudio.all[0]?.playCalls).toBe(1));
    await act(async () => {});
    expect(toasts.error).not.toHaveBeenCalled();
    expect(play().getAttribute("aria-label")).toBe("Play voice note");
    FakeAudio.play = async () => {};
    await tap();
    expect(play().getAttribute("aria-label")).toBe("Pause voice note");
    expect(fetches).toHaveLength(1);
  });

  it("pauses and frees the sound when it leaves the page", async () => {
    const { unmount } = render(<VoicePlayer durationMs={4000} blob={new Blob(["a"])} />);
    await tap();
    unmount();
    expect(FakeAudio.all[0]?.paused).toBe(true);
    expect(revoke).toHaveBeenCalledWith("blob:voice");
  });
});

describe("the waveform", () => {
  let frames: Map<number, FrameRequestCallback>;
  let next: number;
  const PEAKS = "0123456789abcdefghijklmnopqrstuv0123456789abcdef";

  beforeEach(() => {
    frames = new Map();
    next = 1;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(next, cb);
      return next++;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => void frames.delete(id));
  });

  /** Runs the frames that are waiting, once. */
  const frame = () =>
    act(() => {
      const waiting = [...frames.values()];
      frames.clear();
      for (const cb of waiting) cb(0);
    });
  const fill = () => document.querySelector<HTMLElement>('[style*="clip-path"]')!;
  const bars = () => [...document.querySelectorAll<HTMLElement>("div.justify-between > span")];
  const heights = () => bars().map((b) => b.style.height);

  it("shows the stored shape before any sound loads, and an even row without one", () => {
    const { unmount } = render(
      <VoicePlayer durationMs={4000} file={{ id: 7, name: "v.m4a", peaks: PEAKS }} />,
    );
    expect(fetches).toEqual([]);
    expect(new Set(heights()).size).toBeGreaterThan(3);
    unmount();
    render(<VoicePlayer durationMs={4000} file={{ id: 8, name: "v.m4a", peaks: null }} />);
    expect(new Set(heights()).size).toBe(1);
    expect(bars().length).toBeGreaterThan(5);
  });

  it("uses the peaks of a recording held on this device", () => {
    const levels = Array.from({ length: 48 }, (_, i) => i % 32);
    render(<VoicePlayer durationMs={4000} blob={new Blob(["a"])} peaks={levels} />);
    expect(new Set(heights()).size).toBeGreaterThan(3);
  });

  it("moves the fill with the audio's currentTime on every frame, not only on timeupdate", async () => {
    render(<VoicePlayer durationMs={60_000} blob={new Blob(["a"])} peaks={[5, 20, 31]} />);
    expect(fill().style.clipPath).toBe("inset(0 100% 0 0)");
    await tap();
    const audio = FakeAudio.all[0]!;
    audio.currentTime = 15;
    frame();
    expect(fill().style.clipPath).toBe("inset(0 75% 0 0)");
    audio.currentTime = 15.4;
    frame();
    expect(Number.parseFloat(fill().style.clipPath.split(" ")[1]!)).toBeCloseTo(74.333, 2);
    expect(frames.size).toBe(1);
  });

  it("stops the frame loop when paused and when it leaves", async () => {
    const { unmount } = render(
      <VoicePlayer durationMs={60_000} blob={new Blob(["a"])} peaks={[5, 20, 31]} />,
    );
    await tap();
    frame();
    expect(frames.size).toBe(1);
    await tap();
    expect(frames.size).toBe(0);
    await tap();
    expect(frames.size).toBe(1);
    unmount();
    expect(frames.size).toBe(0);
  });

  it("stops the loop at the end and puts the fill back at the start", async () => {
    render(<VoicePlayer durationMs={60_000} blob={new Blob(["a"])} peaks={[5, 20, 31]} />);
    await tap();
    const audio = FakeAudio.all[0]!;
    audio.currentTime = 30;
    frame();
    expect(fill().style.clipPath).toBe("inset(0 50% 0 0)");
    audio.paused = true;
    audio.ended = true;
    act(() => void audio.dispatchEvent(new Event("ended")));
    expect(fill().style.clipPath).toBe("inset(0 100% 0 0)");
    expect(frames.size).toBe(0);
  });

  it("follows a drag at once", () => {
    render(<VoicePlayer durationMs={60_000} blob={new Blob(["a"])} peaks={[5, 20, 31]} />);
    fireEvent.change(screen.getByRole("slider"), { target: { value: "15000" } });
    expect(fill().style.clipPath).toBe("inset(0 75% 0 0)");
    expect(frames.size).toBe(0);
  });

  it("steps with timeupdate instead of gliding when motion is reduced", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    render(<VoicePlayer durationMs={60_000} blob={new Blob(["a"])} peaks={[5, 20, 31]} />);
    await tap();
    expect(frames.size).toBe(0);
    const audio = FakeAudio.all[0]!;
    audio.currentTime = 30;
    act(() => void audio.dispatchEvent(new Event("timeupdate")));
    expect(fill().style.clipPath).toBe("inset(0 50% 0 0)");
  });
});
