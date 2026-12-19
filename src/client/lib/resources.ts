import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { z } from "zod";
import { facultyTitle } from "../../shared/facultySearch";
import {
  batchSummary,
  helpableResourceRequestList,
  myResourceRequestPage,
  recipientPreview,
  RESOURCE_EXPIRY_MAX_MS,
  RESOURCE_EXPIRY_MIN_MS,
  RESOURCE_FILE_KEEP_MS,
  RESOURCE_FILE_MAX_BYTES,
  RESOURCE_FILE_MAX_MB,
  RESOURCE_FILE_RECEIVED_GRACE_MS,
  RESOURCE_FULFILLED_KEEP_MS,
  RESOURCE_SHARE_KEEP_MS,
  resourceRequest,
  resourceRequestDetail,
  resourceSharePage,
  resourceShareView,
  resourceSubmissionOwn,
  studentSearchResult,
  uploadedFile,
  uploadIntent,
  type RecipientSelection,
  type ResourceFileMeta,
  type ResourceRequest,
  type ResourceRequestInput,
  type ResourceShareInput,
  type ResourceShareView,
  type ResourceSubmissionInput,
  type UploadIntent,
} from "../../shared/schemas/resources";
import { RESOURCE_FILE_EXTENSIONS, resourceFileType } from "../../shared/resourceFiles";
import { isShareableResourceUrl, parseResourceUrl } from "../../shared/resourceUrl";
import { ApiError, apiGet, apiPost, errorMessage, OfflineError } from "./api";
import type { ConfirmRequest } from "./modConfirm";
import { toast } from "./toast";

// This file is the client-side contract for Materials: query keys define what is cached, mutations
// call typed same-origin APIs, and helper text is built from the same limits the server enforces.
// UI components should use these helpers instead of constructing resource URLs and request bodies
// independently, which keeps inbox refreshes and retry behavior consistent across both share paths.
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTH = 30 * DAY;

/** A span as a person says it: "1 hour", "3 days", "3 months". Whole units only, rounded down to the largest that fits. */
export function durationWords(ms: number): string {
  const [n, unit] =
    ms >= MONTH && ms % MONTH === 0
      ? [ms / MONTH, "month"]
      : ms >= DAY
        ? [Math.round(ms / DAY), "day"]
        : [Math.max(1, Math.round(ms / HOUR)), "hour"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

// How long a request can stay open is the requester's pick from these. The longest is kept short of
// the server's maximum so a phone clock a little ahead of the server's never makes the pick invalid.
// ceiling: five fixed choices; a free date picker is more to get wrong on a phone. Revisit if
// students ask for dates in between.
const EXPIRY_CHOICE_DAYS = [1, 3, 7, 14, 30];

export type ExpiryChoice = { ms: number; label: string };

/** The expiry choices, each inside the server's allowed range (from the shared limits). */
export const EXPIRY_CHOICES: readonly ExpiryChoice[] = EXPIRY_CHOICE_DAYS.map((d) => d * DAY)
  .filter((ms) => ms >= RESOURCE_EXPIRY_MIN_MS && ms < RESOURCE_EXPIRY_MAX_MS)
  .map((ms) => ({ ms, label: durationWords(ms) }));

/** The instant a request lapses when it is kept open for `ms` from `now`. */
export const expiresAtFor = (ms: number, now: number = Date.now()) => now + ms;

/** What a new request starts with: a week, the choice in the middle. */
export const DEFAULT_EXPIRY_MS = 7 * DAY;

/** The two sentences that say when a request is deleted. Built from the same limits the server runs on. */
export function purgeNotice(): { open: string; fulfilled: string } {
  return {
    open: "A request that expires without an accepted link is deleted.",
    fulfilled: `Once you accept a link, the request and its links are deleted ${durationWords(RESOURCE_FULFILLED_KEEP_MS)} later. Save what you need before then.`,
  };
}

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "Asia/Dhaka",
});
const dayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "Asia/Dhaka",
});

/** "20 Nov, 6:00 pm" in Asia/Dhaka. */
export const when = (at: number) =>
  dateFormat.format(at).replace(/\b(am|pm)\b/i, (m) => m.toLowerCase());

