import type { z } from "zod";
import { messagePreview, type ChatAttachment } from "../../../shared/schemas/chat";
import type { reportTargetType } from "../../../shared/schemas/common";
import { programCodeOfSuffix } from "../../../shared/studentId";
import type { Db } from "../../db/client";
import { chatRepo } from "../../repos/chat";
import { chatFilesRepo } from "../../repos/chatFiles";
import { lostFoundRepo } from "../../repos/lostFound";
import { resourceRequestsRepo, resourceSubmissionsRepo } from "../../repos/resources";
import { resourceSharesRepo } from "../../repos/resourceShares";
import { usersRepo } from "../../repos/users";
import { openRoomByKey } from "../chat/service";

// Reports use this registry to answer three questions for each content type: can this viewer report
// it, what should moderators see in the queue, and who owns it for audit/removal. Registering direct
// shares here lets them use the app's existing report workflow instead of creating a second system.
type ReportTargetType = z.infer<typeof reportTargetType>;

/** How a kind of target takes part in reporting. Each post type adds one entry, with its enum value. */
export type ReportTarget = {
  /**
   * The target's owner, or null when it does not exist or `viewerId` could not see it (a post the
   * reporter is not allowed to read is not found, the same as a missing one).
   */
  find(db: Db, id: number, viewerId: number): Promise<{ ownerId: number } | null>;
  /** Public labels for the queue (a username for a user), by target id. Missing ids have no label. */
  labels(db: Db, ids: number[]): Promise<Map<number, string>>;
  /** The owner's user id (the user themself for a user), by target id. Missing ids have no owner. */
  owners(db: Db, ids: number[]): Promise<Map<number, number>>;
  /** The files, photos and voice notes of each target, so mods can open what was sent. Optional. */
  attachments?(db: Db, ids: number[]): Promise<Map<number, ChatAttachment[]>>;
};

export const reportTargets: Record<ReportTargetType, ReportTarget> = {
  user: {
    async find(db, id) {
      return (await usersRepo(db).findForMods(id)) ? { ownerId: id } : null;
    },
    labels: (db, ids) => usersRepo(db).usernamesByIds(ids),
    async owners(db, ids) {
      const found = await usersRepo(db).usernamesByIds(ids);
      return new Map([...found.keys()].map((id) => [id, id]));
    },
  },
  resource_request: {
    async find(db, id, viewerId) {
      const request = await resourceRequestsRepo(db).find(id);
      if (!request || request.deletedAt !== null) return null;
      // A request is public once it is published; before that only its author can see it.
      if (request.status !== "published" && request.authorId !== viewerId) return null;
      return { ownerId: request.authorId };
    },
    labels: (db, ids) => resourceRequestsRepo(db).labelsByIds(ids),
    owners: (db, ids) => resourceRequestsRepo(db).authorIdsByIds(ids),
  },
  resource_submission: {
    async find(db, id, viewerId) {
      const submission = await resourceSubmissionsRepo(db).find(id);
      if (!submission || submission.deletedAt !== null) return null;
      if (submission.authorId === viewerId) return { ownerId: submission.authorId };
      // Only the requester ever sees a link, and only once it is published.
      if (submission.status !== "published") return null;
      const request = await resourceRequestsRepo(db).find(submission.requestId);
      if (!request || request.deletedAt !== null || request.authorId !== viewerId) return null;
      return { ownerId: submission.authorId };
    },
    // Mods judge a reported link by where it points, so its label is the link itself.
    labels: (db, ids) => resourceSubmissionsRepo(db).urlsByIds(ids),
    owners: (db, ids) => resourceSubmissionsRepo(db).authorIdsByIds(ids),
  },
  resource_share: {
    async find(db, id, viewerId) {
      const shares = resourceSharesRepo(db);
      const share = await shares.find(id);
      if (!share || share.deletedAt !== null) return null;
      if (share.authorId === viewerId) return { ownerId: share.authorId };
      // Only its recipients see a share, and only once it is published.
      if (share.status !== "published" || !(await shares.isRecipient(id, viewerId))) return null;
      return { ownerId: share.authorId };
    },
    // The link, or the file names: what a mod needs to judge it.
    labels: (db, ids) => resourceSharesRepo(db).labelsByIds(ids),
    owners: (db, ids) => resourceSharesRepo(db).authorIdsByIds(ids),
  },
  lost_found: {
    async find(db, id, viewerId) {
      // A held or rejected post is the author's alone, so a stranger cannot report (or probe for) it.
      const post = await lostFoundRepo(db).findVisible(id, { id: viewerId, role: "student" });
      return post ? { ownerId: post.authorId } : null;
    },
    labels: (db, ids) => lostFoundRepo(db).labelsByIds(ids),
    owners: (db, ids) => lostFoundRepo(db).authorIdsByIds(ids),
  },
  chat_message: {
    async find(db, id, viewerId) {
      // A held, refused, removed or expired message is not in the room, so nobody can report it, and a
      // student who cannot open its room gets the same answer as for a message that does not exist.
      const now = Date.now();
      const message = await chatRepo(db).findReportable(id, now);
      if (!message) return null;
      const viewer = await usersRepo(db).findById(viewerId);
      if (!viewer) return null;
      const room = await openRoomByKey(
        db,
        {
          id: viewer.id,
          role: viewer.role,
          programCode: programCodeOfSuffix(viewer.studentSuffix),
        },
        message.roomKey,
        now,
      );
      return room ? { ownerId: message.authorId } : null;
    },
    async labels(db, ids) {
      // A message with no text is named by what it carries: "Photo", "Voice note" or the file name.
      const labels = await chatRepo(db).labelsByIds(ids);
      const bare = ids.filter((id) => labels.get(id) === "");
      if (bare.length > 0) {
        const attachments = await chatFilesRepo(db).attachmentsFor(bare);
        for (const id of bare) labels.set(id, messagePreview("", attachments.get(id) ?? []));
      }
      return labels;
    },
    owners: (db, ids) => chatRepo(db).authorIdsByIds(ids),
    attachments: (db, ids) => chatFilesRepo(db).attachmentsFor(ids),
  },
};
