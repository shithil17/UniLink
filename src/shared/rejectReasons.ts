import type { z } from "zod";
import { linkProblemMessage, type ResourceUrlProblem } from "./resourceUrl";
import type { reasonCategory } from "./schemas/common";

export type ReasonCategory = z.infer<typeof reasonCategory>;

/*
 * The author-facing copy from `docs/reject-reasons.md`. Change both together: the keys, the
 * category-level rule and the callers stay.
 *
 * Category-level only. A message never names a score, a rule, a banned word or what exactly was found,
 * because that would tell someone how to get around the screen.
 */
const MESSAGES: Record<ReasonCategory, string> = {
  prohibited_item: "This post looks like it's about something that can't be posted on UniLink.",
  personal_data:
    "This post seems to include personal details, like an ID or a card number, which can't be posted on UniLink.",
  scam_or_spam: "This post looks like it could be spam or a scam.",
  abuse_or_harassment: "This post has wording that could hurt or harass someone.",
  off_topic: "This post doesn't seem to fit here.",
  fine: "A moderator looked at this post and decided it can't go up as written.",
};

/** The author-facing message for a rejection in this category. */
export function rejectReasonMessage(category: ReasonCategory): string {
  return MESSAGES[category];
}

/** Every category's message, for tests that check none is empty or leaks detail. */
export const rejectReasonMessages: Readonly<Record<ReasonCategory, string>> = MESSAGES;

/**
 * What to tell someone whose chat message was refused. A refused link says which problem it had (the
 * link rule's own words); anything else is the category's sentence, worded for a message.
 */
export function chatRefusalMessage(category: ReasonCategory, link?: ResourceUrlProblem): string {
  if (link && category === "scam_or_spam") return linkProblemMessage(link);
  return MESSAGES[category].replace(/\bpost\b/g, "message");
}