/** How long is left: "3 days left", "5 hours left", "Under an hour left". Empty once it has passed. */
export function timeLeft(expiresAt: number, now: number): string {
  const left = expiresAt - now;
  if (left <= 0) return "";
  if (left < HOUR) return "Under an hour left";
  const [n, unit] =
    left >= DAY ? [Math.floor(left / DAY), "day"] : [Math.floor(left / HOUR), "hour"];
  return `${n} ${unit}${n === 1 ? "" : "s"} left`;
}

/** "You sent a link" / "You sent 2 links". Empty when none. */
export const sentLinksLine = (n: number) =>
  n === 0 ? "" : `You sent ${n === 1 ? "a link" : `${n} links`}`;

/**
 * The line under a request that says when it goes away. An open request names its expiry; a
 * fulfilled one names the day it is deleted (the keep period after the accept); an expired one says
 * it is cleared automatically.
 */
export function expiryLine(
  r: Pick<ResourceRequest, "state" | "expiresAt" | "fulfilledAt">,
  now: number,
): string {
  if (r.state === "fulfilled" && r.fulfilledAt !== null) {
    return `Fulfilled ${dayFormat.format(r.fulfilledAt)}. Deleted on ${dayFormat.format(r.fulfilledAt + RESOURCE_FULFILLED_KEEP_MS)}.`;
  }
  if (r.state === "expired") {
    return `Expired ${dayFormat.format(r.expiresAt)}. It is deleted automatically.`;
  }
  const left = timeLeft(r.expiresAt, now);
  return `${left ? `${left}. ` : ""}Expires ${when(r.expiresAt)}, then it is deleted.`;
}

/** The words a request goes by: its course code, its faculty member, or both. */
export function requestHeading(r: Pick<ResourceRequest, "courseCode" | "faculty">): {
  course: string | null;
  faculty: string | null;
} {
  return { course: r.courseCode, faculty: r.faculty ? facultyTitle(r.faculty) : null };
}

/** The link as the page can safely open it, or null for anything that is not a safe https link. */
export function safeLink(url: string): string | null {
  return isShareableResourceUrl(url) ? url : null;
}

/** The host of a shareable link, for a row that should not print a whole share URL. */
export function linkHost(url: string): string {
  return parseResourceUrl(url)?.hostname.replace(/^www\./, "") ?? "";
}

/**
 * What a toast says when a post is refused. A new account's 429 gets its own title, with the
 * server's sentence (how long to wait) underneath; everything else is the server's message.
 */
export function postFailure(err: unknown): { title: string; description?: string } {
  if (err instanceof ApiError && err.status === 429 && err.code === "new_account") {
    return { title: "New accounts can't post yet", description: errorMessage(err) };
  }
  return { title: errorMessage(err) };
}

export function toastPostFailure(err: unknown) {
  const { title, description } = postFailure(err);
  toast.error(title, description ? { description } : undefined);
}

/** When files go, built from the same limits the server runs on. */
export function fileKeepNotice(): string {
  return `Files are deleted ${durationWords(RESOURCE_FILE_RECEIVED_GRACE_MS)} after they're marked received, or ${durationWords(RESOURCE_FILE_KEEP_MS)} after they're sent, whichever comes first.`;
}

/** The upload rules as one line for the form. */
export function fileRulesLine(): string {
  const types = RESOURCE_FILE_EXTENSIONS.filter((e) => e !== "jpeg")
    .map((e) => e.toUpperCase())
    .join(", ");
  return `${types}. Up to ${RESOURCE_FILE_MAX_MB} MB each.`;
}

/** How long a direct share's history stays, for the Shared tab. */
export function shareKeepNotice(): string {
  return `Shares stay in your history for ${durationWords(RESOURCE_SHARE_KEEP_MS)}.`;
}

/** "Available until 20 Nov, 6:00 pm", "Expired", "Removed". */
export function fileStateLine(f: Pick<ResourceFileMeta, "state" | "availableUntil">): string {
  if (f.state === "available" && f.availableUntil !== null) {
    return `Available until ${when(f.availableUntil)}`;
  }
  return f.state === "removed" ? "Removed" : "Expired";
}

