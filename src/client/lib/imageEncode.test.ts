import { describe, expect, it, vi } from "vite-plus/test";
import { PHOTO_MAX_BYTES } from "../../shared/photos";
import { makeWebp } from "../../shared/webp.fixture";
import { finalizeWebp, fitWithin, PhotoEncodeError } from "./imageEncode";

const blobOf = (bytes: Uint8Array, type = "image/webp") =>
  new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
const size = { width: 800, height: 600 };
const buffer = (bytes: Uint8Array) => bytes.buffer.slice(0) as ArrayBuffer;

describe("fitWithin", () => {
  it("shrinks the longest side to the max and keeps the ratio", () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3000, 4000, 1600)).toEqual({ width: 1200, height: 1600 });
  });
  it("never upscales", () => {
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
  });
});

describe("finalizeWebp", () => {
  it("keeps the canvas blob when it is a real WebP, without loading the WASM encoder", async () => {
    const fallback = vi.fn();
    const out = await finalizeWebp(blobOf(makeWebp()), size, fallback);
    expect(out.blob.type).toBe("image/webp");
    expect(fallback).not.toHaveBeenCalled();
  });

  it("falls back to the WASM encoder when the browser returned PNG", async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0]);
    const wasm = makeWebp({ width: 640, height: 480 });
    const fallback = vi.fn(async () => buffer(wasm));
    const out = await finalizeWebp(blobOf(png, "image/png"), size, fallback);
    expect(fallback).toHaveBeenCalledOnce();
    expect(new Uint8Array(await out.blob.arrayBuffer())).toEqual(wasm);
  });

  it("falls back when the type says WebP but the bytes are not, or there is no blob", async () => {
    const fallback = vi.fn(async () => buffer(makeWebp()));
    await finalizeWebp(blobOf(Uint8Array.from([1, 2, 3, 4])), size, fallback);
    expect(fallback).toHaveBeenCalledOnce();
    await finalizeWebp(null, size, fallback);
    expect(fallback).toHaveBeenCalledTimes(2);
  });

  it("refuses output the server would refuse", async () => {
    await expect(
      finalizeWebp(blobOf(makeWebp({ padBytes: PHOTO_MAX_BYTES })), size, vi.fn()),
    ).rejects.toBeInstanceOf(PhotoEncodeError);
    await expect(
      finalizeWebp(blobOf(makeWebp({ format: "VP8X", exifChunk: true })), size, vi.fn()),
    ).rejects.toBeInstanceOf(PhotoEncodeError);
  });
});
