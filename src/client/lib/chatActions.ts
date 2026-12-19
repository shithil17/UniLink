import {
  CopyIcon,
  CornerUpLeftIcon,
  FlagIcon,
  MessageSquareXIcon,
  Trash2Icon,
  Volume2Icon,
  VolumeXIcon,
  type LucideIcon,
} from "lucide-react";
import { canActOn, type Role } from "../../shared/modPolicy";
import type { ChatMessage, ChatReactionKey } from "../../shared/schemas/chat";
import type { ModUser } from "../../shared/schemas/moderation";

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
  /** Drawn dimmed and not pressable, so the row keeps its place while its answer is pending. */
  disabled?: boolean;
  run: () => void;
};

/**
 * The actions for one message, as a list: the sheet draws whatever it is given. Reply and Copy are
 * for everyone; Delete is the author's own; Report is for anyone else's message. A mod or admin also
 * gets Remove and always a Mute row, so the sheet never grows: it is disabled until `author` (looked
 * up from the mod API, because a message carries no user id) answers, and stays disabled when they
 * may not act on that person or the lookup failed. Once known it is Mute or Unmute.
 */
export function buildMessageActions(
  message: ChatMessage,
  options: {
    mine: boolean;
    viewerRole: Role;
    /** The message's author as mods see a user; null or undefined until it is known. */
    author?: Pick<ModUser, "role" | "mute"> | null;
    onReport: (message: ChatMessage) => void;
    onRemove: (message: ChatMessage) => void;
    onMute: (message: ChatMessage) => void;
    onUnmute: (message: ChatMessage) => void;
    onReply: (message: ChatMessage) => void;
    onCopy: (message: ChatMessage) => void;
    onDelete: (message: ChatMessage) => void;
  },
): MessageAction[] {
  const actions: MessageAction[] = [
    { id: "reply", label: "Reply", icon: CornerUpLeftIcon, run: () => options.onReply(message) },
  ];
  // A message with only files has no text to copy.
  if (message.body.trim() !== "") {
    actions.push({
      id: "copy",
      label: "Copy text",
      icon: CopyIcon,
      run: () => options.onCopy(message),
    });
  }
  if (options.mine) {
    actions.push({
      id: "delete",
      label: "Delete",
      icon: Trash2Icon,
      destructive: true,
      run: () => options.onDelete(message),
    });
    return actions;
  }
  actions.push({
    id: "report",
    label: "Report",
    icon: FlagIcon,
    run: () => options.onReport(message),
  });
  if (options.viewerRole === "student") return actions;
  actions.push({
    id: "remove",
    label: "Remove message",
    icon: MessageSquareXIcon,
    destructive: true,
    run: () => options.onRemove(message),
  });
  // The ids are placeholders: only the roles matter, and the author is never the viewer here.
  const { author } = options;
  if (author && canActOn({ id: -1, role: options.viewerRole }, { id: -2, role: author.role })) {
    actions.push(
      author.mute
        ? { id: "unmute", label: "Unmute", icon: Volume2Icon, run: () => options.onUnmute(message) }
        : {
            id: "mute",
            label: "Mute in chat",
            icon: VolumeXIcon,
            destructive: true,
            run: () => options.onMute(message),
          },
    );
  } else {
    actions.push({
      id: "mute",
      label: "Mute in chat",
      icon: VolumeXIcon,
      disabled: true,
      run: () => {},
    });
  }
  return actions;
}