/** The authorised download path for a file. A plain link: the session cookie goes with it. */
export const fileDownloadUrl = (id: number) => `/api/resources/files/${id}`;

// ---- Uploads -------------------------------------------------------------------------------------

/** Why the browser refused a file before uploading it, or null when it may be uploaded. */
export function fileRefusal(file: Pick<File, "name" | "size">): string | null {
  if (!resourceFileType(file.name)) {
    return `${file.name} can't be shared. Use PDF, Office, image or video files.`;
  }
  if (file.size <= 0) return `${file.name} is empty.`;
  if (file.size > RESOURCE_FILE_MAX_BYTES) {
    return `${file.name} is over ${RESOURCE_FILE_MAX_MB} MB. Share a link for big files.`;
  }
  return null;
}

/** Whether a failed upload can be sent again with the same intent (the server kept it pending). */
export function canResend(err: unknown): boolean {
  return (
    err instanceof OfflineError ||
    (err instanceof ApiError && (err.status === 503 || err.status === 502 || err.status === 504))
  );
}

export type UploadTarget = { purpose: "submission"; requestId: number } | { purpose: "share" };

/** Sets up one upload on the server. The storage key stays there; this returns where to send the bytes. */
export function startUpload(file: File, target: UploadTarget): Promise<UploadIntent> {
  return apiPost("/api/resources/uploads", uploadIntent, {
    ...target,
    name: file.name,
    size: file.size,
  });
}

/**
 * `PUT`s bytes and validates the JSON answer with `schema`, reporting progress (0 to 1). Uses
 * XMLHttpRequest because fetch cannot report upload progress; it goes to the same origin, so the
 * session cookie goes with it like any API call. Aborting the signal rejects with an `AbortError`.
 * Shared by Materials and chat uploads.
 */
export function putWithProgress<T extends z.ZodType>(
  url: string,
  body: Blob,
  schema: T,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<z.infer<T>> {
  return new Promise((resolve, reject) => {
    const cancelled = () => new DOMException("Upload cancelled", "AbortError");
    if (signal?.aborted) {
      reject(cancelled());
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("accept", "application/json");
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let json: unknown = null;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {
        json = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const parsed = schema.safeParse(json);
        if (parsed.success) resolve(parsed.data);
        else reject(new ApiError(xhr.status, json));
      } else {
        reject(new ApiError(xhr.status, json));
      }
    };
    xhr.onerror = () => reject(new OfflineError());
    xhr.onabort = () => reject(cancelled());
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

/** Sends the bytes for a Materials upload. Resolves once the server has stored and checked the file. */
export function sendUpload(
  intent: UploadIntent,
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ id: number }> {
  return putWithProgress(intent.uploadUrl, file, uploadedFile, onProgress, signal).then((r) => ({
    id: r.id,
  }));
}

// ---- Queries -------------------------------------------------------------------------------------

/** The signed-in student's own requests with the links sent to them, newest first. Every resource write invalidates the `resources` prefix. */
export const myRequestsQuery = infiniteQueryOptions({
  queryKey: ["resources", "mine"],
  queryFn: ({ pageParam }) =>
    apiGet(
      pageParam
        ? `/api/resources/requests/mine?cursor=${encodeURIComponent(pageParam)}`
        : "/api/resources/requests/mine",
      myResourceRequestPage,
    ),
  initialPageParam: "",
  getNextPageParam: (last) => last.nextCursor ?? undefined,
});

/**
 * Open requests the student can help with: any for a course they recorded, plus faculty-only ones for a
 * faculty member they had. Same-faculty ones come first. Under the `resources` prefix, so every write refreshes it.
 */
export const helpableRequestsQuery = queryOptions({
  queryKey: ["resources", "helpable"],
  queryFn: () => apiGet("/api/resources/requests/helpable", helpableResourceRequestList),
});

/** One request for someone who may help: the request and their own links to it. A 404 means it is closed or gone. */
export const requestDetailQuery = (id: number) =>
  queryOptions({
    queryKey: ["resources", "request", id],
    queryFn: () => apiGet(`/api/resources/requests/${id}`, resourceRequestDetail),
    // A closed request will not reopen, so do not ask again on every focus.
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
  });

// ---- Mutations -----------------------------------------------------------------------------------

const ok = z.object({ ok: z.boolean() });

function useRefreshResources() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["resources"] });
}

export function useCreateRequest() {
  const refresh = useRefreshResources();
  return useMutation({
    mutationFn: (input: ResourceRequestInput) =>
      apiPost("/api/resources/requests", resourceRequest, input),
    onSuccess: refresh,
  });
}

/** Answers a request with a link or uploaded files. */
export function useSubmitLink(requestId: number) {
  const refresh = useRefreshResources();
  return useMutation({
    mutationFn: (input: ResourceSubmissionInput) =>
      apiPost(`/api/resources/requests/${requestId}/submissions`, resourceSubmissionOwn, input),
    onSuccess: refresh,
    // A 409 means the request closed or this student is out of links: the screen should say so.
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void refresh();
    },
  });
}

