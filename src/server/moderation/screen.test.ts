import { describe, expect, it } from "vite-plus/test";
import { makeWebp } from "../../shared/webp.fixture";
import { forceReviewFromEnv, moderationValues, screen } from "./screen";

const clean = { texts: ["Lost a blue umbrella near the library"] };

describe("screen: rules", () => {
  it("rejects a rule violation at once", async () => {
    const result = await screen({ texts: ["my id is 221 2345 042"] });
    expect(result).toMatchObject({
      verdict: "reject",
      status: "rejected",
      category: "personal_data",
      source: "rules",
      modelName: null,
    });
    expect(result.flags.map((f) => f.rule)).toEqual(["student_id"]);
    expect(result.snapshot).not.toContain("2345");
  });

  it("rejects an invalid image through the rules", async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0]);
    const result = await screen({ ...clean, images: [png] });
    expect(result).toMatchObject({ verdict: "reject", source: "rules" });
    expect(result.flags[0]).toMatchObject({ rule: "image" });
  });

  it("applies the rules even when review is forced", async () => {
    const result = await screen({ texts: ["selling yaba"] }, { forceReview: true });
    expect(result.verdict).toBe("reject");
  });
});

describe("screen: post first", () => {
  it("publishes a clean post at once", async () => {
    const result = await screen(clean);
    expect(result).toMatchObject({
      verdict: "approve",
      status: "published",
      source: "rules",
      modelName: null,
    });
  });

  it("publishes a clean post with photos at once", async () => {
    const result = await screen({ ...clean, images: [makeWebp()] });
    expect(result).toMatchObject({ verdict: "approve", status: "published" });
  });
});

describe("screen: forced review (tests only)", () => {
  it("holds a clean post", async () => {
    const result = await screen(clean, { forceReview: true });
    expect(result).toMatchObject({ verdict: "review", status: "pending_review", source: "forced" });
  });

  it("is on only for the exact value 1", () => {
    expect(forceReviewFromEnv({})).toBe(false);
    expect(forceReviewFromEnv({ SCREEN_FORCE_REVIEW: "true" })).toBe(false);
    expect(forceReviewFromEnv({ SCREEN_FORCE_REVIEW: "1" })).toBe(true);
  });
});

describe("moderationValues", () => {
  it("maps an outcome to the post columns", async () => {
    const result = await screen({ texts: ["selling yaba"] });
    expect(moderationValues(result)).toEqual({
      status: "rejected",
      moderationCategory: "prohibited_item",
      moderationFlags: '["banned_word"]',
      moderationConfidence: null,
      moderationModel: null,
      moderationAppealedAt: null,
    });
  });
});
