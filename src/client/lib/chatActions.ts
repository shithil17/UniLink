import { CopyIcon, CornerUpLeftIcon, Trash2Icon, type LucideIcon } from "lucide-react";
import type { ChatMessage } from "../../shared/schemas/chat";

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
