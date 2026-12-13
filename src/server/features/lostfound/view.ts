import type { z } from "zod";
import type {
  lostFoundDetail,
  lostFoundMine,
  lostFoundSummary,
} from "../../../shared/schemas/lostFound";
import { reasonCategory, type contacts } from "../../../shared/schemas/common";
import type { Role } from "../../middleware/types";
import type { LostFoundRow } from "../../repos/lostFound";
import type { PostPhotoRef } from "../../repos/postPhotos";

type Summary = z.infer<typeof lostFoundSummary>;
type Mine = z.infer<typeof lostFoundMine>;
type Detail = z.infer<typeof lostFoundDetail>;

/** Fields chosen one by one, so a column added to the row later never reaches a response by accident. */
export function toSummary(row: LostFoundRow, cover: PostPhotoRef | null): Summary {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    category: row.category,
    description: row.description,
    place: row.place,
    date: row.date,
    state: row.state,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    cover,
  };
}

const reviewCategoryOf = (row: LostFoundRow) => {
  const parsed = reasonCategory.safeParse(row.reviewCategory);
  return row.status === "rejected" && parsed.success ? parsed.data : null;
};

/** An item in the poster's own list. Owner only: it carries the verification detail. */
export function toMine(
  row: LostFoundRow & { verificationDetail: string | null },
  cover: PostPhotoRef | null,
): Mine {
  return {
    ...toSummary(row, cover),
    status: row.status,
    reviewCategory: reviewCategoryOf(row),
    appealed: row.appealedAt !== null,
    renewals: row.renewals,
    verificationDetail: row.verificationDetail,
  };
}

/**
 * One post. The poster also gets their status, review note, renewals, verification detail and contacts (to prefill the edit form); nobody
 * else does, mods included.
 */
export function toDetail(
  row: LostFoundRow,
  photos: PostPhotoRef[],
  owner: { verificationDetail: string | null; contacts: z.infer<typeof contacts> } | null,
): Detail {
  return {
    ...toSummary(row, photos[0] ?? null),
    mine: owner !== null,
    resolvedAt: row.resolvedAt,
    photos,
    ...(owner
      ? {
          status: row.status,
          reviewCategory: reviewCategoryOf(row),
          renewals: row.renewals,
          verificationDetail: owner.verificationDetail,
          contacts: owner.contacts,
        }
      : {}),
  };
}

/**
 * Whether a viewer who is not the poster may see this post at all: it must be open and unexpired.
 * Resolved and expired posts left the feed, and their detail and contacts go with them. The poster
 * and mods still see them (to look back, or to review a report).
 */
export function isLiveFor(
  row: Pick<LostFoundRow, "authorId" | "state" | "expiresAt">,
  viewer: { id: number; role: Role },
  now: number,
): boolean {
  if (row.authorId === viewer.id || viewer.role === "mod" || viewer.role === "admin") return true;
  return row.state === "open" && row.expiresAt > now;
}
