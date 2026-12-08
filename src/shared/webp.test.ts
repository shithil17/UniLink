import { describe, expect, it } from "vite-plus/test";
import { checkWebp, parseWebp } from "./webp";
import { makeWebp } from "./webp.fixture";

describe("parseWebp", () => {
  it("reads the size of lossy, lossless and extended files", () => {
    for (const format of ["VP8", "VP8L", "VP8X"] as const) {
      expect(parseWebp(makeWebp({ format, width: 640, height: 480 }))).toEqual({
        ok: true,
        width: 640,
        height: 480,
        hasExif: false,
        hasXmp: false,
      });
    }
  });

  it("reports EXIF and XMP chunks, and the EXIF flag in the extended header", () => {
    expect(parseWebp(makeWebp({ format: "VP8X", exifChunk: true }))).toMatchObject({
      hasExif: true,
    });
    expect(parseWebp(makeWebp({ format: "VP8X", xmpChunk: true }))).toMatchObject({ hasXmp: true });
    expect(parseWebp(makeWebp({ format: "VP8X", exifFlag: true }))).toMatchObject({
      hasExif: true,
    });
  });

  it("rejects bytes that are not a WebP, and files cut short or with trailing data", () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0]);
    expect(parseWebp(png)).toEqual({ ok: false, reason: "not_webp" });
    const good = makeWebp();
    expect(parseWebp(good.slice(0, good.length - 2))).toEqual({ ok: false, reason: "truncated" });
    expect(parseWebp(Uint8Array.from([...good, 0]))).toEqual({ ok: false, reason: "truncated" });
  });
});

describe("checkWebp", () => {
  const limits = { maxBytes: 4096, maxSidePx: 1600 };

  it("accepts a valid WebP", () => {
    for (const format of ["VP8", "VP8L", "VP8X"] as const) {
      expect(checkWebp(makeWebp({ format, width: 1600, height: 1200 }), limits).ok).toBe(true);
    }
  });

  it("rejects PNG and JPEG bytes", () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0]);
    const jpeg = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1,
    ]);
    expect(checkWebp(png, limits)).toEqual({ ok: false, reason: "not_webp" });
    expect(checkWebp(jpeg, limits)).toEqual({ ok: false, reason: "not_webp" });
  });

  it("rejects a file over the byte limit", () => {
    expect(checkWebp(makeWebp({ padBytes: 5000 }), limits)).toEqual({
      ok: false,
      reason: "too_big",
    });
  });

  it("rejects dimensions over the limit, for every format", () => {
    for (const format of ["VP8", "VP8L", "VP8X"] as const) {
      expect(checkWebp(makeWebp({ format, width: 1601, height: 100 }), limits)).toEqual({
        ok: false,
        reason: "too_large_dimensions",
      });
      expect(checkWebp(makeWebp({ format, width: 100, height: 1601 }), limits).ok).toBe(false);
    }
  });

  it("rejects a WebP with an EXIF or XMP chunk, or the EXIF flag", () => {
    for (const opts of [{ exifChunk: true }, { xmpChunk: true }, { exifFlag: true }]) {
      expect(checkWebp(makeWebp({ format: "VP8X", ...opts }), limits)).toEqual({
        ok: false,
        reason: "has_metadata",
      });
    }
  });
});
