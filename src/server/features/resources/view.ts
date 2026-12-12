import type { z } from "zod";
import type {
  resourceFileMeta,
  resourceRequest,
  resourceShareView,
  resourceSubmissionForRequester,
  resourceSubmissionOwn,
} from "../../../shared/schemas/resources";
import type { AttachedFile } from "../../repos/resourceFiles";
import type {
  ResourceRequestWithFaculty,
  ResourceSubmissionRow,
  SubmissionWithUploader,
} from "../../repos/resources";
import type { ReceivedShare, ResourceShareRow, SentShare } from "../../repos/resourceShares";

// Repositories return database-shaped records; this module turns them into the shared API shapes
// shown on screens. Keeping that translation here is important because sender, requester, helper,
// and recipient views intentionally contain different details even when they refer to one delivery.
type RequestView = z.infer<typeof resourceRequest>;
type RequesterSubmissionView = z.infer<typeof resourceSubmissionForRequester>;
type OwnSubmissionView = z.infer<typeof resourceSubmissionOwn>;
type FileMetaView = z.infer<typeof resourceFileMeta>;
type ShareView = z.infer<typeof resourceShareView>;

/**
 * A delivered file as the screens show it. `gone` is true when its delivery is removed, withdrawn or
 * turned down: the file is then `removed` for everyone. Otherwise it is `available` until its purge
 * time and `expired` after it (or once the purge has deleted the bytes). Never the storage key.
 */
export function toFileMeta(f: AttachedFile, gone: boolean, now: number): FileMetaView {
  const available = !gone && f.status === "stored" && f.purgeAfter !== null && f.purgeAfter > now;
  return {
    id: f.id,
    name: f.name,
    size: f.sizeBytes,
    contentType: f.contentType,
    state: gone ? "removed" : available ? "available" : "expired",
    availableUntil: available ? f.purgeAfter : null,
  };
}

/** The files of one delivery, from a list fetched for many. */
export const filesOf = (
  files: AttachedFile[],
  key: "submissionId" | "shareId",
  id: number,
): AttachedFile[] => files.filter((f) => f[key] === id);

/** A submission's files are gone for everyone once it is removed or turned down. */
const submissionGone = (s: Pick<ResourceSubmissionRow, "deletedAt" | "rejectedAt" | "status">) =>
  s.deletedAt !== null || s.rejectedAt !== null || s.status === "rejected";

/**
 * Where a request stands at `now`. Worked out when it is read, so a request past its expiry never
 * shows as open even before the cron has purged it.
 */
export function requestState(
  r: Pick<ResourceRequestWithFaculty, "fulfilledAt" | "expiresAt">,
  now: number,
): RequestView["state"] {
  if (r.fulfilledAt !== null) return "fulfilled";
  return r.expiresAt <= now ? "expired" : "open";
}

/** A request as anyone who may see it reads it. Never carries a link or another student's identity. */
export function toRequestView(r: ResourceRequestWithFaculty, now: number): RequestView {
  return {
    id: r.id,
    courseCode: r.courseCode,
    facultyId: r.facultyId,
    faculty:
      r.facultyId !== null && r.facultyName !== null
        ? { name: r.facultyName, initials: r.facultyInitials }
        : null,
    note: r.note,
    status: r.status,
    state: requestState(r, now),
    expiresAt: r.expiresAt,
    fulfilledAt: r.fulfilledAt,
    createdAt: r.createdAt,
  };
}

/** The decision on a link: accepted when it is the one the request was fulfilled with. */
export function submissionDecision(
  s: Pick<ResourceSubmissionRow, "id" | "rejectedAt">,
  acceptedSubmissionId: number | null,
): OwnSubmissionView["decision"] {
  if (acceptedSubmissionId === s.id) return "accepted";
  return s.rejectedAt !== null ? "rejected" : "open";
}

/** A link or files as the requester sees them: the URL or the files, and the uploader's handle. */
export function toRequesterSubmission(
  s: SubmissionWithUploader,
  acceptedSubmissionId: number | null,
  files: AttachedFile[],
  now: number,
): RequesterSubmissionView {
  const gone = submissionGone(s);
  return {
    id: s.id,
    kind: s.kind,
    url: s.url,
    files: files.map((f) => toFileMeta(f, gone, now)),
    receivedAt: s.receivedAt,
    note: s.note,
    uploader: s.uploader ?? "",
    decision: submissionDecision(s, acceptedSubmissionId),
    sameFaculty: s.sameFaculty,
    createdAt: s.createdAt,
  };
}

/** A link or files as their uploader sees them. */
export function toOwnSubmission(
  s: ResourceSubmissionRow,
  acceptedSubmissionId: number | null,
  files: AttachedFile[],
  now: number,
): OwnSubmissionView {
  const gone = submissionGone(s);
  return {
    id: s.id,
    kind: s.kind,
    url: s.url,
    files: files.map((f) => toFileMeta(f, gone, now)),
    receivedAt: s.receivedAt,
    note: s.note,
    status: s.status,
    decision: submissionDecision(s, acceptedSubmissionId),
    createdAt: s.createdAt,
  };
}

/**
 * Where a share stands: removed by a mod, withdrawn by its sender, expired once none of its files can
 * be downloaded any more, otherwise active. A link share does not expire before its history is purged.
 */
export function shareState(
  share: Pick<ResourceShareRow, "kind" | "deletedAt" | "withdrawnAt">,
  files: FileMetaView[],
): ShareView["state"] {
  if (share.deletedAt !== null) return "removed";
  if (share.withdrawnAt !== null) return "withdrawn";
  if (share.kind === "file" && !files.some((f) => f.state === "available")) return "expired";
  return "active";
}

/** A share as its sender sees it: counts of recipients and receipts, never who they are. */
export function toSentShareView(s: SentShare, files: AttachedFile[], now: number): ShareView {
  const gone = s.deletedAt !== null || s.withdrawnAt !== null || s.status === "rejected";
  const meta = files.map((f) => toFileMeta(f, gone, now));
  return {
    id: s.id,
    mine: true,
    sender: null,
    kind: s.kind,
    url: s.url,
    note: s.note,
    status: s.status,
    state: shareState(s, meta),
    files: meta,
    recipientCount: s.recipientCount,
    receivedCount: s.receivedCount,
    receivedAt: null,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
  };
}

/**
 * A share as one recipient sees it: the sender's handle and their own receipt. A removed share shows
 * no link, note or file names (a mod took them down); a withdrawn one keeps its file names but no
 * link, and its files are `removed`.
 */
export function toReceivedShareView(
  s: ReceivedShare,
  files: AttachedFile[],
  now: number,
): ShareView {
  const removed = s.deletedAt !== null;
  const gone = removed || s.withdrawnAt !== null;
  const meta = removed ? [] : files.map((f) => toFileMeta(f, gone, now));
  return {
    id: s.id,
    mine: false,
    sender: s.sender ?? "",
    kind: s.kind,
    url: gone ? null : s.url,
    note: removed ? null : s.note,
    status: s.status,
    state: shareState(s, meta),
    files: meta,
    recipientCount: null,
    receivedCount: null,
    receivedAt: s.receivedAt,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
  };
}
