import { describe, expect, it } from "vite-plus/test";
import {
  decodePeaks,
  encodePeaks,
  levelFromRms,
  reducePeaks,
  VOICE_PEAK_BARS,
  VOICE_PEAK_MAX,
  voicePeaks,
} from "./voicePeaks";

describe("levelFromRms", () => {
  it("keeps silence at zero, fills the height with speech and caps at one", () => {
    expect(levelFromRms(0)).toBe(0);
    expect(levelFromRms(0.001)).toBe(0);
    expect(levelFromRms(0.03)).toBeGreaterThan(0.4);
    expect(levelFromRms(0.03)).toBeLessThan(0.7);
    expect(levelFromRms(1)).toBe(1);
  });
});

describe("reducePeaks", () => {
  it("is a flat row for silence, and never stretches near-silence", () => {
    expect(reducePeaks(new Array(500).fill(0))).toEqual(new Array(VOICE_PEAK_BARS).fill(0));
    expect(Math.max(...reducePeaks(new Array(500).fill(0.02)))).toBeLessThan(5);
    expect(reducePeaks([])).toHaveLength(VOICE_PEAK_BARS);
  });

  it("keeps a loud spike in its own bar, at full height", () => {
    const samples = new Array(480).fill(0.1);
    samples[245] = 0.9;
    const bars = reducePeaks(samples);
    expect(bars).toHaveLength(VOICE_PEAK_BARS);
    expect(bars[24]).toBe(VOICE_PEAK_MAX);
    expect(bars.filter((b) => b === VOICE_PEAK_MAX)).toHaveLength(1);
    expect(bars[0]).toBeLessThan(VOICE_PEAK_MAX / 2);
  });

  it("lifts a quiet but real recording so its shape shows", () => {
    const quiet = Array.from({ length: 96 }, (_, i) => (i % 2 ? 0.25 : 0.1));
    expect(Math.max(...reducePeaks(quiet))).toBe(VOICE_PEAK_MAX);
  });

  it("spreads fewer samples than bars across the whole row, in order", () => {
    const bars = reducePeaks([0.2, 1, 0.2]);
    expect(bars).toHaveLength(VOICE_PEAK_BARS);
    expect(bars[0]).toBeLessThan(bars[VOICE_PEAK_BARS / 2]!);
    expect(bars[VOICE_PEAK_BARS - 1]).toBeLessThan(bars[VOICE_PEAK_BARS / 2]!);
  });

  it("gives exactly the bar count for an exact multiple of samples", () => {
    expect(
      reducePeaks(Array.from({ length: VOICE_PEAK_BARS * 3 }, (_, i) => i / 144)),
    ).toHaveLength(VOICE_PEAK_BARS);
  });
});

describe("encodePeaks and decodePeaks", () => {
  it("round-trips every height", () => {
    const levels = Array.from({ length: VOICE_PEAK_BARS }, (_, i) => i % (VOICE_PEAK_MAX + 1));
    const text = encodePeaks(levels);
    expect(text).toHaveLength(VOICE_PEAK_BARS);
    expect(voicePeaks.safeParse(text).success).toBe(true);
    expect(decodePeaks(text)).toEqual(levels);
  });

  it("clamps out-of-range heights and pads a short row", () => {
    expect(decodePeaks(encodePeaks([-5, 99]))?.slice(0, 3)).toEqual([0, VOICE_PEAK_MAX, 0]);
  });

  it("reads nothing from a missing or malformed string", () => {
    expect(decodePeaks(null)).toBeNull();
    expect(decodePeaks(undefined)).toBeNull();
    expect(decodePeaks("abc")).toBeNull();
    expect(decodePeaks("w".repeat(VOICE_PEAK_BARS))).toBeNull();
  });
});

describe("voicePeaks schema", () => {
  it.each([
    ["too short", "0".repeat(VOICE_PEAK_BARS - 1)],
    ["too long", "0".repeat(VOICE_PEAK_BARS + 1)],
    ["outside the alphabet", "W".repeat(VOICE_PEAK_BARS)],
    ["markup", `<b>${"0".repeat(VOICE_PEAK_BARS - 3)}`],
    ["spaces", " ".repeat(VOICE_PEAK_BARS)],
    ["empty", ""],
  ])("refuses %s", (_, text) => {
    expect(voicePeaks.safeParse(text).success).toBe(false);
  });
});
