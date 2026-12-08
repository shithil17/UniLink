import { describe, expect, it } from "vite-plus/test";
import { expiresAtFor, renewExpiry, type ExpiryRule } from "./postExpiry";

const DAY = 24 * 60 * 60 * 1000;
const rule: ExpiryRule = { lifetimeMs: 30 * DAY, maxRenewals: 1 };

describe("expiry", () => {
  it("expires one lifetime after creation", () => {
    expect(expiresAtFor(rule, 1000)).toBe(1000 + 30 * DAY);
  });

  it("renews once from the current expiry, then refuses", () => {
    const first = renewExpiry(rule, { expiresAt: 30 * DAY, renewals: 0 }, 10 * DAY);
    expect(first).toEqual({ ok: true, expiresAt: 60 * DAY, renewals: 1 });
    expect(renewExpiry(rule, { expiresAt: 60 * DAY, renewals: 1 }, 40 * DAY)).toEqual({
      ok: false,
      reason: "renewal_limit",
    });
  });

  it("does not bring back an expired post", () => {
    expect(renewExpiry(rule, { expiresAt: 30 * DAY, renewals: 0 }, 30 * DAY)).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("never renews a type with no renewals", () => {
    expect(renewExpiry({ ...rule, maxRenewals: 0 }, { expiresAt: DAY, renewals: 0 }, 0).ok).toBe(
      false,
    );
  });
});
