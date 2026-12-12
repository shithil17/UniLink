import { z } from "zod";
import { instant, page, postStatus } from "./common";
import { courseCodeInput } from "./courses";
import { facultyLabel } from "./faculty";
import { cleanFileName, resourceFileType } from "../resourceFiles";
import { driveUrlProblem, RESOURCE_URL_MAX_LENGTH, resourceUrlProblem } from "../resourceUrl";

// These shared Zod contracts sit between every React form and Hono endpoint. They prevent UI and API
// from disagreeing about whether a delivery is a Drive link or file IDs, and strip storage-only data
// such as R2 object keys from the types the browser can receive.
/** A request or submission note: a sentence or two, screened like any post. */
export const RESOURCE_NOTE_MAX_LENGTH = 300;
/** A request must stay open at least this long, so it can be seen before it lapses. */
export const RESOURCE_EXPIRY_MIN_MS = 60 * 60 * 1000;
/** A request can stay open at most this many days. */
export const RESOURCE_EXPIRY_MAX_DAYS = 60;
export const RESOURCE_EXPIRY_MAX_MS = RESOURCE_EXPIRY_MAX_DAYS * 24 * 60 * 60 * 1000;
/** A fulfilled request (and its links) is deleted this many days after the requester accepted a link. The screens say so. */
export const RESOURCE_FULFILLED_KEEP_DAYS = 90;
export const RESOURCE_FULFILLED_KEEP_MS = RESOURCE_FULFILLED_KEEP_DAYS * 24 * 60 * 60 * 1000;

/**
 * Largest uploaded file. Uploads stream through the Worker, whose request body limit is 100 MB on the
 * Free and Pro plans, and R2 bills past its free tier, so this stays well under both.
 */
export const RESOURCE_FILE_MAX_MB = 50;
export const RESOURCE_FILE_MAX_BYTES = RESOURCE_FILE_MAX_MB * 1024 * 1024;
/** Files in one delivery (one response to a request, or one direct share). */
export const RESOURCE_FILES_PER_DELIVERY = 5;
/** A file is kept at most this many days after it is sent, received or not. The screens say so. */
export const RESOURCE_FILE_KEEP_DAYS = 7;
export const RESOURCE_FILE_KEEP_MS = RESOURCE_FILE_KEEP_DAYS * 24 * 60 * 60 * 1000;
/** Once every recipient has marked a file received, it is deleted this many hours later. */
export const RESOURCE_FILE_RECEIVED_GRACE_HOURS = 24;
export const RESOURCE_FILE_RECEIVED_GRACE_MS = RESOURCE_FILE_RECEIVED_GRACE_HOURS * 60 * 60 * 1000;
/** How long an upload may take to start and finish once it is set up. */
export const RESOURCE_UPLOAD_WINDOW_MS = 60 * 60 * 1000;
/** Students one direct share can go to, after duplicates and the sender are taken out. */
export const RESOURCE_SHARE_RECIPIENTS_MAX = 100;
/** A direct share's history (who sent what, when) is kept this many days; its files go much sooner. */
export const RESOURCE_SHARE_KEEP_DAYS = 90;
export const RESOURCE_SHARE_KEEP_MS = RESOURCE_SHARE_KEEP_DAYS * 24 * 60 * 60 * 1000;
/** A student search needs this many characters, and takes at most this many (the username cap). */
export const RESOURCE_STUDENT_SEARCH_MIN_LENGTH = 2;
export const RESOURCE_STUDENT_SEARCH_MAX_LENGTH = 20;

// Not `id` from common.ts: that one coerces, which would give the form fields an unknown input type.
const facultyId = z.number().int().positive();

const note = z
  .string()
  .trim()
  .max(RESOURCE_NOTE_MAX_LENGTH, `Keep the note under ${RESOURCE_NOTE_MAX_LENGTH} characters`);

/**
 * A request needs a course, a faculty member, or both. `expiresAt` is the instant it lapses (UTC epoch
 * ms); the server checks it against the minimum and maximum, which depend on the clock.
 */