export function useDecideLink(decision: "accept" | "reject") {
  const refresh = useRefreshResources();
  return useMutation({
    mutationFn: (submissionId: number) =>
      apiPost(`/api/resources/submissions/${submissionId}/${decision}`, ok),
    onSuccess: refresh,
    onError: () => void refresh(),
  });
}

const received = z.object({ ok: z.boolean(), receivedAt: z.number().int() });

/** The requester marks files sent to their request as received. Safe to repeat. */
export function useMarkSubmissionReceived() {
  const refresh = useRefreshResources();
  return useMutation({
    mutationFn: (submissionId: number) =>
      apiPost(`/api/resources/submissions/${submissionId}/received`, received),
    onSettled: refresh,
  });
}

/** A recipient marks a direct share as received. Safe to repeat. */
export function useMarkShareReceived() {
  const refresh = useRefreshResources();
  return useMutation({
    mutationFn: (shareId: number) => apiPost(`/api/resources/shares/${shareId}/received`, received),
    onSettled: refresh,
  });
}

/** The sender withdraws a share: recipients lose access and its files are deleted. */
export function useWithdrawShare() {
  const refresh = useRefreshResources();
  return useMutation({
    mutationFn: (shareId: number) => apiPost(`/api/resources/shares/${shareId}/withdraw`, ok),
    onSettled: refresh,
  });
}

/** Sends a direct share. The input carries a client key, so a retry never sends it twice. */
export function useCreateShare() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ResourceShareInput) =>
      apiPost("/api/resources/shares", resourceShareView, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["resources"] });
      void queryClient.invalidateQueries({ queryKey: ["inbox"] });
    },
  });
}

/** Shares the student sent, newest first. */
export const sentSharesQuery = infiniteQueryOptions({
  queryKey: ["resources", "shares", "sent"],
  queryFn: ({ pageParam }) =>
    apiGet(
      pageParam
        ? `/api/resources/shares/sent?cursor=${encodeURIComponent(pageParam)}`
        : "/api/resources/shares/sent",
      resourceSharePage,
    ),
  initialPageParam: "",
  getNextPageParam: (last) => last.nextCursor ?? undefined,
});

/** Shares sent to the student, newest first. */
export const receivedSharesQuery = infiniteQueryOptions({
  queryKey: ["resources", "shares", "received"],
  queryFn: ({ pageParam }) =>
    apiGet(
      pageParam
        ? `/api/resources/shares/received?cursor=${encodeURIComponent(pageParam)}`
        : "/api/resources/shares/received",
      resourceSharePage,
    ),
  initialPageParam: "",
  getNextPageParam: (last) => last.nextCursor ?? undefined,
});

/** One share for its sender or one recipient. A 404 means it is not theirs, or is gone. */
export const shareDetailQuery = (id: number) =>
  queryOptions({
    queryKey: ["resources", "share", id],
    queryFn: () => apiGet(`/api/resources/shares/${id}`, resourceShareView),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
  });

