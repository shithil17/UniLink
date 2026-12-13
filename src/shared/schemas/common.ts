import { z } from "zod";
import { contactKinds, contactMessages, normalizers, type ContactKind } from "../contact";

// Shapes reused across modules. Stubs: each owning phase tightens its own schemas.

export const id = z.coerce.number().int().positive();

/** UTC epoch milliseconds. */
export const instant = z.number().int().nonnegative();

export const pageQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().positive().optional(),
});

export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export const termSeason = z.enum(["spring", "summer", "fall"]);
export const term = z.object({ year: z.number().int(), season: termSeason });

export const postStatus = z.enum(["published", "pending_review", "rejected"]);

export const reasonCategory = z.enum([
  "prohibited_item",
  "personal_data",
  "scam_or_spam",
  "abuse_or_harassment",
  "off_topic",
  "fine",
]);

/** What a report can point at. Each post type adds one value here when it ships. */
// Report target names are shared by the report form, API, moderator queue, soft-delete registry,
// and audit log. Add each new reportable content type here so every layer validates the same names.
export const reportTargetType = z.enum([
  "user",
  "resource_request",
  "resource_submission",
  "resource_share",
  "lost_found",
  "chat_message",
]);

/**
 * The report targets a mod can remove from the queue: the ones with a table in `softDeleteTargets`
 * (a user is banned from the Users screen instead). Shared so the queue only offers Remove where the
 * server will take it; a test keeps this list and `softDeleteTargets` in step.
 */
export const removableReportTargets: readonly z.infer<typeof reportTargetType>[] = [
  "resource_request",
  "resource_submission",
  "resource_share",
  "lost_found",
  "chat_message",
];

/** Contact details; only ever returned by the per-post contact endpoint, never in feeds. */
export const contacts = z.object({
  phone: z.string().optional(),
  whatsapp: z.string().optional(),
  messenger: z.string().optional(),
});

/** One contact as typed: trimmed, read forgivingly and stored normalized. Blank means not given. */
const contactField = (kind: ContactKind) =>
  z
    .string()
    .optional()
    .transform((raw, ctx) => {
      const typed = (raw ?? "").trim();
      if (!typed) return undefined;
      const normalized = normalizers[kind](typed);
      if (normalized === null) {
        ctx.addIssue({ code: "custom", message: contactMessages[kind] });
        return z.NEVER;
      }
      return normalized;
    });

/**
 * Contacts as a post form submits them: each filled value is read forgivingly and stored normalized
 * (`+8801…`, `https://wa.me/…`, `https://m.me/…`), and at least one is filled. Every post type with
 * contacts uses this, so the rule lives once. The input type is free text; the output is normalized.
 */
export const contactsInput = z
  .object({
    phone: contactField("phone").optional(),
    whatsapp: contactField("whatsapp").optional(),
    messenger: contactField("messenger").optional(),
  })
  .superRefine((value, ctx) => {
    if (!contactKinds.some((k) => value[k])) {
      ctx.addIssue({ code: "custom", message: "Add at least one way to reach you." });
    }
  });

/** `error` is a stable code; `message` is safe to show the user when present. */
export const apiError = z.object({ error: z.string(), message: z.string().optional() });
