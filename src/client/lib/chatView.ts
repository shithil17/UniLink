import { addDays, dhakaToday } from "../../shared/calendar";
import { parseResourceUrl } from "../../shared/resourceUrl";
import { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH } from "../../shared/schemas/auth";
import { CHAT_MESSAGE_MAX_LENGTH, type ChatMessage } from "../../shared/schemas/chat";
import type { PendingMessage } from "./chatCache";

/*
 * What the chat screen shows, worked out from the loaded messages: a body split into text, mentions
 * and links; the mention suggestions; the day dividers and the grouping of consecutive messages.
 * All pure, so each rule is tested without rendering.
 */

// ---- Bodies ---------------------------------------------------------------------------------

export type BodySegment =
  | { kind: "text"; text: string }
  | { kind: "mention"; text: string; username: string; isMe: boolean }
  | { kind: "link"; text: string; href: string };

// The username shape comes from the shared auth schema's limits: letters, numbers and underscores.
const NAME = `[a-z0-9_]{${USERNAME_MIN_LENGTH},${USERNAME_MAX_LENGTH}}`;
/** `@name` at the start or after something that is not part of a word, so `a@b.com` is not a mention. */
const MENTION = new RegExp(`(^|[^a-z0-9_])@(${NAME})(?![a-z0-9_])`, "gi");
const LINK = /https:\/\/[^\s<>]+/gi;
const TRAILING = /[.,;:!?'"”’…]/;

/** A link candidate without the punctuation that ends a sentence (and an unmatched closing bracket). */
function trimLink(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (TRAILING.test(ch)) end -= 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      const open = ch === ")" ? "(" : ch === "]" ? "[" : "{";
      const body = raw.slice(0, end);
      const opens = body.split(open).length - 1;
      const closes = body.split(ch).length - 1;
      if (closes > opens) end -= 1;
      else break;
    } else break;
  }
  return raw.slice(0, end);
}

function splitMentions(text: string, me: string | null, out: BodySegment[]) {
  let last = 0;
  for (const match of text.matchAll(MENTION)) {
    const start = match.index + match[1].length;
    if (start > last) out.push({ kind: "text", text: text.slice(last, start) });
    const username = match[2].toLowerCase();
    out.push({ kind: "mention", text: `@${match[2]}`, username, isMe: username === me });
    last = start + 1 + match[2].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
}

/**
 * A body as segments. Only explicit `https` links that pass the shared link rule become links; any
 * other URL-looking text stays text. Mentions are found outside links. `me` is compared lowercase,
 * the way usernames are stored.
 */
export function tokenizeBody(body: string, me: string | null): BodySegment[] {
  const mine = me ? me.toLowerCase() : null;
  const out: BodySegment[] = [];
  let last = 0;
  for (const match of body.matchAll(LINK)) {
    const text = trimLink(match[0]);
    const url = parseResourceUrl(text);
    if (!url) continue;
    if (match.index > last) splitMentions(body.slice(last, match.index), mine, out);
    out.push({ kind: "link", text, href: url.href });
    last = match.index + text.length;
  }
  if (last < body.length) splitMentions(body.slice(last), mine, out);
  return out;
}

/** Whether the body mentions this username (outside links). */
export function mentionsUser(body: string, username: string | null): boolean {
  return tokenizeBody(body, username).some((s) => s.kind === "mention" && s.isMe);
}

// ---- Mention suggestions ----------------------------------------------------------------------

/** The `@word` the caret is in the middle of, or null: `start` is the index of the `@`. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|[^a-z0-9_])@([a-z0-9_]{0,20})$/i.exec(before);
  if (!match) return null;
  return { start: caret - match[2].length - 1, query: match[2].toLowerCase() };
}

/**
 * People to suggest: the authors of the loaded messages (newest first), never me, those starting with
 * what is typed before those that only contain it. There is no endpoint that lists a room's students.
 */
export function suggestMentions(
  messages: readonly Pick<ChatMessage, "username">[],
  me: string | null,
  query: string,
  limit = 6,
): string[] {
  const mine = me?.toLowerCase();
  const seen = new Set<string>();
  const names: string[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const name = messages[i].username;
    const key = name.toLowerCase();
    if (key === mine || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  const q = query.toLowerCase();
  const starts = names.filter((n) => n.toLowerCase().startsWith(q));
  const contains = names.filter(
    (n) => !n.toLowerCase().startsWith(q) && n.toLowerCase().includes(q),
  );
  return [...starts, ...contains].slice(0, limit);
}

/** Puts the chosen name in place of the half-typed mention, with a space after it. */
export function insertMention(
  text: string,
  at: { start: number },
  caret: number,
  username: string,
): { text: string; caret: number } {
  const inserted = `@${username} `;
  return {
    text: text.slice(0, at.start) + inserted + text.slice(caret),
    caret: at.start + inserted.length,
  };
}

// ceiling: the composer shows its character count only from 80% of the limit, so a short message has
// nothing counting beside it. Revisit if people hit the limit without warning.
export const CHAT_COUNTER_FROM = Math.floor(CHAT_MESSAGE_MAX_LENGTH * 0.8);

// ---- Rows: day dividers and grouping ----------------------------------------------------------

// ceiling: consecutive messages by one person within this long share a name line. Revisit if
// groups feel too long or too short in a busy room.
export const CHAT_GROUP_WINDOW_MS = 5 * 60 * 1000;

export type ChatRow =
  | { kind: "day"; key: string; label: string }
  | {
      kind: "message";
      key: string;
      message: ChatMessage;
      mine: boolean;
      /** Same author within the window as the row above: the name is not repeated. */
      continues: boolean;
    }
  | {
      kind: "pending";
      key: string;
      pending: PendingMessage;
      mine: true;
      continues: boolean;
    };

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Asia/Dhaka",
});
const clockFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "Asia/Dhaka",
});