export const resourceRequestInput = z
  .object({
    courseCode: courseCodeInput.optional(),
    facultyId: facultyId.optional(),
    note: note.optional(),
    expiresAt: instant,
  })
  .refine((r) => r.courseCode !== undefined || r.facultyId !== undefined, {
    message: "A request needs a course, a faculty, or both",
  });

/** A safe https link from any public site, by the rule in `src/shared/resourceUrl.ts`. */
export const resourceUrl = z
  .string()
  .trim()
  .max(RESOURCE_URL_MAX_LENGTH, "That link is too long")
  .superRefine((value, ctx) => {
    const problem = resourceUrlProblem(value);
    if (problem === "shortener") {
      ctx.addIssue({
        code: "custom",
        message: "Link shorteners aren't allowed. Paste the full link instead",
      });
    } else if (problem === "invalid") {
      ctx.addIssue({ code: "custom", message: "Use a full https link to a public website" });
    }
  });

/**
 * A new link: a Google Drive or Docs https link, matched on the exact host by `driveUrlProblem` in
 * `src/shared/resourceUrl.ts`. Older links from any public site are still shown (see `resourceUrl`).
 */
export const driveUrl = z
  .string()
  .trim()
  .max(RESOURCE_URL_MAX_LENGTH, "That link is too long")
  .superRefine((value, ctx) => {
    const problem = driveUrlProblem(value);
    if (problem === "shortener") {
      ctx.addIssue({
        code: "custom",
        message: "Link shorteners aren't allowed. Paste the full Google Drive link instead",
      });
    } else if (problem === "not_drive") {
      ctx.addIssue({
        code: "custom",
        message: "Use a Google Drive or Google Docs link (drive.google.com or docs.google.com)",
      });
    } else if (problem === "invalid") {
      ctx.addIssue({ code: "custom", message: "Use a full https Google Drive or Docs link" });
    }
  });

const fileIds = z
  .array(z.number().int().positive())
  .min(1, "Add a file")
  .max(RESOURCE_FILES_PER_DELIVERY, `Send at most ${RESOURCE_FILES_PER_DELIVERY} files at once`)
  .refine((ids) => new Set(ids).size === ids.length, { message: "A file is listed twice" });

/** What is delivered: a Drive or Docs link, or files uploaded beforehand. Never both. */
export const resourceDelivery = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("link"), url: driveUrl }),
  z.object({ kind: z.literal("file"), fileIds }),
]);

/**
 * A response to a request. A body without `kind` is a link (the shape older app versions send).
 */
export const resourceSubmissionInput = z.preprocess(
  (v) =>
    v !== null && typeof v === "object" && !("kind" in v) && "url" in v
      ? { ...v, kind: "link" }
      : v,
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("link"), url: driveUrl, note: note.optional() }),
    z.object({ kind: z.literal("file"), fileIds, note: note.optional() }),
  ]),
);

export const deliveryKind = z.enum(["link", "file"]);

/** Where a delivered file stands for the person looking at it. */
export const resourceFileState = z.enum(["available", "expired", "removed"]);

/** A delivered file's public facts. Never the storage key. */
export const resourceFileMeta = z.object({
  id: z.number().int(),
  name: z.string(),
  size: z.number().int(),
  contentType: z.string(),
  state: resourceFileState,
  /** When it is deleted at the latest. Null once it is gone. */
  availableUntil: instant.nullable(),
});

// ---- Uploads ----

export const uploadPurpose = z.enum(["submission", "share"]);

/** Sets up one upload. The server checks the name, size and request again and picks the storage key. */
export const uploadInit = z
  .object({
    purpose: uploadPurpose,
    requestId: z.number().int().positive().optional(),
    name: z
      .string()
      .max(255, "That file name is too long")
      .transform(cleanFileName)
      .refine((n) => n !== "", { message: "That file has no usable name" })
      .refine((n) => resourceFileType(n) !== null, {
        message: "That file type can't be shared. Use PDF, Office, image or video files",
      }),
    size: z
      .number()
      .int()
      .min(1, "That file is empty")
      .max(RESOURCE_FILE_MAX_BYTES, `Files can be at most ${RESOURCE_FILE_MAX_MB} MB`),
  })
  .refine((u) => (u.purpose === "submission") === (u.requestId !== undefined), {
    message: "A file for a request names that request, and only then",
  });

