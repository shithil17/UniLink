import { chatMessages } from "../../db/schema";
import type { ModeratedPostType } from "../../moderation/postTypes";

/**
 * The text a mod reads in the queue: the message body. Chat has no "ask a moderator" route, so a
 * refused message stays refused; a held one waits in the queue, and approving it announces it to the
 * room (the shared hook), where it appears only until it expires (a day in a program room, a week in a course room).
 */
export const chatMessagePostType: ModeratedPostType = {
  table: chatMessages,
  screenedText: (row) => (typeof row.body === "string" ? [row.body] : []),
};
