import { resourceRequests, resourceShares, resourceSubmissions } from "../../db/schema";
import type { ModeratedPostType } from "../../moderation/postTypes";
import { announceRequest, announceShare, announceSubmission } from "./announce";

// The moderation system needs to know which database row represents each kind of user-written
// resource content, which text to screen, and what to do after approval. File bytes are not prose and
// are not sent to screening; their accompanying notes and links still follow the existing policy.
/** The note, for the mod queue. A request has no link of its own. */
const noteOnly = (row: Record<string, unknown>): string[] =>
  typeof row.note === "string" && row.note !== "" ? [row.note] : [];

/**
 * The link first, then the note. The link is checked by the shared URL rule rather than screened as
 * text, but a mod approving a held link has to see where it points, even when it has no note.
 */
const urlThenNote = (row: Record<string, unknown>): string[] => [
  ...(typeof row.url === "string" && row.url !== "" ? [row.url] : []),
  // A file delivery has no link. The files are never screened as text; a mod opens them from the report
  // queue or the download route.
  ...(row.kind === "file" ? ["(Sent as files)"] : []),
  ...noteOnly(row),
];

export const resourceRequestPostType: ModeratedPostType = {
  table: resourceRequests,
  screenedText: noteOnly,
  // A held request is announced when a mod approves it, not before.
  afterApprove: (db, id, opts) => announceRequest(db, id, opts),
};

export const resourceSubmissionPostType: ModeratedPostType = {
  table: resourceSubmissions,
  screenedText: urlThenNote,
  afterApprove: (db, id, opts) => announceSubmission(db, id, opts),
};

export const resourceSharePostType: ModeratedPostType = {
  table: resourceShares,
  screenedText: urlThenNote,
  // A held share reaches its recipients when a mod approves it, not before.
  afterApprove: (db, id, opts) => announceShare(db, id, opts),
};
