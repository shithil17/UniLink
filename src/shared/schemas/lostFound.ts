import { z } from "zod";
import { isDateKey } from "../calendar";
import {
  contacts,
  contactsInput,
  id,
  instant,
  page,
  pageQuery,
  postStatus,
  reasonCategory,
} from "./common";
import { postPhoto, postPhotoList } from "./photos";

// Field caps live here (not in limits.ts) so the form and the server read one number; limits.ts
// re-exports them with their ceiling comments.
export const LOST_FOUND_TITLE_MAX_LENGTH = 80;
export const LOST_FOUND_DESCRIPTION_MAX_LENGTH = 600;
export const LOST_FOUND_PLACE_MAX_LENGTH = 100;
export const LOST_FOUND_VERIFICATION_MAX_LENGTH = 300;
export const LOST_FOUND_KEYWORD_MAX_LENGTH = 60;
export const LOST_FOUND_MAX_RENEWALS = 1;
export const LOST_FOUND_DATE_MAX_AGE_DAYS = 90;

export const lostFoundType = z.enum(["lost", "found"]);
export const lostFoundCategory = z.enum([
  "id_or_card",
  "wallet",
  "phone",
  "laptop_or_charger",
  "bag",
  "keys",
  "books_or_notes",
  "other",
]);
export const lostFoundState = z.enum(["open", "resolved"]);

/** The Asia/Dhaka calendar day the item was lost or found, "YYYY-MM-DD". The UI shows it day-month-year. */
const dateKey = z.string().refine(isDateKey, "Pick a valid date.");

const text = (max: number, what: string) =>
  z.string().trim().min(1, `Add ${what}.`).max(max, `Keep ${what} under ${max} characters.`);

/**
 * A lost-and-found post as the form submits it (the `data` JSON of the multipart create and edit).
 * The verification detail is a found-post field only: a note the poster keeps to check a claimant.
 */
export const lostFoundInput = z
  .object({
    type: lostFoundType,
    title: text(LOST_FOUND_TITLE_MAX_LENGTH, "a title"),
    category: lostFoundCategory,
    description: text(LOST_FOUND_DESCRIPTION_MAX_LENGTH, "a description"),
    place: text(LOST_FOUND_PLACE_MAX_LENGTH, "a place"),
    date: dateKey,
    contacts: contactsInput,
    /** Found posts only. Visible to the poster alone. */
    verificationDetail: z
      .string()
      .trim()
      .max(
        LOST_FOUND_VERIFICATION_MAX_LENGTH,
        `Keep the verification detail under ${LOST_FOUND_VERIFICATION_MAX_LENGTH} characters.`,
      )
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.type !== "found" && (value.verificationDetail ?? "") !== "") {
      ctx.addIssue({
        code: "custom",
        path: ["verificationDetail"],
        message: "A verification detail is only for found posts.",
      });
    }
  });

export type LostFoundInput = z.infer<typeof lostFoundInput>;

/** The feed filters (URL search params). Every filter is optional; the feed is newest first. */
export const lostFoundFeedQuery = pageQuery.extend({
  type: lostFoundType.optional(),
  category: lostFoundCategory.optional(),
  place: z.string().trim().max(LOST_FOUND_PLACE_MAX_LENGTH).optional(),
  date: dateKey.optional(),
  q: z.string().trim().max(LOST_FOUND_KEYWORD_MAX_LENGTH).optional(),
});

export type LostFoundFeedQuery = z.infer<typeof lostFoundFeedQuery>;

/**
 * Feed item: no contacts and never the verification detail. `cover` is the first photo, loaded from
 * `/api/photos/<key>`.
 */
export const lostFoundSummary = z.object({
  id,
  type: lostFoundType,
  title: z.string(),
  category: lostFoundCategory,
  description: z.string(),
  place: z.string(),
  date: dateKey,
  state: lostFoundState,
  createdAt: instant,
  expiresAt: instant,
  cover: postPhoto.nullable(),
});

export const lostFoundFeedPage = page(lostFoundSummary);

/** The poster's own list: every status, with what they need to act on it. Owner only. */
export const lostFoundMine = lostFoundSummary.extend({
  status: postStatus,
  /** Why a post was rejected, for the author's note. Null otherwise. */
  reviewCategory: reasonCategory.nullable(),
  /** True after "Ask a moderator to look" until the next screening. */
  appealed: z.boolean(),
  renewals: z.number().int().nonnegative(),
  verificationDetail: z.string().nullable(),
});

export const lostFoundMinePage = page(lostFoundMine);

/**
 * One post. `verificationDetail`, `contacts`, `status`, `reviewCategory` and `renewals` are the owner's: they are
 * absent for anyone else. Anyone else gets contacts only from `GET /api/lostfound/:id/contact`; the poster's own detail carries theirs.
 */
export const lostFoundDetail = lostFoundSummary.extend({
  mine: z.boolean(),
  resolvedAt: instant.nullable(),
  photos: postPhotoList,
  status: postStatus.optional(),
  reviewCategory: reasonCategory.nullable().optional(),
  renewals: z.number().int().nonnegative().optional(),
  verificationDetail: z.string().nullable().optional(),
  /** The poster's own contacts, to prefill the edit form. Absent for anyone else. */
  contacts: contacts.optional(),
});

export type LostFoundSummary = z.infer<typeof lostFoundSummary>;
export type LostFoundMine = z.infer<typeof lostFoundMine>;
export type LostFoundDetail = z.infer<typeof lostFoundDetail>;