/** "3:07 pm" in Asia/Dhaka. */
export const clockTime = (at: number) => clockFormat.format(at);
/** "21 Oct 2026" in Asia/Dhaka: day, month, year. */
export const dayText = (at: number) => dayFormat.format(at);

/** "Today", "Yesterday" or the date, for the Asia/Dhaka day of `at`. */
export function dayLabel(at: number, now: number): string {
  const key = dhakaToday(at);
  const today = dhakaToday(now);
  if (key === today) return "Today";
  if (key === addDays(today, -1)) return "Yesterday";
  return dayText(at);
}

/**
 * The list the screen draws: day dividers (Asia/Dhaka days) between messages, the person's unsent
 * messages at the end, and a `continues` flag where the same author wrote again within the window.
 */
export function buildRows(
  items: readonly ChatMessage[],
  pending: readonly PendingMessage[],
  me: string | null,
  now: number,
): ChatRow[] {
  const mine = me?.toLowerCase() ?? null;
  const rows: ChatRow[] = [];
  let day = "";
  let prev: { author: string; at: number } | null = null;
  const startDay = (at: number) => {
    const key = dhakaToday(at);
    if (key === day) return;
    day = key;
    prev = null;
    rows.push({ kind: "day", key: `day-${key}`, label: dayLabel(at, now) });
  };
  const continues = (author: string, at: number) =>
    prev !== null && prev.author === author && at - prev.at < CHAT_GROUP_WINDOW_MS;

  for (const message of items) {
    startDay(message.createdAt);
    const author = message.username.toLowerCase();
    rows.push({
      kind: "message",
      key: `c-${message.clientId}`,
      message,
      mine: author === mine,
      continues: continues(author, message.createdAt),
    });
    prev = { author, at: message.createdAt };
  }
  for (const p of pending) {
    startDay(p.createdAt);
    const author = mine ?? "";
    rows.push({
      kind: "pending",
      key: `c-${p.clientId}`,
      pending: p,
      mine: true,
      continues: continues(author, p.createdAt),
    });
    prev = { author, at: p.createdAt };
  }
  return rows;
}

/** When a mute ends, for the muted composer: "until 21 Oct 2026, 3:07 pm", or "until a moderator lifts it". */
export function muteEndText(until: number | null): string {
  return until === null
    ? "until a moderator lifts it"
    : `until ${dayText(until)}, ${clockTime(until)}`;
}
