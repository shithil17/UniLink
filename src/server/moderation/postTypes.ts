import type { ChatAttachment } from "../../shared/schemas/chat";
import type { PushSender } from "../adapters/push";
import type { Db } from "../db/client";
import { chatMessagePostType } from "../features/chat/postTypes";
import {
  resourceRequestPostType,
  resourceSharePostType,
  resourceSubmissionPostType,
} from "../features/resources/postTypes";
import { lostFoundPostType } from "../features/lostfound/postTypes";
import type { ModeratedPostTable } from "../repos/moderatedPosts";

/** One kind of user-written post, as the review queue and the mod decisions see it. */
export type ModeratedPostType = {
  table: ModeratedPostTable;
  /**
   * The text that was screened, one entry per field, taken from the whole row. The queue shows it to
   * mods. Return the screened fields only: never a contact detail, a grade or a private field.
   */
  screenedText(row: Record<string, unknown>): string[];
  /** The keys of the post's photos, cover first, so the queue can show a mod what was uploaded. Optional. */
  photos?(db: Db, id: number): Promise<string[]>;
  /** The files, photos and voice notes of the post, so the queue can show a mod what was sent. Optional. */
  attachments?(db: Db, id: number): Promise<ChatAttachment[]>;
  /**
   * Runs once a mod approves a held post, after the author is told: the side effect the post would have
   * had if the screen had published it (a fan-out notification, say). Optional.
   */
  afterApprove?(db: Db, id: number, opts: { now: number; push?: PushSender | null }): Promise<void>;
};

export type ModeratedPostTypes = Readonly<Record<string, ModeratedPostType>>;

/**
 * Every post type that goes through screening, keyed by the target type written to the audit log.
 * A post type adds one line here when it ships; its table needs `id`, `author_id`, the shared
 * `moderationColumns` and `deleted_at`. The mod queue, approve and reject, and "ask a moderator" then
 * work on it with no other change.
 */
export const moderatedPostTypes: ModeratedPostTypes = {
  // A resource share enters the same screening queue as resource requests and responses. Its
  // `afterApprove` hook notifies recipients only after the moderator makes it visible.
  resource_request: resourceRequestPostType,
  resource_submission: resourceSubmissionPostType,
  resource_share: resourceSharePostType,
  lost_found: lostFoundPostType,
  chat_message: chatMessagePostType,
};

/** The registered type for a key from a request. Own keys only, so "constructor" is not a post type. */
export function postTypeOf(types: ModeratedPostTypes, key: string): ModeratedPostType | undefined {
  return Object.hasOwn(types, key) ? types[key] : undefined;
}
