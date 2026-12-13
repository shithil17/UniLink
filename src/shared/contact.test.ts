import { describe, expect, it } from "vite-plus/test";
import {
  badContactKinds,
  formatPhone,
  hasContact,
  isValidContact,
  normalizeMessenger,
  normalizePhone,
  normalizeWhatsapp,
} from "./contact";
import { contactsInput } from "./schemas/common";

describe("phone", () => {
  it.each(["+8801712345678", "+8801312345678", "+8801912345678"])("accepts %s", (v) => {
    expect(isValidContact("phone", v)).toBe(true);
  });
  it.each([
    "01712345678",
    "+8801212345678",
    "+880171234567",
    "+88017123456789",
    "+1 202 555 0100",
    "",
  ])("rejects %j", (v) => {
    expect(isValidContact("phone", v)).toBe(false);
  });
});

describe("whatsapp", () => {
  it.each(["https://wa.me/8801712345678", "https://wa.me/+8801712345678"])("accepts %s", (v) => {
    expect(isValidContact("whatsapp", v)).toBe(true);
  });
  it.each([
    "wa.me/8801712345678",
    "http://wa.me/8801712345678",
    "https://wa.me/12",
    "https://example.com/8801712345678",
  ])("rejects %s", (v) => {
    expect(isValidContact("whatsapp", v)).toBe(false);
  });
});

describe("messenger", () => {
  it.each([
    "https://m.me/some.name",
    "https://facebook.com/some.name",
    "https://www.facebook.com/profile.php",
  ])("accepts %s", (v) => {
    expect(isValidContact("messenger", v)).toBe(true);
  });
  it.each([
    "m.me/someone",
    "https://m.me/",
    "https://evil.com/m.me/x",
    "https://facebook.com.evil.com/x",
  ])("rejects %s", (v) => {
    expect(isValidContact("messenger", v)).toBe(false);
  });
});

describe("badContactKinds", () => {
  it("names only the filled values that are badly formed", () => {
    expect(badContactKinds({ phone: "123", whatsapp: "", messenger: "https://m.me/x" })).toEqual([
      "phone",
    ]);
  });
});

describe("contactsInput", () => {
  it("needs at least one contact", () => {
    expect(hasContact({ phone: "", whatsapp: " " })).toBe(false);
    expect(contactsInput.safeParse({}).success).toBe(false);
    expect(contactsInput.safeParse({ phone: "", whatsapp: "" }).success).toBe(false);
  });
  it("accepts one valid contact and ignores the empty ones", () => {
    expect(contactsInput.safeParse({ phone: "+8801712345678", messenger: "" }).success).toBe(true);
  });
  it("rejects a filled contact that is badly formed, pointing at its field", () => {
    const r = contactsInput.safeParse({ phone: "+8801712345678", whatsapp: "nope" });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(["whatsapp"]);
  });
});

describe("normalizePhone", () => {
  it.each([
    "01712345678",
    "8801712345678",
    "+8801712345678",
    "008801712345678",
    "+880 1712-345678",
    "(0171) 234.5678",
    " 01712 345 678 ",
  ])("reads %j", (v) => {
    expect(normalizePhone(v)).toBe("+8801712345678");
  });
  it.each(["01212345678", "0171234567", "017123456789", "+12025550100", "abc", "", "+1712345678"])(
    "rejects %j",
    (v) => {
      expect(normalizePhone(v)).toBeNull();
    },
  );
  it("formats for reading", () => {
    expect(formatPhone("+8801712345678")).toBe("+880 1712-345678");
  });
});

describe("normalizeWhatsapp", () => {
  it.each([
    "01712345678",
    "+8801712345678",
    "wa.me/8801712345678",
    "https://wa.me/8801712345678",
    "https://wa.me/+8801712345678?text=hi",
    "https://api.whatsapp.com/send?phone=8801712345678",
    "whatsapp://send?phone=8801712345678",
  ])("reads %j", (v) => {
    expect(normalizeWhatsapp(v)).toBe("https://wa.me/8801712345678");
  });
  it("keeps other countries' numbers", () => {
    expect(normalizeWhatsapp("+1 (202) 555-0100")).toBe("https://wa.me/12025550100");
  });
  it.each([
    "https://wa.me/88017abc",
    "wa.me/12",
    "+12",
    "01212345678",
    "https://example.com/8801712345678",
    "",
  ])("rejects %j", (v) => {
    expect(normalizeWhatsapp(v)).toBeNull();
  });
});

describe("normalizeMessenger", () => {
  it.each([
    "m.me/some.name",
    "https://m.me/some.name",
    "facebook.com/some.name",
    "https://www.facebook.com/some.name",
    "https://m.facebook.com/some.name/",
    "web.facebook.com/some.name",
    "fb.com/some.name",
    "messenger.com/t/some.name",
    "some.name",
  ])("reads %j", (v) => {
    expect(normalizeMessenger(v)).toBe("https://m.me/some.name");
  });
  it("keeps numeric-id profile links", () => {
    expect(normalizeMessenger("facebook.com/profile.php?id=1000123")).toBe(
      "https://www.facebook.com/profile.php?id=1000123",
    );
  });
  it.each([
    "https://twitter.com/someone",
    "https://evil.com/m.me/x",
    "facebook.com",
    "abc",
    "facebook.com/profile.php",
    "",
  ])("rejects %j", (v) => {
    expect(normalizeMessenger(v)).toBeNull();
  });
});

describe("contactsInput normalizes", () => {
  it("stores normalized values and drops blanks", () => {
    expect(
      contactsInput.parse({
        phone: "0171 234-5678",
        whatsapp: "wa.me/8801712345678",
        messenger: " ",
      }),
    ).toEqual({ phone: "+8801712345678", whatsapp: "https://wa.me/8801712345678" });
  });
  it("points at the field that cannot be read", () => {
    const r = contactsInput.safeParse({ phone: "01212345678" });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(["phone"]);
  });
});
