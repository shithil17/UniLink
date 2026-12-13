import { describe, expect, it } from "vite-plus/test";
import {
  dragTilt,
  DRAG_TILT_MAX,
  FLING_DISTANCE,
  flingDirection,
  pilePose,
  releaseVelocity,
  shouldFling,
} from "./cardDeck";

describe("pilePose", () => {
  it("keeps the top card straight and tilts the cards behind it, lower and smaller", () => {
    expect(pilePose(0, 1, false)).toEqual({ x: 0, y: 0, scale: 1, rotate: 0, opacity: 1 });
    const behind = pilePose(1, 1, false);
    expect(behind.rotate).not.toBe(0);
    expect(behind.y).toBeGreaterThan(0);
    expect(behind.scale).toBeLessThan(1);
    expect(pilePose(2, 1, false).scale).toBeLessThan(behind.scale);
  });

  it("varies the tilt per card", () => {
    expect(pilePose(1, 0, false).rotate).not.toBe(pilePose(1, 1, false).rotate);
  });

  it("stacks flat and shows only the top card under reduced motion", () => {
    expect(pilePose(1, 1, true)).toEqual({ x: 0, y: 0, scale: 1, rotate: 0, opacity: 0 });
    expect(pilePose(0, 1, true).opacity).toBe(1);
  });
});

describe("shouldFling", () => {
  it("flings past the distance threshold in any direction", () => {
    expect(shouldFling(0, FLING_DISTANCE, 0)).toBe(true);
    expect(shouldFling(-FLING_DISTANCE, 0, 0)).toBe(true);
  });

  it("flings a fast flick but not a short or slow drag", () => {
    expect(shouldFling(40, 0, 1)).toBe(true);
    expect(shouldFling(40, 0, 0.1)).toBe(false);
    expect(shouldFling(10, 0, 5)).toBe(false);
  });
});

describe("releaseVelocity", () => {
  it("reads speed from the recent samples only", () => {
    const samples = [
      { t: 0, x: 0, y: 0 },
      { t: 400, x: 10, y: 0 },
      { t: 450, x: 60, y: 0 },
    ];
    expect(releaseVelocity(samples)).toBe(1);
    expect(releaseVelocity([])).toBe(0);
  });
});

describe("dragTilt and flingDirection", () => {
  it("caps the tilt and normalises the throw", () => {
    expect(dragTilt(10_000)).toBe(DRAG_TILT_MAX);
    expect(flingDirection(3, 4)).toEqual({ x: 0.6, y: 0.8 });
    expect(flingDirection(0, 0)).toEqual({ x: -1, y: 0 });
  });
});
