import { z } from "zod";
import { badContactKinds, contactMessages, hasContact } from "../contact";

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
export const reportTargetType = z.enum([
  "user",
  "resource_request",
  "resource_submission",
  "lost_found",
]);

/**
 * The report targets a mod can remove from the queue: the ones with a table in `softDeleteTargets`
 * (a user is banned from the Users screen instead). Shared so the queue only offers Remove where the
 * server will take it; a test keeps this list and `softDeleteTargets` in step.
 */
export const removableReportTargets: readonly z.infer<typeof reportTargetType>[] = [
  "resource_request",
  "resource_submission",
  "lost_found",
];

/** Contact details; only ever returned by the per-post contact endpoint, never in feeds. */
export const contacts = z.object({
  phone: z.string().optional(),
  whatsapp: z.string().optional(),
  messenger: z.string().optional(),
});

/**
 * Contacts as a post form submits them: each filled value is well formed and at least one is filled.
 * Every post type with contacts uses this, so the rule lives once.
 */
export const contactsInput = contacts.superRefine((value, ctx) => {
  for (const kind of badContactKinds(value)) {
    ctx.addIssue({ code: "custom", path: [kind], message: contactMessages[kind] });
  }
  if (!hasContact(value)) {
    ctx.addIssue({ code: "custom", message: "Add at least one way to reach you." });
  }
});

/** `error` is a stable code; `message` is safe to show the user when present. */
export const apiError = z.object({ error: z.string(), message: z.string().optional() });