/** Usernames that start with `q`. Keeps the last results while typing, so the list never empties. */
export const studentSearchQuery = (q: string) =>
  queryOptions({
    queryKey: ["resources", "students", q],
    queryFn: () =>
      apiGet(`/api/resources/students?q=${encodeURIComponent(q)}`, studentSearchResult),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

/** How many students a batch share would reach. */
export const batchSummaryQuery = (year: number) =>
  queryOptions({
    queryKey: ["resources", "batch", year],
    queryFn: () => apiGet(`/api/resources/batches/${year}`, batchSummary),
    placeholderData: keepPreviousData,
  });

/** The server's count for a selection, the number the sender confirms. */
export const recipientPreviewQuery = (selection: RecipientSelection) =>
  queryOptions({
    queryKey: [
      "resources",
      "preview",
      [...selection.usernames].sort(),
      selection.batchYear ?? null,
    ],
    queryFn: () => apiPost("/api/resources/shares/preview", recipientPreview, selection),
    placeholderData: keepPreviousData,
    enabled: selection.usernames.length > 0 || selection.batchYear !== undefined,
  });

/** The two-digit admission years a batch can be picked from, newest first. */
export function batchYears(now: number = Date.now(), span = 8): number[] {
  const current = Number(
    new Intl.DateTimeFormat("en-GB", { year: "2-digit", timeZone: "Asia/Dhaka" }).format(now),
  );
  return Array.from({ length: span }, (_, i) => (current - i + 100) % 100);
}

/** "Admitted 2022 (IDs starting 22)". */
export const batchLabel = (year: number) =>
  `Admitted 20${String(year).padStart(2, "0")} (IDs starting ${String(year).padStart(2, "0")})`;

/** What the confirm sheet says before a share goes out to several students. */
export function shareConfirm(
  count: number,
  what: string,
  run: () => Promise<unknown>,
): ConfirmRequest {
  return {
    title: count === 1 ? "Send to 1 student" : `Send to ${count} students`,
    confirmLabel: "Send",
    lead: "Each student gets it in their inbox. They can't see who else got it.",
    facts: [
      { label: "Sending", value: what },
      { label: "Students", value: String(count) },
    ],
    effects: [
      "You can withdraw it later, but anyone who already downloaded a file keeps it.",
      fileKeepNotice(),
    ],
    run,
  };
}

// ---- Confirm -------------------------------------------------------------------------------------

/** What the confirm sheet says before an accept goes out. Accepting closes the request, so it is asked once. */
export function acceptLinkConfirm(uploader: string, run: () => Promise<unknown>): ConfirmRequest {
  return {
    title: "Accept this link",
    confirmLabel: "Accept link",
    lead: "Accepting closes your request. You can't change your mind afterwards.",
    facts: [{ label: "Sent by", value: uploader }],
    effects: [
      "No more links can be sent to this request.",
      `${uploader} is told their link was accepted.`,
      `The request and its links are deleted ${durationWords(RESOURCE_FULFILLED_KEEP_MS)} from now.`,
    ],
    run,
  };
}

/** What the share carries, in a few words. */
export function shareContentLine(s: Pick<ResourceShareView, "kind" | "url" | "files">): string {
  if (s.kind === "link") return s.url ? `Link · ${linkHost(s.url)}` : "Link";
  return `${s.files.length} file${s.files.length === 1 ? "" : "s"}`;
}

/**
 * The one badge a share row shows, as a word (never color alone): a held share is waiting for a
 * moderator; then removed, withdrawn and expired; then the reader's own state.
 */
export function shareBadge(s: ResourceShareView): { label: string; soft: boolean } | null {
  if (s.status === "pending_review") return { label: "Waiting for review", soft: false };
  if (s.status === "rejected") return { label: "Not approved", soft: false };
  if (s.state === "removed") return { label: "Removed", soft: false };
  if (s.state === "withdrawn") return { label: "Withdrawn", soft: false };
  if (s.mine) {
    const all = s.recipientCount !== null && s.receivedCount === s.recipientCount;
    if (all) return { label: "Received by all", soft: true };
    if (s.state === "expired") return { label: "Expired", soft: false };
    return { label: `${s.receivedCount ?? 0} of ${s.recipientCount ?? 0} received`, soft: false };
  }
  if (s.receivedAt !== null) return { label: "Received", soft: true };
  if (s.state === "expired") return { label: "Expired", soft: false };
  return null;
}
