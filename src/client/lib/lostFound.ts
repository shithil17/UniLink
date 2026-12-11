import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { z } from "zod";
import { formatPhone, normalizePhone, normalizers, type ContactKind } from "../../shared/contact";
import {
  LOST_FOUND_DATE_MAX_AGE_DAYS,
  LOST_FOUND_MAX_RENEWALS,
  lostFoundDetail,
  lostFoundFeedPage,
  lostFoundFeedQuery,
  lostFoundInput,
  lostFoundMinePage,
  lostFoundType,
  type LostFoundDetail,
  type LostFoundInput,
  type LostFoundMine,
  type LostFoundSummary,
} from "../../shared/schemas/lostFound";
import { addDays } from "../../shared/calendar";
import { ApiError, apiGet, apiPatch, apiPost, queryString } from "./api";
import { photoFormData, type FormPhoto } from "./photoForm";
import { timeLeft } from "./resources";

// ---- Words ---------------------------------------------------------------------------------------

type Category = LostFoundSummary["category"];
type Kind = LostFoundSummary["type"];

export const CATEGORY_LABELS: Record<Category, string> = {
  id_or_card: "ID or card",
  wallet: "Wallet",
  phone: "Phone",
  laptop_or_charger: "Laptop or charger",
  bag: "Bag",
  keys: "Keys",
  books_or_notes: "Books or notes",
  other: "Other",
};

export const CATEGORY_OPTIONS = (Object.keys(CATEGORY_LABELS) as Category[]).map((value) => ({
  value,
  label: CATEGORY_LABELS[value],
}));

export const TYPE_LABELS: Record<Kind, string> = { lost: "Lost", found: "Found" };

/** The warning above the form. It says what the screening rules actually reject. */
export const ID_WARNING =
  "Leave student ID numbers and card numbers out of the text. A post that contains one is rejected. Describe the item instead.";

/** The lost-property pointer on the form and the detail screen. */
export const LOST_PROPERTY_NOTE =
  "The app does not hold items or verify ownership. You can also check with campus security or the lost-property office.";

/**
 * The note above the photo picker. It swaps with the category, so the form holds a three-line
 * height for it (4.2em) and nothing shifts at 390px.
 */
export const PHOTO_NOTE =
  "Up to 3 photos. The first one is the cover. No documents and no faces of people.";

/** The "ID or card" category allows a photo of the card itself, with the number covered. */
export const COVER_NUMBER_NOTE =
  "Up to 3 photos. The first one is the cover. No faces. Cover the ID or card number so it can't be read. Anyone can see the photos.";

export const VERIFICATION_NOTE =
  "Optional. Something only the real owner would know, such as a sticker or what is inside. Only you can see it, nobody else.";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "21 Oct 2026" from a "YYYY-MM-DD" day. Never month first. */
