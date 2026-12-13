import { describe, expect, it } from "vite-plus/test";
import {
  canRenew,
  contactLinks,
  feedSearch,
  formatDay,
  postState,
  showsVerification,
  toInput,
} from "./lostFound";

describe("formatDay", () => {
  it("prints day, month, year, never month first", () => {
    expect(formatDay("2026-10-21")).toBe("21 Oct 2026");
    expect(formatDay("2026-01-05")).toBe("5 Jan 2026");
  });
});

describe("feedSearch", () => {
  it("keeps valid filters and drops bad ones instead of failing", () => {
    expect(
      feedSearch.parse({ type: "found", category: "keys", date: "2026-10-21", q: "wallet" }),
    ).toEqual({
      type: "found",
      category: "keys",
      date: "2026-10-21",
      q: "wallet",
    });
    const bad = feedSearch.parse({ type: "stolen", category: "x", date: "2026-02-30", q: "  " });
    expect(bad).toEqual({});
  });
});

describe("contactLinks", () => {
  it("opens the dialer for a phone and https links for the rest, in a fixed order", () => {
    expect(
      contactLinks({
        messenger: "https://m.me/sam",
        phone: "+8801712345678",
        whatsapp: "https://wa.me/8801712345678",
      }),
    ).toEqual([
      { kind: "phone", label: "Call +880 1712-345678", href: "tel:+8801712345678" },
      { kind: "whatsapp", label: "WhatsApp", href: "https://wa.me/8801712345678" },
      { kind: "messenger", label: "Messenger", href: "https://m.me/sam" },
    ]);
  });

  it("reads old, looser values and drops unreadable ones", () => {
    expect(
      contactLinks({
        phone: "01712-345678",
        whatsapp: "wa.me/8801712345678",
        messenger: "sam.name",
      }),
    ).toEqual([
      { kind: "phone", label: "Call +880 1712-345678", href: "tel:+8801712345678" },
      { kind: "whatsapp", label: "WhatsApp", href: "https://wa.me/8801712345678" },
      { kind: "messenger", label: "Messenger", href: "https://m.me/sam.name" },
    ]);
    expect(contactLinks({ phone: "12345", messenger: "https://evil.com/x" })).toEqual([]);
  });

  it("never links something that is not https", () => {
    expect(contactLinks({ whatsapp: "javascript:alert(1)" })).toEqual([]);
  });
});

describe("toInput", () => {
  const base = {
    type: "lost" as const,
    title: "Keys",
    category: "keys" as const,
    description: "A ring",
    place: "Gate",
    date: "2026-10-21",
    contacts: { phone: " +8801712345678 ", whatsapp: "", messenger: "" },
  };

  it("sends only filled contacts and no verification detail for a lost post", () => {
    const out = toInput({ ...base, verificationDetail: "secret" });
    expect(out.contacts).toEqual({ phone: "+8801712345678" });
    expect(out.verificationDetail).toBeUndefined();
  });

  it("keeps the verification detail of a found post", () => {
    expect(
      toInput({ ...base, type: "found", verificationDetail: " red tag " }).verificationDetail,
    ).toBe("red tag");
  });
});

describe("post state and renewal", () => {
  it("shows the moderation state first, then resolved, expired or live", () => {
    const open = { status: "published", state: "open", expiresAt: 100 } as const;
    expect(postState({ ...open, status: "pending_review" }, 1)).toEqual({
      label: "Hidden for review",
      tone: "held",
    });
    expect(postState({ ...open, status: "rejected" }, 1).tone).toBe("rejected");
    expect(postState({ ...open, state: "resolved" }, 1).label).toBe("Resolved");
    expect(postState(open, 100).label).toBe("Expired");
    expect(postState(open, 1).label).toBe("Live");
  });

  it("allows one renewal", () => {
    expect(canRenew(0)).toBe(true);
    expect(canRenew(1)).toBe(false);
  });

  it("shows verification for found only", () => {
    expect(showsVerification("found")).toBe(true);
    expect(showsVerification("lost")).toBe(false);
  });
});
