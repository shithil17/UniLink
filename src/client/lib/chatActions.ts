import { CopyIcon, CornerUpLeftIcon, Trash2Icon, type LucideIcon } from "lucide-react";
import type { ChatMessage, ChatReactionKey } from "../../shared/schemas/chat";

/** The reaction names, for screen readers and labels: the emoji alone says nothing to them. */
export const CHAT_REACTION_LABELS: Record<ChatReactionKey, string> = {
  like: "Like",
  love: "Love",
  haha: "Haha",
  wow: "Wow",
  sad: "Sad",
  angry: "Angry",
};

export type MessageAction = {
  id: string;
  label: string;
  icon: LucideIcon;
  destructive?: boolean;
  run: () => void;
};

/**
 * The actions for one message, as a list: the sheet draws whatever it is given, so moderation
 * (report, remove, mute) adds entries here and nowhere else. Reply and Copy are for everyone; Delete is
 * the author's own.
 */
export function buildMessageActions(
  message: ChatMessage,
  options: {
    mine: boolean;
    onReply: (message: ChatMessage) => void;
    onCopy: (message: ChatMessage) => void;
    onDelete: (message: ChatMessage) => void;
  },
): MessageAction[] {
  const actions: MessageAction[] = [
    { id: "reply", label: "Reply", icon: CornerUpLeftIcon, run: () => options.onReply(message) },
    { id: "copy", label: "Copy text", icon: CopyIcon, run: () => options.onCopy(message) },
  ];
  if (options.mine) {
    actions.push({
      id: "delete",
      label: "Delete",
      icon: Trash2Icon,
      destructive: true,
      run: () => options.onDelete(message),
    });
  }
  return actions;
}
