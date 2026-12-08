import { describe, expect, it } from "vite-plus/test";
import { badContactKinds, hasContact, isValidContact } from "./contact";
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
