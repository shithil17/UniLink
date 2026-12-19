import {
  isTrustedLink,
  parseResourceUrl,
  resourceUrlProblem,
  type ResourceUrlProblem,
} from "./resourceUrl";

/*
 * The one link finder. The server's screening and the chat screen both use it, so what is checked
 * and what is clickable cannot differ. It must stay free of server-only data (banned words).
 */

/** Top-level domains that make a bare "example.xyz" count as a link when the text has no scheme. */
export const LINK_TLDS: readonly string[] = [
  "com",
  "net",
  "org",
  "edu",
  "io",
  "me",
  "co",
  "ly",
  "xyz",
  "info",
  "biz",
  "app",
  "link",
  "site",
  "online",
  "shop",
  "top",
  "bd",
  "gle",
  "gl",
];

// One piece of a link's path: any character except spaces, quotes and closing brackets, or a
// balanced `(...)` group with no spaces and no nesting (`Foo_(bar)`). A lone `(` is allowed too, as
// it always was. The pieces cannot overlap, so a long run of `(` is matched in linear time.
const PATH_UNIT = `(?:\\([^\\s<>"')\\]()]*\\)|[^\\s<>"')\\]])`;
const SCHEME_URL = new RegExp(`\\b(?:https?:\\/\\/|www\\.)${PATH_UNIT}+`, "gi");
const TRAILING_PUNCTUATION = /[.,;:!?”’…]+$/;

function bareDomains(): RegExp {
  return new RegExp(
    `(?<![\\w@.-])(?:[a-z0-9-]+\\.)+(?:${LINK_TLDS.join("|")})(?![\\w-])(?:[/?#]${PATH_UNIT}*)?`,
    "gi",
  );
}

/**
 * The link as `resourceUrlProblem` expects it: trailing punctuation off, and `https://` put in front
 * of a bare domain or a `www.` link. An `http://` link keeps its scheme, so it is refused.
 */
function asLink(raw: string): string {
  const cleaned = raw.replace(TRAILING_PUNCTUATION, "");
  return /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
}

export type Link = {
  start: number;
  end: number;
  problem: ResourceUrlProblem | null;
  trusted: boolean;
  /** The `https://` form, or null when the link is refused. */
  href: string | null;
  /** Part of an email address (`a@www.nsu.edu`, `me.co@x.com`): still screened, never clickable. */
  email: boolean;
};

/**
 * Every link in a text, found once: trailing punctuation trimmed, span kept. A match inside a longer
 * match (the bare-domain pattern finds `x.com/a` inside `http://x.com/a`) is dropped, so the outer
 * link's verdict stands.
 */
export function findLinks(text: string): Link[] {
  const found = [...text.matchAll(SCHEME_URL), ...text.matchAll(bareDomains())]
    .map((m) => ({ start: m.index, end: m.index + m[0].replace(TRAILING_PUNCTUATION, "").length }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const links: Link[] = [];
  let reach = -1;
  for (const { start, end } of found) {
    if (end <= reach) continue;
    reach = end;
    const link = asLink(text.slice(start, end));
    const url = parseResourceUrl(link);
    links.push({
      start,
      end,
      problem: resourceUrlProblem(link),
      trusted: url !== null && isTrustedLink(url),
      href: url?.href ?? null,
      email: text[start - 1] === "@" || text[end] === "@",
    });
  }
  return links;
}

/** The links a chat message may show as clickable: they pass the link rule and are not an email address. */
export const clickableLinks = (text: string): Link[] =>
  findLinks(text).filter((l) => l.problem === null && l.href !== null && !l.email);
