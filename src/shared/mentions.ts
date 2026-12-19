import { findLinks } from "./links";
import { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH } from "./schemas/auth";

/*
 * The one mention finder. The chat screen highlights with it and the server notifies with it, so
 * what shows as a mention and who gets told can never differ.
 */

// The username shape comes from the shared auth schema's limits: letters, numbers and underscores.
const NAME = `[a-z0-9_]{${USERNAME_MIN_LENGTH},${USERNAME_MAX_LENGTH}}`;
/** `@name` at the start or after something that is not part of a word, so `a@b.com` is not a mention. */
const MENTION = new RegExp(`(^|[^a-z0-9_])@(${NAME})(?![a-z0-9_])`, "gi");

export type MentionSpan = {
  /** Index of the `@`. */
  start: number;
  /** Index just after the name. */
  end: number;
  /** The name as typed, without the `@`. */
  name: string;
  /** The name as stored: usernames are lowercase. */
  username: string;
};

/**
 * Every `@username` in a text, in order. A name that touches a link (an address, an email, a
 * path such as `example.com/@ann_1`) is never a mention, whether or not the link is clickable.
 */
export function findMentions(body: string): MentionSpan[] {
  if (!body.includes("@")) return [];
  const links = findLinks(body);
  const out: MentionSpan[] = [];
  for (const match of body.matchAll(MENTION)) {
    const start = match.index + match[1].length;
    const nameStart = start + 1;
    const end = nameStart + match[2].length;
    if (links.some((l) => nameStart < l.end && end > l.start)) continue;
    out.push({ start, end, name: match[2], username: match[2].toLowerCase() });
  }
  return out;
}

/** The distinct usernames a text mentions (lowercase), in the order they first appear. */
export function mentionedUsernames(body: string): string[] {
  return [...new Set(findMentions(body).map((m) => m.username))];
}