/** The answer to setting up an upload: where to send the bytes and by when. */
export const uploadIntent = z.object({
  id: z.number().int(),
  name: z.string(),
  size: z.number().int(),
  contentType: z.string(),
  uploadUrl: z.string(),
  expiresAt: instant,
});

/** The answer once the bytes are stored and checked. */
export const uploadedFile = z.object({
  id: z.number().int(),
  name: z.string(),
  size: z.number().int(),
  contentType: z.string(),
  status: z.literal("stored"),
});

// ---- Direct shares ----

const username = z.string().trim().toLowerCase().min(1).max(RESOURCE_STUDENT_SEARCH_MAX_LENGTH);

/**
 * Who a share goes to: students picked by username, and optionally everyone admitted in one year
 * (`batchYear`, the two digits the student ID starts with). The batch is resolved on the server, so
 * the sender never sees who is in it, only how many.
 */
const recipientFields = {
  usernames: z
    .array(username)
    .max(
      RESOURCE_SHARE_RECIPIENTS_MAX,
      `A share can go to at most ${RESOURCE_SHARE_RECIPIENTS_MAX} students`,
    ),
  batchYear: z.number().int().min(0).max(99).optional(),
};

const someone = (r: { usernames: string[]; batchYear?: number }) =>
  r.usernames.length > 0 || r.batchYear !== undefined;

export const recipientSelection = z
  .object(recipientFields)
  .refine(someone, { message: "Pick at least one student" });

/** What the server would send to right now: the count after duplicates and the sender are taken out. */
export const recipientPreview = z.object({
  count: z.number().int(),
  /** Picked names that cannot receive a share (unknown, banned or deleted since). */
  unavailable: z.array(z.string()),
});

/**
 * The selection plus `expectedCount`, the total the sender reviewed (from the preview). The server
 * refuses the share when its own count differs, so nobody is added or dropped unseen.
 */
export const shareRecipients = z
  .object({
    ...recipientFields,
    expectedCount: z.number().int().min(1, "Pick at least one student"),
  })
  .refine(someone, { message: "Pick at least one student" });

export const resourceShareInput = z.object({
  recipients: shareRecipients,
  delivery: resourceDelivery,
  note: note.optional(),
  /** Generated once per send by the client. A retry with the same key returns the same share. */
  clientKey: z.uuid(),
});

export const studentSearchQuery = z.object({
  q: z
    .string()
    .trim()
    .min(
      RESOURCE_STUDENT_SEARCH_MIN_LENGTH,
      `Type at least ${RESOURCE_STUDENT_SEARCH_MIN_LENGTH} characters`,
    )
    .max(RESOURCE_STUDENT_SEARCH_MAX_LENGTH, "That search is too long"),
});

/** Public handles only: never a student ID, name, email or admission year. */
export const studentSearchResult = z.object({
  items: z.array(z.object({ username: z.string() })),
});

/** How many students a batch share would reach right now (the sender and banned users left out). */
export const batchSummary = z.object({ year: z.number().int(), count: z.number().int() });

export const shareState = z.enum(["active", "withdrawn", "removed", "expired"]);

/**
 * A direct share as its sender or one recipient sees it. The sender gets counts, never a list of
 * recipients; a recipient gets the sender's handle and their own receipt, never anyone else's.
 */
export const resourceShareView = z.object({
  id: z.number().int(),
  mine: z.boolean(),
  /** The sender's public handle, for a recipient. Null for the sender's own view. */
  sender: z.string().nullable(),
  kind: deliveryKind,
  /** The link, for a link share. */
  url: z.string().nullable(),
  note: z.string().nullable(),
  status: postStatus,
  state: shareState,
  files: z.array(resourceFileMeta),
  /** Sender only. */
  recipientCount: z.number().int().nullable(),
  receivedCount: z.number().int().nullable(),
  /** Recipient only: when they marked it received. */
  receivedAt: instant.nullable(),
  createdAt: instant,
  /** When the files go at the latest. */
  expiresAt: instant,
});

