import { describe, expect, it } from "vite-plus/test";
import {
  cleanFileName,
  extensionOf,
  fileSizeWords,
  matchesMagic,
  RESOURCE_FILE_NAME_MAX_LENGTH,
  resourceFileType,
} from "./resourceFiles";

// The extension/name checks are the friendly first gate; the signature checks are the server-side
// second gate. These tests keep the shared rulebook aligned between the picker and Worker upload path.
const bytes = (...b: number[]) => new Uint8Array(b);
const ascii = (s: string) => new TextEncoder().encode(s);

describe("resourceFileType", () => {
  it.each([
    "a.pdf",
    "b.PPTX",
    "c.ppt",
    "d.docx",
    "e.xlsx",
    "f.jpg",
    "g.jpeg",
    "h.png",
    "i.webp",
    "j.mp4",
    "k.mov",
    "l.webm",
  ])("allows %s", (name) => expect(resourceFileType(name)).not.toBeNull());

  it.each([
    "a.exe",
    "b.js",
    "c.html",
    "d.svg",
    "e.zip",
    "f.pptm",
    "g.docm",
    "h.bat",
    "noext",
    ".pdf",
    "pdf.",
  ])("refuses %s", (name) => expect(resourceFileType(name)).toBeNull());

  it("takes the content type from the extension, never the browser", () => {
    expect(resourceFileType("Week 1.PDF")?.contentType).toBe("application/pdf");
    expect(extensionOf("archive.tar.gz")).toBe("gz");
  });
});

describe("matchesMagic", () => {
  it("knows each type by its first bytes", () => {
    expect(matchesMagic(resourceFileType("a.pdf")!, ascii("%PDF-1.7"))).toBe(true);
    expect(matchesMagic(resourceFileType("a.pptx")!, bytes(0x50, 0x4b, 0x03, 0x04))).toBe(true);
    expect(
      matchesMagic(
        resourceFileType("a.ppt")!,
        bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1),
      ),
    ).toBe(true);
    expect(matchesMagic(resourceFileType("a.jpg")!, bytes(0xff, 0xd8, 0xff, 0xe0))).toBe(true);
    expect(matchesMagic(resourceFileType("a.webp")!, ascii("RIFF\0\0\0\0WEBPVP8 "))).toBe(true);
    expect(matchesMagic(resourceFileType("a.mp4")!, ascii("\0\0\0\x18ftypmp42"))).toBe(true);
    expect(matchesMagic(resourceFileType("a.webm")!, bytes(0x1a, 0x45, 0xdf, 0xa3))).toBe(true);
  });

  it("refuses a renamed file, and too few bytes", () => {
    expect(matchesMagic(resourceFileType("a.pdf")!, ascii("MZ\x90\0"))).toBe(false);
    expect(matchesMagic(resourceFileType("a.png")!, ascii("%PDF-"))).toBe(false);
    expect(matchesMagic(resourceFileType("a.pdf")!, ascii("%PD"))).toBe(false);
  });
});

describe("cleanFileName", () => {
  it("drops paths, control and bidi characters, and characters Windows refuses", () => {
    expect(cleanFileName("../../etc/passwd.pdf")).toBe("passwd.pdf");
    expect(cleanFileName("C:\\Users\\x\\notes.pdf")).toBe("notes.pdf");
    expect(cleanFileName("evil\u202Efdp.exe")).toBe("evilfdp.exe");
    expect(cleanFileName('a<b>:"c|?*.pdf')).toBe("a_b___c___.pdf");
    expect(cleanFileName("  ..hidden   name .pdf ")).toBe("hidden name .pdf");
    expect(cleanFileName("\u0000\u0001")).toBe("");
  });

  it("caps the length and keeps the extension", () => {
    const long = `${"a".repeat(300)}.pdf`;
    const cleaned = cleanFileName(long);
    expect(cleaned.length).toBe(RESOURCE_FILE_NAME_MAX_LENGTH);
    expect(cleaned.endsWith(".pdf")).toBe(true);
  });
});

describe("fileSizeWords", () => {
  it("reads like a person says it", () => {
    expect(fileSizeWords(1)).toBe("1 byte");
    expect(fileSizeWords(2048)).toBe("2 KB");
    expect(fileSizeWords(2.5 * 1024 * 1024)).toBe("2.5 MB");
    expect(fileSizeWords(50 * 1024 * 1024)).toBe("50 MB");
  });
});
