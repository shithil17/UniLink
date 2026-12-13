import type { z } from "zod";
import type { postStatus } from "../../shared/schemas/common.ts";
import { limits } from "../limits";
import { runRules, type ReasonCategory, type RuleFlag, type RuleInput } from "./rules";

export type PostStatus = z.infer<typeof postStatus>;
export type Verdict = "approve" | "review" | "reject";

/** The text, photos and contacts of one post or edit. See `RuleInput`. Contacts are checked, never sent to the model. */
export type ScreenInput = RuleInput;

export type ScreenDeps = {
  /**
   * Test-only. Holds every post that passes the rules for review, so the mod queue can be exercised.
   * Set from the `SCREEN_FORCE_REVIEW` binding by `forceReviewFromEnv()`.
   */
  forceReview?: boolean;
};

/** Which link in the chain decided: the rules (a hit rejects, a pass publishes) or the test-only switch. */
export type ScreenSource = "rules" | "forced";

export type ScreenOutcome = {
  verdict: Verdict;
  /** The status to store on the post. */
  status: PostStatus;
  category: ReasonCategory;
  source: ScreenSource;
  /** The rules that fired. Empty unless the source is `rules`. */
  flags: RuleFlag[];
  confidence: number | null;
  /** Per-category model scores. Always empty until an optional model step is added. */
  scores: Record<string, number>;
  /** The model that judged it. Always null while the rules decide alone. */
  modelName: string | null;
  /** The screened text with IDs and card numbers blanked, cut to a length that fits an audit row. */
  snapshot: string;
};

const STATUS_FOR: Record<Verdict, PostStatus> = {
  approve: "published",
  review: "pending_review",
  reject: "rejected",
};

/**
 * Reads the test-only forced-review switch. Only the exact value "1" turns it on, and it is unset in
 * every deployed environment by default. Set `SCREEN_FORCE_REVIEW=1` in `.dev.vars` (or as a staging
 * secret while exercising the queue) and remove it afterwards.
 */
export function forceReviewFromEnv(env: { SCREEN_FORCE_REVIEW?: string }): boolean {
  return env.SCREEN_FORCE_REVIEW === "1";
}

function outcome(
  verdict: Verdict,
  snapshot: string,
  rest: Pick<ScreenOutcome, "category" | "source"> & Partial<ScreenOutcome>,
): ScreenOutcome {
  return {
    verdict,
    status: STATUS_FOR[verdict],
    flags: [],
    confidence: null,
    scores: {},
    modelName: null,
    snapshot,
    ...rest,
  };
}

/**
 * The screening pipeline: the deterministic rules, then a verdict. Every user-written post calls this
 * on create and on any edit that changes screened text or photos.
 *
 * - A rule violation rejects at once.
 * - A post that passes the rules is published at once ("post first"). Review happens on report: three
 *   distinct reporters hide it (see `autoHide.ts`). No model is called here; the adapter in
 *   `adapters/modelStep.ts` is kept for an optional later step.
 * - It decides only; `recordScreening()` writes the audit row once the post has an id.
 */
export async function screen(input: ScreenInput, deps: ScreenDeps = {}): Promise<ScreenOutcome> {
  const rules = runRules(input);
  const snapshot = rules.redactedText.slice(0, limits.screen.snapshotMaxLength);

  if (rules.flags.length > 0) {
    return outcome("reject", snapshot, {
      category: rules.category,
      source: "rules",
      flags: rules.flags,
    });
  }
  if (deps.forceReview) {
    return outcome("review", snapshot, { category: "fine", source: "forced" });
  }
  return outcome("approve", snapshot, { category: "fine", source: "rules" });
}

/** The moderation columns of a post row for this outcome, to spread into the insert or update. */
export function moderationValues(result: ScreenOutcome) {
  return {
    status: result.status,
    moderationCategory: result.category,
    moderationFlags: JSON.stringify(result.flags.map((f) => f.rule)),
    moderationConfidence: result.confidence,
    moderationModel: result.modelName,
    // A fresh screening supersedes any earlier "ask a moderator" tap.
    moderationAppealedAt: null,
  };
}