export const resourceSharePage = page(resourceShareView);

export const resourceRequestState = z.enum(["open", "fulfilled", "expired"]);
export const resourceDecision = z.enum(["open", "accepted", "rejected"]);

/** A request as anyone who may see it reads it: no link, no submissions. */
export const resourceRequest = z.object({
  id: z.number().int(),
  courseCode: z.string().nullable(),
  facultyId: z.number().int().nullable(),
  faculty: facultyLabel.nullable(),
  note: z.string().nullable(),
  /** The moderation status of the request itself. */
  status: postStatus,
  /** Worked out when it is read: a request past `expiresAt` is `expired`, never `open`. */
  state: resourceRequestState,
  expiresAt: instant,
  fulfilledAt: instant.nullable(),
  createdAt: instant,
});

/** A link as the requester sees it. Only the requester gets `url`. */
export const resourceSubmissionForRequester = z.object({
  id: z.number().int(),
  kind: deliveryKind,
  /** The link, for a link submission. */
  url: z.string().nullable(),
  files: z.array(resourceFileMeta),
  /** When the requester marked the files received. */
  receivedAt: instant.nullable(),
  note: z.string().nullable(),
  /** The uploader's public handle. */
  uploader: z.string(),
  decision: resourceDecision,
  /** Whether the sender took the request's faculty member (and its course, if it names one). Null when the request names no faculty. */
  sameFaculty: z.boolean().nullable(),
  createdAt: instant,
});

/** The requester's own request with the links sent to it (only those that passed screening). */
export const myResourceRequest = resourceRequest.extend({
  submissions: z.array(resourceSubmissionForRequester),
});

/** What the submitter sees of their own link. */
export const resourceSubmissionOwn = z.object({
  id: z.number().int(),
  kind: deliveryKind,
  url: z.string().nullable(),
  files: z.array(resourceFileMeta),
  receivedAt: instant.nullable(),
  note: z.string().nullable(),
  status: postStatus,
  decision: resourceDecision,
  createdAt: instant,
});

/** One request for the screen a notification opens. Never carries another student's link. */
export const resourceRequestDetail = resourceRequest.extend({
  mine: z.boolean(),
  mySubmissions: z.array(resourceSubmissionOwn),
});

/**
 * An open request the student can help with. `sameFaculty` is true when they had the request's faculty
 * member (for that course, if it names one); `myLinks` is how many links they already sent. Never
 * carries the requester's identity or any link.
 */
export const helpableResourceRequest = resourceRequest.extend({
  sameFaculty: z.boolean(),
  myLinks: z.number().int(),
});

export const helpableResourceRequestList = z.object({ items: z.array(helpableResourceRequest) });

export const myResourceRequestPage = page(myResourceRequest);

export type ResourceRequestInput = z.output<typeof resourceRequestInput>;
export type ResourceRequestFormValues = z.input<typeof resourceRequestInput>;
export type ResourceSubmissionInput = z.output<typeof resourceSubmissionInput>;
export type ResourceShareInput = z.output<typeof resourceShareInput>;
export type ResourceShareView = z.infer<typeof resourceShareView>;
export type ResourceFileMeta = z.infer<typeof resourceFileMeta>;
export type UploadInit = z.output<typeof uploadInit>;
export type UploadIntent = z.infer<typeof uploadIntent>;
export type RecipientSelection = z.output<typeof recipientSelection>;
export type RecipientPreview = z.infer<typeof recipientPreview>;
export type ResourceRequest = z.infer<typeof resourceRequest>;
export type HelpableResourceRequest = z.infer<typeof helpableResourceRequest>;
export type HelpableResourceRequestList = z.infer<typeof helpableResourceRequestList>;
export type MyResourceRequest = z.infer<typeof myResourceRequest>;
export type ResourceRequestDetail = z.infer<typeof resourceRequestDetail>;
export type ResourceSubmissionForRequester = z.infer<typeof resourceSubmissionForRequester>;
