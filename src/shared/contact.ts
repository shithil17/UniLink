// Contact formats, shared by the post forms and the screening rules. Contacts are never sent to the
// model and never appear in a feed; this only checks that what was typed has the right shape.

export const contactKinds = ["phone", "whatsapp", "messenger"] as const;
export type ContactKind = (typeof contactKinds)[number];

const PATTERNS: Record<ContactKind, RegExp> = {
  // Bangladeshi mobile in international form.
  phone: /^\+8801[3-9]\d{8}$/,
  whatsapp: /^https:\/\/wa\.me\/\+?\d{7,15}$/,
  messenger: /^https:\/\/(?:m\.me|(?:www\.)?facebook\.com)\/[\w.\-/?=]+$/,
};

export function isValidContact(kind: ContactKind, value: string): boolean {
  return PATTERNS[kind].test(value);
}

/** The kinds whose value is present but badly formed. Empty or missing values are not checked here. */
export function badContactKinds(
  contacts: Partial<Record<ContactKind, string | undefined>>,
): ContactKind[] {
  return contactKinds.filter((k) => {
    const v = contacts[k];
    return v !== undefined && v !== "" && !isValidContact(k, v);
  });
}

/** What the form says under a badly formed value, by kind. */
export const contactMessages: Record<ContactKind, string> = {
  phone: "Use a Bangladeshi mobile number like 01712 345678.",
  whatsapp: "Use a WhatsApp number like 01712 345678, or a wa.me link.",
  messenger: "Use a Messenger or Facebook profile link, or your username.",
};

/** True when at least one contact has something typed in it. */
export function hasContact(contacts: Partial<Record<ContactKind, string | undefined>>): boolean {
  return contactKinds.some((k) => (contacts[k] ?? "").trim() !== "");
}

// ---- Normalizers ---------------------------------------------------------------------------------
// Forgiving on input, strict on save: each returns the stored form, or null when the value cannot be
// read as that kind of contact.

const SEPARATORS = /[\s\-.()[\]]/g;

/** `01712345678`, `8801…`, `+8801…` or `008801…` (spaces, dashes, dots, brackets anywhere) to `+8801712345678`. */
export function normalizePhone(input: string): string | null {
  const lead = input.trim().startsWith("+") ? "+" : "";
  const digits = input.replace(SEPARATORS, "").replace(/^\+/, "");
  if (!/^\d+$/.test(digits)) return null;
  let national: string;
  if (digits.startsWith("00880")) national = digits.slice(5);
  else if (digits.startsWith("880")) national = digits.slice(3);
  else if (digits.startsWith("0") && !lead) national = digits.slice(1);
  else return null;
  const out = `+880${national}`;
  return PATTERNS.phone.test(out) ? out : null;
}

/** A number (Bangladeshi, or another country's with a leading +) or a WhatsApp link to `https://wa.me/<digits>`. */
export function normalizeWhatsapp(input: string): string | null {
  const text = input.trim();
  const link = text.match(
    /^(?:https?:\/\/|whatsapp:\/\/)?(?:(?:www\.)?wa\.me\/|(?:api\.)?whatsapp\.com\/send\/?\?|send\?)(.*)$/i,
  );
  let digits: string | null = null;
  if (link) {
    const rest = link[1] ?? "";
    const fromPath = /^[+\d]/.test(rest) ? (rest.split(/[?/#]/)[0] ?? "") : "";
    const fromQuery = rest.match(/(?:^|[?&])phone=([^&#]*)/i)?.[1] ?? "";
    digits = (fromPath || fromQuery).replace(/^(?:%2B|\+)/i, "");
    if (!/^\d{7,15}$/.test(digits)) return null;
  } else if (text.replace(SEPARATORS, "").startsWith("+") && !normalizePhone(text)) {
    const d = text.replace(SEPARATORS, "").slice(1);
    if (!/^\d{7,15}$/.test(d)) return null;
    digits = d;
  } else {
    const bd = normalizePhone(text);
    if (!bd) return null;
    digits = bd.slice(1);
  }
  return `https://wa.me/${digits}`;
}

/** A profile link or bare username to `https://m.me/<name>` (numeric-id profiles keep their Facebook link). */
export function normalizeMessenger(input: string): string | null {
  const text = input.trim();
  const m = text.match(
    /^(?:https?:\/\/)?(?:(?:www|m|web|mbasic)\.)?(m\.me|facebook\.com|fb\.com|messenger\.com)(?:\/(.*))?$/i,
  );
  if (!m) {
    return /^[A-Za-z0-9.]{5,}$/.test(text) ? `https://m.me/${text}` : null;
  }
  const host = m[1]!.toLowerCase();
  const rest = (m[2] ?? "").split("#")[0]!;
  const [path = "", query = ""] = rest.split("?");
  const segments = path.split("/").filter(Boolean);
  if (host === "messenger.com") {
    if (segments[0] !== "t" || !segments[1]) return null;
    segments.shift();
  }
  const name = segments[0];
  if (!name) return null;
  if (name === "profile.php") {
    const id = query.match(/(?:^|&)id=(\d+)/)?.[1];
    return id ? `https://www.facebook.com/profile.php?id=${id}` : null;
  }
  return /^[A-Za-z0-9._-]+$/.test(name) ? `https://m.me/${name}` : null;
}

export const normalizers: Record<ContactKind, (input: string) => string | null> = {
  phone: normalizePhone,
  whatsapp: normalizeWhatsapp,
  messenger: normalizeMessenger,
};

/** `+8801712345678` as `+880 1712-345678` for people to read. Anything else comes back as it is. */
export function formatPhone(value: string): string {
  const m = value.match(/^\+880(1\d{3})(\d{6})$/);
  return m ? `+880 ${m[1]}-${m[2]}` : value;
}
