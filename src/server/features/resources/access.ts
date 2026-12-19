import type { Role } from "../../middleware/types";
import type { FileForDownload } from "../../repos/resourceFiles";

// A file id is not a secret key: every download must still be authorized against the database.
// These helpers turn the linked request/share state into one clear allow, hidden, or expired answer.
// The same module also creates a safe attachment header so a student's uploaded document is saved
// by the browser instead of being interpreted as a web page served from UniLink.
export type DownloadDecision = "ok" | "not_found" | "gone";

/**
 * Who may download an uploaded file, decided from the file and its delivery:
 * - the requester of the request a published, live file submission answers;
 * - a recipient of a published, live direct share (`isShareRecipient`);
 * - the uploader, while their delivery is not removed;
 * - a mod or admin, to judge a report or a held post.
 * Anyone else gets `not_found`, the same answer as a file that does not exist, so a file id reveals
 * nothing. Someone allowed gets `gone` once the bytes are due or purged.
 */
export function downloadDecision(
  file: FileForDownload,
  viewer: { id: number; role: Role },
  isShareRecipient: boolean,
  now: number,
): DownloadDecision {
  const sub = file.submission;
  const share = file.share;
  const parentRemoved =
    (sub !== null && (sub.deletedAt !== null || sub.requestDeletedAt !== null)) ||
    (share !== null && share.deletedAt !== null);
  // REVIEW: these two staff checks are unconditional. As written, any moderator/admin who obtains a
  // numeric file id can download any still-stored file, even without an open report. The rest of the
  // policy comment describes the likely intent, but this function receives no report context; confirm
  // this broader staff access is acceptable or narrow it before production use.
  const allowed =
    viewer.role === "mod" ||
    viewer.role === "admin" ||
    (file.uploaderId === viewer.id && !parentRemoved) ||
    (sub !== null &&
      sub.requestAuthorId === viewer.id &&
      sub.status === "published" &&
      sub.deletedAt === null &&
      sub.rejectedAt === null &&
      sub.requestDeletedAt === null) ||
    (share !== null &&
      isShareRecipient &&
      share.status === "published" &&
      share.deletedAt === null &&
      share.withdrawnAt === null);
  if (!allowed) return "not_found";
  const staff = viewer.role === "mod" || viewer.role === "admin";
  // Staff can open a stored file until the purge deletes it, so a report can still be judged.
  if (file.status !== "stored") return "gone";
  if (!staff && file.attachedAt !== null && (file.purgeAfter === null || file.purgeAfter <= now)) {
    return "gone";
  }
  return "ok";
}

/**
 * A `Content-Disposition` value that is safe for any name: an ASCII fallback in `filename` and the
 * real name in `filename*` (RFC 6266 / 5987), always as an attachment so the browser never renders it.
 */
export function attachmentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * The headers every served upload carries: never rendered as a page by the app's origin (`sandbox`),
 * never sniffed into another type, never sent to another origin or as a referrer. Callers add the
 * content type, disposition and cache headers.
 */
export const FILE_SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox; default-src 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
} as const;