export function formatDay(key: string): string {
  const [year, month, day] = key.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/** The verification detail belongs to found posts only. */
export const showsVerification = (type: Kind | undefined) => type === "found";

/** Category "ID or card": the picker note about covering the number. */
export const needsCoverNote = (category: Category | undefined) => category === "id_or_card";

// ---- Feed filters --------------------------------------------------------------------------------

const feedShape = lostFoundFeedQuery.omit({ cursor: true, limit: true }).shape;

/** A filter from the address: an empty or invalid value is dropped. */
const lenient = <T extends z.ZodType>(schema: T) =>
  schema.transform((v) => (v === "" ? undefined : v)).catch(undefined);

/** The feed's URL search params: the shared feed query's filters, where a bad value drops that filter instead of failing the page. */
export const feedSearch = z.object({
  type: lenient(feedShape.type),
  category: lenient(feedShape.category),
  place: lenient(feedShape.place),
  date: lenient(feedShape.date),
  q: lenient(feedShape.q),
});

export type FeedSearch = z.infer<typeof feedSearch>;

/** How many filters beyond the type are set (for the Filters button). */
export const activeFilterCount = (s: FeedSearch) =>
  [s.category, s.place, s.date, s.q].filter(Boolean).length;

export const FEED_TYPES = lostFoundType.options;

// ---- Contacts ------------------------------------------------------------------------------------

export type ContactLink = { kind: ContactKind; label: string; href: string };

const CONTACT_LABELS: Record<ContactKind, string> = {
  phone: "Call",
  whatsapp: "WhatsApp",
  messenger: "Messenger",
};

/**
 * `tel:` with the `+880` number (shown as `+880 1712-345678`), the `wa.me` link for WhatsApp and the
 * Messenger link, only ever as https. Old rows that hold a looser value are normalized on the way
 * out; one that cannot be read is dropped.
 */
export function contactLinks(contacts: Partial<Record<ContactKind, string | undefined>>) {
  const links: ContactLink[] = [];
  for (const kind of ["phone", "whatsapp", "messenger"] as const) {
    const value = contacts[kind]?.trim();
    if (!value) continue;
    if (kind === "phone") {
      const phone = normalizePhone(value);
      if (phone) {
        links.push({
          kind,
          label: `${CONTACT_LABELS.phone} ${formatPhone(phone)}`,
          href: `tel:${phone}`,
        });
      }
      continue;
    }
    const href = normalizers[kind](value);
    if (href?.startsWith("https://")) links.push({ kind, label: CONTACT_LABELS[kind], href });
  }
  return links;
}

// ---- Post state ----------------------------------------------------------------------------------

type StateInfo = { label: string; tone: "live" | "held" | "rejected" | "closed" };

/** Where one of my posts stands, in words: moderation first, then resolved, expired or live. */
export function postState(
  post: Pick<LostFoundMine, "status" | "state" | "expiresAt">,
  now: number,
): StateInfo {
  if (post.status === "pending_review") return { label: "Hidden for review", tone: "held" };
  if (post.status === "rejected") return { label: "Not approved", tone: "rejected" };
  if (post.state === "resolved") return { label: "Resolved", tone: "closed" };
  if (post.expiresAt <= now) return { label: "Expired", tone: "closed" };
  return { label: "Live", tone: "live" };
}

/** True while the owner can still edit, resolve or renew: open and not past its expiry. */
export const isOpenPost = (post: Pick<LostFoundSummary, "state" | "expiresAt">, now: number) =>
  post.state === "open" && post.expiresAt > now;

/** Renewal is allowed once. */
export const canRenew = (renewals: number) => renewals < LOST_FOUND_MAX_RENEWALS;

export const RENEWED_ALREADY = "You've already renewed this post once.";

/** The line under a post that says how long it stays up. */
export function expiryNote(post: Pick<LostFoundSummary, "state" | "expiresAt">, now: number) {
  if (post.state === "resolved") return "Resolved. It is removed from the feed and deleted later.";
  const left = timeLeft(post.expiresAt, now);
  return left ? `${left}.` : "Expired. It is removed from the feed and deleted later.";
}

// ---- Form ----------------------------------------------------------------------------------------

export type LostFoundFormValues = z.input<typeof lostFoundInput>;

/** The contact values to send: filled ones only. */
export function cleanContacts(contacts: Partial<Record<ContactKind, string | undefined>>) {
  const out: Partial<Record<ContactKind, string>> = {};
  for (const [kind, value] of Object.entries(contacts) as [ContactKind, string | undefined][]) {
    const trimmed = (value ?? "").trim();
    if (trimmed) out[kind] = trimmed;
  }
  return out;
}

/** The post as the server wants it: no empty contacts, and no verification detail on a lost post. */
export function toInput(values: LostFoundInput): LostFoundInput {
  const { verificationDetail, ...rest } = values;
  const detail = showsVerification(values.type) ? verificationDetail?.trim() : "";
  return {
    ...rest,
    contacts: cleanContacts(values.contacts),
    ...(detail ? { verificationDetail: detail } : {}),
  };
}

/** The oldest day a post may name, as "YYYY-MM-DD", from the server's own rule. */
export const oldestDay = (today: string) => addDays(today, -LOST_FOUND_DATE_MAX_AGE_DAYS);

// ---- Queries -------------------------------------------------------------------------------------

/** The feed for one set of filters. The previous list stays up while a new filter loads. */
export const feedQuery = (filters: FeedSearch) =>
  infiniteQueryOptions({
    queryKey: ["lostfound", "feed", filters],
    queryFn: ({ pageParam }) =>
      apiGet(
        `/api/lostfound${queryString({ ...filters, cursor: pageParam || undefined })}`,
        lostFoundFeedPage,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });

export const mineQuery = infiniteQueryOptions({
  queryKey: ["lostfound", "mine"],
  queryFn: ({ pageParam }) =>
    apiGet(
      `/api/lostfound/mine${queryString({ cursor: pageParam || undefined })}`,
      lostFoundMinePage,
    ),
  initialPageParam: "",
  getNextPageParam: (last) => last.nextCursor ?? undefined,
});

export const detailQuery = (id: number) =>
  queryOptions({
    queryKey: ["lostfound", "post", id],
    queryFn: () => apiGet(`/api/lostfound/${id}`, lostFoundDetail),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
  });

/** The kept photos of a post as form photos. */
export const formPhotos = (photos: LostFoundDetail["photos"]): FormPhoto[] =>
  photos.map((p) => ({ id: p.key, src: `/api/photos/${p.key}`, key: p.key }));

// ---- Mutations -----------------------------------------------------------------------------------

const ok = z.object({ ok: z.literal(true) });
const renewed = z.object({
  ok: z.literal(true),
  expiresAt: z.number(),
  renewals: z.number().int(),
});

function useRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["lostfound"] });
}

export function useSavePost(id?: number) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ input, photos }: { input: LostFoundInput; photos: readonly FormPhoto[] }) => {
      const body = photoFormData(input, photos);
      return id
        ? apiPatch(`/api/lostfound/${id}`, lostFoundDetail, body)
        : apiPost("/api/lostfound", lostFoundDetail, body);
    },
    onSuccess: refresh,
  });
}

export function useResolve(id: number) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: () => apiPost(`/api/lostfound/${id}/resolve`, ok),
    onSuccess: refresh,
  });
}

export function useRenew(id: number) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: () => apiPost(`/api/lostfound/${id}/renew`, renewed),
    onSuccess: refresh,
  });
}

export function useAskModerator(id: number) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: () => apiPost(`/api/lostfound/${id}/resubmit`, ok),
    onSuccess: refresh,
  });
}

export const useRefreshLostFound = useRefresh;
