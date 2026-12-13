// This is the shared file rulebook used by both the browser and Worker: the browser can explain a
// refusal before upload, while the server repeats the check because client-side checks can be bypassed.
// What a student may upload as course material, shared by the upload form and the Worker. The browser
// uses it to refuse a file early; the Worker applies it again and then checks the stored bytes against
// the type the name claims, so neither the browser's name, MIME type nor size is ever trusted.

/** The kinds of file the screens name. */
export type ResourceFileKind = "pdf" | "slides" | "document" | "sheet" | "image" | "video";

type FileType = {
  kind: ResourceFileKind;
  /** The Content-Type the server stores and serves. Never the browser's. */
  contentType: string;
  /** The leading bytes every file of this type starts with. */
  magic: Magic;
};

type Magic = "pdf" | "ole" | "zip" | "png" | "jpeg" | "webp" | "iso_media" | "matroska";

/**
 * Allowed extensions. Course material only: documents, slides, sheets, images and video. No archives,
 * scripts, executables, HTML, SVG or macro-enabled Office files (`.pptm`, `.docm`, `.xlsm`).
 *
 * ceiling: a fixed list of common course formats. A modern Office file is a zip, so its magic number
 * cannot rule out a renamed archive; it is served as a download with `nosniff` and never opened by
 * the app. Revisit if students need another format or reports show abuse of the zip-based types.
 */
const FILE_TYPES: Readonly<Record<string, FileType>> = {
  pdf: { kind: "pdf", contentType: "application/pdf", magic: "pdf" },
  ppt: { kind: "slides", contentType: "application/vnd.ms-powerpoint", magic: "ole" },
  pptx: {
    kind: "slides",
    contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    magic: "zip",
  },
  doc: { kind: "document", contentType: "application/msword", magic: "ole" },
  docx: {
    kind: "document",
    contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    magic: "zip",
  },
  xls: { kind: "sheet", contentType: "application/vnd.ms-excel", magic: "ole" },
  xlsx: {
    kind: "sheet",
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    magic: "zip",
  },
  png: { kind: "image", contentType: "image/png", magic: "png" },
  jpg: { kind: "image", contentType: "image/jpeg", magic: "jpeg" },
  jpeg: { kind: "image", contentType: "image/jpeg", magic: "jpeg" },
  webp: { kind: "image", contentType: "image/webp", magic: "webp" },
  mp4: { kind: "video", contentType: "video/mp4", magic: "iso_media" },
  mov: { kind: "video", contentType: "video/quicktime", magic: "iso_media" },
  webm: { kind: "video", contentType: "video/webm", magic: "matroska" },
};

/** The extensions as the screens list them: "PDF, PPT, PPTX, ...". */
export const RESOURCE_FILE_EXTENSIONS: readonly string[] = Object.keys(FILE_TYPES);

/** For the file picker's `accept` attribute. */
export const RESOURCE_FILE_ACCEPT = RESOURCE_FILE_EXTENSIONS.map((e) => `.${e}`).join(",");

/** How many leading bytes `matchesMagic` needs. */
export const RESOURCE_FILE_SNIFF_BYTES = 16;

/** Longest file name kept, in characters, extension included. */
export const RESOURCE_FILE_NAME_MAX_LENGTH = 120;

/** The lowercase extension of a name, or "" when it has none. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 || dot === name.length - 1 ? "" : name.slice(dot + 1).toLowerCase();
}

/** The allowed type for a file name, by its extension, or null when the extension is not allowed. */
export function resourceFileType(name: string): FileType | null {
  const ext = extensionOf(name);
  return Object.hasOwn(FILE_TYPES, ext) ? FILE_TYPES[ext] : null;
}

/**
 * A file name that is safe to store and to put in a download header: no path, no control or bidi
 * characters, no characters Windows refuses, single spaces, trimmed, at most the length cap with the
 * extension kept. Returns "" when nothing usable is left.
 */
export function cleanFileName(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? "";
  const cleaned = base
    .normalize("NFC")
    // Control characters, and the bidi overrides that can disguise an extension ("txt.exe" shown as "exe.txt").
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, "")
    .replace(/[<>:"|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  if (cleaned.length <= RESOURCE_FILE_NAME_MAX_LENGTH) return cleaned;
  const ext = extensionOf(cleaned);
  const keep = RESOURCE_FILE_NAME_MAX_LENGTH - (ext ? ext.length + 1 : 0);
  return ext ? `${cleaned.slice(0, keep).trimEnd()}.${ext}` : cleaned.slice(0, keep);
}

const startsWith = (b: Uint8Array, bytes: readonly number[], at = 0) =>
  b.length >= at + bytes.length && bytes.every((v, i) => b[at + i] === v);

const ascii = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));

/** Whether the first bytes of a file are what its type promises. */
export function matchesMagic(type: Pick<FileType, "magic">, head: Uint8Array): boolean {
  switch (type.magic) {
    case "pdf":
      return startsWith(head, ascii("%PDF-"));
    case "ole":
      return startsWith(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    case "zip":
      return startsWith(head, [0x50, 0x4b, 0x03, 0x04]);
    case "png":
      return startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "jpeg":
      return startsWith(head, [0xff, 0xd8, 0xff]);
    case "webp":
      return startsWith(head, ascii("RIFF")) && startsWith(head, ascii("WEBP"), 8);
    case "iso_media":
      return startsWith(head, ascii("ftyp"), 4);
    case "matroska":
      return startsWith(head, [0x1a, 0x45, 0xdf, 0xa3]);
  }
}

/** "2.4 MB", "830 KB", "12 bytes". Binary units, one decimal under 10. */
export function fileSizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} byte${bytes === 1 ? "" : "s"}`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1).replace(/\.0$/, "") : Math.round(value)} ${units[unit]}`;
}
