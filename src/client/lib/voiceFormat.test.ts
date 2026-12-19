// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { installFakeMedia, removeFakeMedia } from "@/test/fakeMedia";
import {
  clockText,
  pickVoiceFormat,
  reportedLength,
  spokenLength,
  tooShort,
  voiceExtension,
} from "./voiceFormat";

afterEach(() => {
  removeFakeMedia();
  vi.restoreAllMocks();
});

describe("pickVoiceFormat", () => {
  it("prefers AAC in MP4, trying the codec string first and then plain MP4", () => {
    installFakeMedia({
      supported: ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus"],
    });
    expect(pickVoiceFormat()).toBe("audio/mp4;codecs=mp4a.40.2");
    installFakeMedia({ supported: ["audio/mp4", "audio/webm;codecs=opus"] });
    expect(pickVoiceFormat()).toBe("audio/mp4");
  });

  it("falls back to WebM with Opus", () => {
    installFakeMedia({ supported: ["audio/webm;codecs=opus"] });
    expect(pickVoiceFormat()).toBe("audio/webm;codecs=opus");
  });

  it("is null when no format works, or there is no recorder or microphone API", () => {
    installFakeMedia({ supported: [] });
    expect(pickVoiceFormat()).toBeNull();
    installFakeMedia({ supported: ["audio/mp4"] });
    Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
    expect(pickVoiceFormat()).toBeNull();
    vi.stubGlobal("MediaRecorder", undefined);
    expect(pickVoiceFormat()).toBeNull();
  });
});

describe("voiceExtension", () => {
  it("names the two types the server takes by what the recorder really produced", () => {
    expect(voiceExtension("audio/mp4;codecs=mp4a.40.2")).toBe("m4a");
    expect(voiceExtension("audio/webm;codecs=opus")).toBe("webm");
    expect(voiceExtension("audio/ogg;codecs=opus")).toBeNull();
    expect(voiceExtension("")).toBeNull();
  });
});

describe("lengths", () => {
  it("never reports more than the server's two minutes, and flags under a second", () => {
    expect(reportedLength(120_300)).toBe(120_000);
    expect(reportedLength(5400.4)).toBe(5400);
    expect(tooShort(999)).toBe(true);
    expect(tooShort(1000)).toBe(false);
  });

  it("writes clocks and spoken lengths", () => {
    expect(clockText(0)).toBe("0:00");
    expect(clockText(65_900)).toBe("1:05");
    expect(clockText(120_000)).toBe("2:00");
    expect(spokenLength(65_000)).toBe("1 minute 5 seconds");
    expect(spokenLength(1000)).toBe("1 second");
    expect(spokenLength(120_000)).toBe("2 minutes");
  });
});
