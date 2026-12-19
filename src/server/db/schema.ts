import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { PrereqRule } from "../../shared/prereq";
import { CHAT_REACTION_KEYS } from "../../shared/schemas/chat";
import { lostFoundCategory, lostFoundState, lostFoundType } from "../../shared/schemas/lostFound";
import { moderationColumns, moderationConstraints } from "./moderationColumns";

/** Zod lists enum values as a plain array; Drizzle's `enum` option wants a non-empty tuple. */
const values = <T extends string>(options: T[]) => options as [T, ...T[]];

// Key/value facts about the database itself (schema version and similar).
export const appMeta = sqliteTable("app_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// Times are UTC epoch ms. Booleans are 0/1 integers.

export const users = sqliteTable(
  "users",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // Public handle. Stored lowercase by the auth routes so the unique index is case-insensitive in practice.
    username: text("username").notNull().unique(),
    // First 7 digits of the student ID: one account per student. Private, never in a response.
    studentKey: text("student_key").notNull().unique(),
    // Last 3 digits of the student ID: verification digit (0 or 6) + program code. Private.
    studentSuffix: text("student_suffix").notNull(),
    // First 2 digits of the student ID (YY, e.g. 22). Selects the curriculum version.
    admissionYear: integer("admission_year").notNull(),
    passwordHash: text("password_hash").notNull(),
    passwordSalt: text("password_salt").notNull(),
    // Stored with the hash so the algorithm or iteration count can change later.
    passwordAlgo: text("password_algo").notNull(),
    passwordIterations: integer("password_iterations").notNull(),
    role: text("role", { enum: ["student", "mod", "admin"] })
      .notNull()
      .default("student"),
    bannedAt: integer("banned_at"),
    // The mod's reason for the ban, shown to the user when they try to log in. Null when not banned.
    banReason: text("ban_reason"),
    mustChangePassword: integer("must_change_password", { mode: "boolean" })
      .notNull()
      .default(false),
    // Full name as typed at signup. Private: never in a response other than the user's own.
    // Nullable because the seeded admin has none.
    fullName: text("full_name"),
    // NSU student email (lowercase). Private contact detail, never in a feed. Not verified yet:
    // `email_verified_at` stays null until verification is added. Unique: one account per email.
    email: text("email").unique(),
    emailVerifiedAt: integer("email_verified_at"),
    // Probing cooldown: no posting or editing until this instant (UTC epoch ms). Null when none was set.
    postingBlockedUntil: integer("posting_blocked_until"),
    // Set when the probing cooldown last triggered, and kept until a mod clears it. The mod panel shows it.
    probingFlaggedAt: integer("probing_flagged_at"),
    // Grade planner target CGPA in hundredths (350 = 3.50). Private and owner-only: no mod or admin read selects it.
    targetCgpa: integer("target_cgpa"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    check("users_role_check", sql`${t.role} in ('student', 'mod', 'admin')`),
    // A batch share counts and finds the students admitted in one year.
    index("users_admission_year_idx").on(t.admissionYear, t.id),
  ],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // SHA-256 (hex) of the cookie token. The token itself is never stored.
    tokenHash: text("token_hash").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [
    uniqueIndex("sessions_token_hash_idx").on(t.tokenHash),
    index("sessions_user_idx").on(t.userId),
  ],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // A user id as a decimal string, or "automod" / "system".
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    // JSON snapshot of the target before the action, used to reverse it. Never holds a password or hash.
    before: text("before"),
    reason: text("reason"),
    // Set on a reversal row: the audit row it undoes. Unique, so a row is reversed at most once.
    reversesId: integer("reverses_id"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    // "What happened to this target" and "what did this actor do", newest first.
    index("audit_log_target_idx").on(t.targetType, t.targetId, t.id),
    index("audit_log_actor_idx").on(t.actor, t.id),
    uniqueIndex("audit_log_reverses_idx")
      .on(t.reversesId)
      .where(sql`${t.reversesId} is not null`),
  ],
);

// Reports on any kind of target. `targetType` is checked against the shared enum in code, not in the
// database, so a new post type needs no migration. `targetId` is text so any key shape fits.
export const reports = sqliteTable(
  "reports",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    reporterId: integer("reporter_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    status: text("status", { enum: ["open", "resolved", "dismissed"] })
      .notNull()
      .default("open"),
    createdAt: integer("created_at").notNull(),
    resolvedBy: integer("resolved_by").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: integer("resolved_at"),
    resolveNote: text("resolve_note"),
  },
  (t) => [
    check("reports_status_check", sql`${t.status} in ('open', 'resolved', 'dismissed')`),
    // One open report per reporter per target. A resolved one does not block a new report.
    uniqueIndex("reports_open_unique_idx")
      .on(t.reporterId, t.targetType, t.targetId)
      .where(sql`${t.status} = 'open'`),
    // The queue pages by id within one status.
    index("reports_status_id_idx").on(t.status, t.id),
    index("reports_target_idx").on(t.targetType, t.targetId),
  ],
);

export const rateLimits = sqliteTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    // Start of the fixed window, UTC epoch ms.
    windowStart: integer("window_start").notNull(),
    count: integer("count").notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

export type ElectiveRule = { category: string; minFromOneTrail: number };

// An NSU course map for one program and version. A student's curriculum is picked by program code
// and admission year (see the course map route).
export const curricula = sqliteTable(
  "curricula",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // Last two digits of the student ID, a key of NSU_PROGRAM_CODES.
    programCode: text("program_code").notNull(),
    name: text("name").notNull(),
    version: text("version").notNull(),
    // Admission year (YY) the version applies from.
    effectiveFromYear: integer("effective_from_year").notNull(),
    // Degree total; earned credits may exceed it.
    totalCredits: real("total_credits").notNull(),
    // The elective category the trails fill and how many courses from one trail the curriculum asks
    // for. Null when the file has no trails. Shown on the map, never enforced.
    electiveRule: text("elective_rule", { mode: "json" }).$type<ElectiveRule | null>(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("curricula_program_version_idx").on(t.programCode, t.version)],
);

export type CourseAlternative = { code: string; title: string };

// One slot of a curriculum: a fixed course (with optional alternatives) or an elective placeholder.
export const courses = sqliteTable(
  "courses",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    curriculumId: integer("curriculum_id")
      .notNull()
      .references(() => curricula.id, { onDelete: "cascade" }),
    // Order in the import file; slots are filled in this order.
    position: integer("position").notNull(),
    kind: text("kind", { enum: ["course", "elective"] }).notNull(),
    code: text("code").notNull(),
    title: text("title").notNull(),
    // Real: some courses carry 1.5 credits.
    credits: real("credits").notNull(),
    category: text("category").notNull(),
    nonCredit: integer("non_credit", { mode: "boolean" }).notNull().default(false),
    semester: integer("semester"),
    // JSON array of { code, title }; empty for electives.
    alternatives: text("alternatives", { mode: "json" }).$type<CourseAlternative[]>().notNull(),
    // JSON prerequisite rule tree (src/shared/prereq.ts); null means none.
    prereq: text("prereq", { mode: "json" }).$type<PrereqRule | null>(),
    // Set by a moderator in place of deleting. A hidden slot leaves the student course map unless the student already has an attempt on one of its codes.
    hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [
    uniqueIndex("courses_curriculum_code_idx").on(t.curriculumId, t.code),
    index("courses_curriculum_idx").on(t.curriculumId),
    // The open elective lookup finds a course by its exact code in any curriculum.
    index("courses_code_idx").on(t.code),
  ],
);

// A course a curriculum lists under one of its elective trails (a CSE student picks from these).
// Replaced together with the curriculum's courses on every import and seed.
export const electiveOptions = sqliteTable(
  "elective_options",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    curriculumId: integer("curriculum_id")
      .notNull()
      .references(() => curricula.id, { onDelete: "cascade" }),
    trail: text("trail").notNull(),
    // Order in the import file across all trails; trails and their courses show in this order.
    position: integer("position").notNull(),
    code: text("code").notNull(),
    title: text("title").notNull(),
    credits: real("credits").notNull(),
  },
  (t) => [
    uniqueIndex("elective_options_curriculum_code_idx").on(t.curriculumId, t.code),
    index("elective_options_code_idx").on(t.code),
  ],
);

// NSU faculty of every department, for the attempt picker. The seeded list comes from data/faculty/; mods
// add, edit and hide rows. Public, read-only for students.
export const faculty = sqliteTable(
  "faculty",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    // NSU's university-wide faculty code (like "RkZ"). Many departments do not publish one.
    initials: text("initials"),
    designation: text("designation").notNull(),
    // A code from src/shared/departments.ts. The default only exists because SQLite's ADD COLUMN needs one
    // for a NOT NULL column; every insert names its department.
    department: text("department").notNull().default("ECE"),
    // The profile page on northsouth.edu, when there is one.
    nsuPage: text("nsu_page"),
    // A hidden row never reaches the student picker; attempts that already point at it keep working.
    hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [
    // The seed upserts on this pair, so running it again updates a row instead of duplicating it.
    uniqueIndex("faculty_name_department_idx").on(t.name, t.department),
    // Initials are unique across the university, compared without case. Rows without initials are exempt.
    uniqueIndex("faculty_initials_idx")
      .on(sql`lower(${t.initials})`)
      .where(sql`${t.initials} is not null`),
    index("faculty_department_idx").on(t.department),
    // The directory pages by (name, id); this index serves that order and its keyset cursor without a sort.
    index("faculty_name_idx").on(t.name, t.id),
  ],
);

// Graded attempts are the only source of truth for done courses. Owner only: never read for another user.
export const attempts = sqliteTable(
  "attempts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // A curriculum slot code, an alternative code, or one of the user's student course codes.
    courseCode: text("course_code").notNull(),
    grade: text("grade").notNull(),
    termYear: integer("term_year"),
    termSeason: text("term_season", { enum: ["spring", "summer", "fall"] }),
    // The faculty who taught it. Optional; a removed faculty row leaves the attempt without one.
    facultyId: integer("faculty_id").references(() => faculty.id, { onDelete: "set null" }),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("attempts_user_idx").on(t.userId),
    // The resource fan-out finds who took a course, a faculty member's class, or both. The user id is last
    // so each lookup is answered from the index alone. Faculty-only requests use the second one.
    index("attempts_course_faculty_idx").on(t.courseCode, t.facultyId, t.userId),
    index("attempts_faculty_course_idx").on(t.facultyId, t.courseCode, t.userId),
  ],
);

// A course a student adds themselves (an elective they took). Private to the owner.
export const studentCourses = sqliteTable(
  "student_courses",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    title: text("title").notNull(),
    credits: real("credits").notNull(),
    // One of the student's curriculum categories.
    category: text("category").notNull(),
    // Kept on the map but counted toward no total, prerequisite or CGPA.
    excluded: integer("excluded", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("student_courses_user_code_idx").on(t.userId, t.code)],
);

// A class a student attends in a term. Owner only: never read for another user, mods and admins
// included, and never used in a notification.
export const routineEntries = sqliteTable(
  "routine_entries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    termYear: integer("term_year").notNull(),
    termSeason: text("term_season", { enum: ["spring", "summer", "fall"] }).notNull(),
    // A curriculum slot code, an alternative code, or one of the user's student course codes.
    courseCode: text("course_code").notNull(),
    section: integer("section").notNull(),
    // NSU day letters in week order, for example "MW". See src/shared/routine.ts.
    days: text("days").notNull(),
    // Minutes after midnight, Asia/Dhaka local time.
    startMinutes: integer("start_minutes").notNull(),
    endMinutes: integer("end_minutes").notNull(),
    room: text("room").notNull().default(""),
    // Faculty initials as printed on the routine; free text, not a link to the faculty table.
    facultyInitials: text("faculty_initials").notNull().default(""),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("routine_entries_user_term_idx").on(t.userId, t.termYear, t.termSeason),
    check("routine_entries_times_check", sql`${t.endMinutes} > ${t.startMinutes}`),
  ],
);

// In-app notifications, one row per recipient. Owner only: every read and write is scoped to the user.
export const notifications = sqliteTable(
  "notifications",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // A value of `notificationType` (src/shared/schemas/inbox.ts).
    type: text("type").notNull(),
    // Never names another user.
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    readAt: integer("read_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    // Unread count and mark-all-read.
    index("notifications_user_read_idx").on(t.userId, t.readAt),
    // The newest-first feed pages by id within one user.
    index("notifications_user_id_idx").on(t.userId, t.id),
    // One unread course chat mention or reply per person per room, so a busy thread cannot flood
    // an inbox or a phone. A second insert is skipped (`insertMany` ignores a conflict), and reading
    // the row lets the next one through.
    uniqueIndex("notifications_chat_unread_uq")
      .on(t.userId, sql`json_extract(${t.payload}, '$.roomKey')`)
      .where(sql`${t.type} = 'chat_mentioned' and ${t.readAt} is null`),
  ],
);

// Web Push subscriptions, one row per browser/device. The endpoint is unique: signing in on a shared
// device moves the row to the new user. `p256dh` and `auth` are the device's encryption keys. Private.
export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);

// A student asks for study material by course, faculty member, or both. Matching students are
// notified; others answer with links. Open requests are hard-deleted by cron once they lapse, and a
// fulfilled one some months after it was fulfilled (src/server/cron.ts). Never carries contact details.
export const resourceRequests = sqliteTable(
  "resource_requests",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // The requester. Deleting the user deletes their requests.
    authorId: integer("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // A course code as typed by the student, upper-cased. Matches `attempts.course_code` exactly.
    courseCode: text("course_code"),
    facultyId: integer("faculty_id").references(() => faculty.id, { onDelete: "cascade" }),
    note: text("note"),
    ...moderationColumns,
    // The requester's chosen lapse time. After it the request is expired, whatever its status.
    expiresAt: integer("expires_at").notNull(),
    // Set once, when the requester accepts a link. Null while the request is open or lapsed.
    fulfilledAt: integer("fulfilled_at"),
    // The link the requester accepted. A plain id, not a foreign key: the table pair would reference each other.
    acceptedSubmissionId: integer("accepted_submission_id"),
    createdAt: integer("created_at").notNull(),
    deletedAt: integer("deleted_at"),
    deletedBy: integer("deleted_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    ...moderationConstraints("resource_requests", t),
    check(
      "resource_requests_target_check",
      sql`${t.courseCode} is not null or ${t.facultyId} is not null`,
    ),
    // "My requests", newest first.
    index("resource_requests_author_idx").on(t.authorId, t.id),
    // The cron purges: open ones past their expiry, fulfilled ones past their keep period.
    index("resource_requests_expires_idx").on(t.expiresAt),
    index("resource_requests_fulfilled_idx").on(t.fulfilledAt),
    // "Help others": open requests for a course the student took, any faculty.
    index("resource_requests_course_idx").on(t.courseCode, t.expiresAt),
    // "Help others": open faculty-only requests for a faculty member the student had.
    index("resource_requests_faculty_idx").on(t.facultyId, t.expiresAt),
  ],
);

// A response is still attached to the original request, so the existing owner can review and accept
// or reject it. The delivery may now be a link or the metadata for uploaded files.
// What someone sent for a request: a link, or files (rows in `resource_files`). Only the requester
// sees the link or can download the files. Deleted with its request.
export const resourceSubmissions = sqliteTable(
  "resource_submissions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    requestId: integer("request_id")
      .notNull()
      .references(() => resourceRequests.id, { onDelete: "cascade" }),
    // The uploader. Named `author_id` like every post table.
    authorId: integer("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // "link" carries `url`; "file" has no url and one or more `resource_files` rows. Rows from before
    // files existed are links.
    kind: text("kind", { enum: ["link", "file"] })
      .notNull()
      .default("link"),
    // A safe https URL by the rule in src/shared/resourceUrl.ts.
    url: text("url"),
    note: text("note"),
    ...moderationColumns,
    // Set when the requester turns the link down. Acceptance lives on the request.
    rejectedAt: integer("rejected_at"),
    // Set once, when the requester marks the files received. Starts the short purge grace.
    receivedAt: integer("received_at"),
    createdAt: integer("created_at").notNull(),
    deletedAt: integer("deleted_at"),
    deletedBy: integer("deleted_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    ...moderationConstraints("resource_submissions", t),
    check(
      "resource_submissions_kind_check",
      sql`(${t.kind} = 'link' and ${t.url} is not null) or (${t.kind} = 'file' and ${t.url} is null)`,
    ),
    // The requester's list of links, and the per-request caps.
    index("resource_submissions_request_idx").on(t.requestId, t.id),
    index("resource_submissions_author_idx").on(t.authorId, t.requestId),
  ],
);
// One row per stored photo of any post type. `target_type` is the audit/moderation type key (e.g.
// `lost_found`), `target_id` the post's id; there is no foreign key because each type has its own table.
// `position` 0 is the cover. Rows are deleted by the type's cron job, after the R2 objects.
export const postPhotos = sqliteTable(
  "post_photos",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    targetType: text("target_type").notNull(),
    targetId: integer("target_id").notNull(),
    // The R2 object key: `<target_type>/<upload id>/<random>.webp`. A key never gets new content.
    key: text("key").notNull().unique(),
    position: integer("position").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    bytes: integer("bytes").notNull(),
  },
  (t) => [
    index("post_photos_target_idx").on(t.targetType, t.targetId),
    check("post_photos_position_check", sql`${t.position} >= 0`),
  ],
);

// Lost and found posts. `status` (from `moderationColumns`) is the screening result; `state` is the item:
// open or resolved. `date` is the Asia/Dhaka calendar day ("YYYY-MM-DD"); instants are UTC epoch ms.
// Contacts are only ever read by the contact endpoint, and `verification_detail` (found posts only) only
// by its poster: no feed or detail query selects either. The cron job in src/server/cron.ts hard-deletes
// a post 14 days after it expires or is resolved, and an author-deleted one after the purge window.
export const lostFoundPosts = sqliteTable(
  "lost_found_posts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    authorId: integer("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type", { enum: values(lostFoundType.options) }).notNull(),
    title: text("title").notNull(),
    category: text("category", { enum: values(lostFoundCategory.options) }).notNull(),
    description: text("description").notNull(),
    place: text("place").notNull(),
    date: text("date").notNull(),
    phone: text("phone"),
    whatsapp: text("whatsapp"),
    messenger: text("messenger"),
    verificationDetail: text("verification_detail"),
    state: text("state", { enum: values(lostFoundState.options) })
      .notNull()
      .default("open"),
    resolvedAt: integer("resolved_at"),
    expiresAt: integer("expires_at").notNull(),
    renewals: integer("renewals").notNull().default(0),
    /** When the possible-match notices went out (found posts), so they go out once. */
    announcedAt: integer("announced_at"),
    ...moderationColumns,
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
    deletedBy: integer("deleted_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    ...moderationConstraints("lost_found_posts", t),
    check("lost_found_posts_type_check", sql`${t.type} in ('lost', 'found')`),
    check(
      "lost_found_posts_category_check",
      sql`${t.category} in ('id_or_card', 'wallet', 'phone', 'laptop_or_charger', 'bag', 'keys', 'books_or_notes', 'other')`,
    ),
    check("lost_found_posts_state_check", sql`${t.state} in ('open', 'resolved')`),
    check(
      "lost_found_posts_date_check",
      sql`${t.date} glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`,
    ),
    check(
      "lost_found_posts_verification_check",
      sql`${t.verificationDetail} is null or ${t.type} = 'found'`,
    ),
    check(
      "lost_found_posts_contact_check",
      sql`${t.phone} is not null or ${t.whatsapp} is not null or ${t.messenger} is not null`,
    ),
    // ceiling: matches limits.lostFound.expiry.maxRenewals (one renewal). Change both together.
    check("lost_found_posts_renewals_check", sql`${t.renewals} between 0 and 1`),
    check(
      "lost_found_posts_resolved_check",
      sql`(${t.state} = 'resolved') = (${t.resolvedAt} is not null)`,
    ),
    // The feed: open posts that have not expired, optionally one category.
    index("lost_found_posts_open_idx").on(t.state, t.expiresAt),
    index("lost_found_posts_category_idx").on(t.category, t.state, t.expiresAt),
    index("lost_found_posts_author_idx").on(t.authorId, t.id),
    // The cleanup job: resolved posts by resolution time; expired ones use the expiry index.
    index("lost_found_posts_resolved_idx").on(t.resolvedAt),
    index("lost_found_posts_deleted_idx").on(t.deletedAt),
  ],
);

// Program chat: one room per program code. A message lives 24 hours (reads filter on age, the nightly
// job deletes the rows). `status` (from `moderationColumns`) is the screening result; only published
// messages are shown, held and refused ones live in the mod queue. The id is AUTOINCREMENT on purpose:
// an id is never reused after a purge, which the unread marker and reports depend on.
export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    authorId: integer("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // The program code from the author's student ID at send time, a key of NSU_PROGRAM_CODES. Empty
    // for a course room message; `roomKey` is what says which room a message is in.
    programCode: text("program_code").notNull(),
    // The room: `program:<code>` or `course:<year>-<season>:<code>` (see shared/chatRooms.ts). The
    // default only lets the column be added in place; every insert sets it.
    roomKey: text("room_key").notNull().default(""),
    // When the message stops showing and the nightly job may delete it (24 hours for a program room,
    // 7 days for a course room, fixed at send time).
    expiresAt: integer("expires_at").notNull().default(0),
    body: text("body").notNull(),
    // The replied-to message. Deliberately no foreign key: the original may be purged before the reply,
    // and the quote then reads "Message unavailable".
    replyToId: integer("reply_to_id"),
    // Made by the client, unique per author, so a retry after a dropped connection cannot post twice.
    clientId: text("client_id").notNull(),
    ...moderationColumns,
    createdAt: integer("created_at").notNull(),
    deletedAt: integer("deleted_at"),
    deletedBy: integer("deleted_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    ...moderationConstraints("chat_messages", t),
    uniqueIndex("chat_messages_client_idx").on(t.authorId, t.clientId),
    // The room: newest first by id, which rises with the time within one room.
    index("chat_messages_room_key_idx").on(t.roomKey, t.id),
    // The nightly purge.
    index("chat_messages_expires_idx").on(t.expiresAt),
  ],
);

// A person's "Notifications off" for a course room. Only the off rows are stored, so a room with no
// row is on. Past terms' rooms are purged by age.
export const chatRoomNotificationsOff = sqliteTable(
  "chat_room_notifications_off",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roomKey: text("room_key").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.roomKey] }),
    // The nightly purge.
    index("chat_room_notifications_off_created_idx").on(t.createdAt),
  ],
);

// One reaction per user per message. The stable key is stored, not the emoji.
export const chatReactions = sqliteTable(
  "chat_reactions",
  {
    messageId: integer("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reaction: text("reaction", { enum: CHAT_REACTION_KEYS }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.userId] }),
    check(
      "chat_reactions_reaction_check",
      sql`${t.reaction} in (${sql.raw(CHAT_REACTION_KEYS.map((k) => `'${k}'`).join(", "))})`,
    ),
  ],
);

// A file, photo or voice note sent in a course room. The bytes live in the private R2 bucket
// `RESOURCE_FILES` under the server-made `object_key` ("chat/<random>"), which never leaves the
// server. A row starts as an upload intent, becomes `stored` once the bytes pass the checks, and is
// attached to a message by the send itself. The nightly job deletes the bytes, then the row, once the
// message is due for purge (or the upload was never sent).
export const chatFiles = sqliteTable(
  "chat_files",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // A deleted user leaves the row to the purge, which deletes the bytes first.
    uploaderId: integer("uploader_id").references(() => users.id, { onDelete: "set null" }),
    // The course room the upload was set up for; only a message in that room can carry it.
    roomKey: text("room_key").notNull(),
    // Set by the send, in the same batch as the message. A deleted message leaves null, and the purge
    // then treats the row as unsent.
    messageId: integer("message_id").references(() => chatMessages.id, { onDelete: "set null" }),
    kind: text("kind", { enum: ["file", "image", "voice"] }).notNull(),
    objectKey: text("object_key").notNull(),
    // Cleaned, with student IDs and card numbers replaced, before it is stored.
    name: text("name").notNull(),
    // Decided by the server from the kind and the extension, never the browser's.
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    // A photo's size from the server's own parse of the stored WebP.
    width: integer("width"),
    height: integer("height"),
    // A voice note's length as the recorder reported it. Display text only.
    durationMs: integer("duration_ms"),
    // A voice note's waveform as the recorder drew it: 48 characters, one per bar. Display only.
    peaks: text("peaks"),
    status: text("status", { enum: ["pending", "stored", "failed"] })
      .notNull()
      .default("pending"),
    // The bytes must be sent and checked, and the file attached, before this. Restarts when stored.
    uploadExpiresAt: integer("upload_expires_at").notNull(),
    storedAt: integer("stored_at"),
    attachedAt: integer("attached_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    check("chat_files_kind_check", sql`${t.kind} in ('file', 'image', 'voice')`),
    check("chat_files_status_check", sql`${t.status} in ('pending', 'stored', 'failed')`),
    check("chat_files_size_check", sql`${t.sizeBytes} > 0`),
    check("chat_files_stored_check", sql`${t.messageId} is null or ${t.status} = 'stored'`),
    check(
      "chat_files_dims_check",
      sql`${t.kind} <> 'image' or ${t.status} <> 'stored' or (${t.width} > 0 and ${t.height} > 0)`,
    ),
    uniqueIndex("chat_files_object_key_idx").on(t.objectKey),
    // A page of messages loads its attachments in one query, and the message purge checks for files.
    index("chat_files_message_idx").on(t.messageId),
    index("chat_files_uploader_idx").on(t.uploaderId, t.status),
    // The nightly purge of uploads never sent.
    index("chat_files_unsent_idx")
      .on(t.uploadExpiresAt)
      .where(sql`${t.messageId} is null`),
  ],
);

// One row per muted user. A mute covers chat in every room and nothing else.
export const chatMutes = sqliteTable("chat_mutes", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  mutedBy: integer("muted_by").references(() => users.id, { onDelete: "set null" }),
  reason: text("reason").notNull(),
  mutedAt: integer("muted_at").notNull(),
  // Null means indefinite.
  expiresAt: integer("expires_at"),
});

// A direct share is the second path: one student starts an exchange without needing an open request.
// The parent row records the content and moderation state; child recipient rows hold each student's
// private receipt state. Files are separate metadata rows here, with their bytes in private R2.
// A link or files one student sends straight to other students (no request). A user-written post:
// the note is screened, and mods can remove it. Each recipient has their own row in
// `resource_share_recipients`; nobody but the sender can tell who else got it. The history is kept
// for a while after the files are purged (src/server/cron.ts).
export const resourceShares = sqliteTable(
  "resource_shares",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // The sender. Named `author_id` like every post table. Deleting the user deletes their shares.
    authorId: integer("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["link", "file"] }).notNull(),
    // A link for a link share; null for a file share.
    url: text("url"),
    note: text("note"),
    ...moderationColumns,
    // A random key from the client, so a retried send returns the share it already made.
    clientKey: text("client_key").notNull(),
    // When the files go at the latest (the file keep period after the share was sent).
    expiresAt: integer("expires_at").notNull(),
    // Set when the sender withdraws the share: recipients lose access and its files are purged.
    withdrawnAt: integer("withdrawn_at"),
    createdAt: integer("created_at").notNull(),
    deletedAt: integer("deleted_at"),
    deletedBy: integer("deleted_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    ...moderationConstraints("resource_shares", t),
    check(
      "resource_shares_kind_check",
      sql`(${t.kind} = 'link' and ${t.url} is not null) or (${t.kind} = 'file' and ${t.url} is null)`,
    ),
    uniqueIndex("resource_shares_client_key_idx").on(t.authorId, t.clientKey),
    // "Sent", newest first.
    index("resource_shares_author_idx").on(t.authorId, t.id),
    // The cron purge of old share history.
    index("resource_shares_created_idx").on(t.createdAt),
  ],
);

// This join table is what allows a batch share without revealing the whole batch. Each recipient
// sees only their row, while the sender sees aggregate counts. It also answers who may download.
// One recipient of a direct share, with their own read and receipt state. Owner only: a recipient
// reads their own row and never another's.
export const resourceShareRecipients = sqliteTable(
  "resource_share_recipients",
  {
    shareId: integer("share_id")
      .notNull()
      .references(() => resourceShares.id, { onDelete: "cascade" }),
    recipientId: integer("recipient_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // First time they opened it.
    openedAt: integer("opened_at"),
    // Set once, when they mark it received.
    receivedAt: integer("received_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.shareId, t.recipientId] }),
    // "Shared with me", newest first, and the download check.
    index("resource_share_recipients_recipient_idx").on(t.recipientId, t.shareId),
  ],
);

// One D1 row describes one uploaded file and the current delivery lifecycle. The file bytes live in
// the private R2 bucket, so the app can expire large objects without filling the relational database.
// An uploaded file's metadata. The bytes live in the private R2 bucket `RESOURCE_FILES` under the
// server-made `object_key`, never in D1, and the key never leaves the server. A row starts as an
// upload intent bound to its uploader and purpose, becomes `stored` once the bytes are checked, is
// attached to one submission or one share, and is `purged` by the cron (src/server/cron.ts) once it is
// due. The row outlives the bytes, so a share's history still names its files.
export const resourceFiles = sqliteTable(
  "resource_files",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // Who uploaded it. A deleted user leaves the row to the purge, which deletes the bytes first.
    uploaderId: integer("uploader_id").references(() => users.id, { onDelete: "set null" }),
    // What the upload was set up for: a response to `request_id`, or a direct share.
    purpose: text("purpose", { enum: ["submission", "share"] }).notNull(),
    requestId: integer("request_id").references(() => resourceRequests.id, {
      onDelete: "set null",
    }),
    // At most one of these is set, once the delivery that carries the file is saved. A deleted parent
    // sets it back to null and the purge then deletes the bytes (attached rows with no parent).
    submissionId: integer("submission_id").references(() => resourceSubmissions.id, {
      onDelete: "set null",
    }),
    shareId: integer("share_id").references(() => resourceShares.id, { onDelete: "set null" }),
    // Made by the server (random), unique, never sent to a client.
    objectKey: text("object_key").notNull(),
    // Cleaned by src/shared/resourceFiles.ts. Shown to the people who may download it.
    name: text("name").notNull(),
    // From the allowed type for the extension, never the browser's.
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    status: text("status", { enum: ["pending", "stored", "failed", "purged"] })
      .notNull()
      .default("pending"),
    // The upload must be sent and checked before this.
    uploadExpiresAt: integer("upload_expires_at").notNull(),
    storedAt: integer("stored_at"),
    attachedAt: integer("attached_at"),
    // When the bytes may be purged: the keep period after attaching, brought forward once every
    // recipient has it (plus the grace) or when the delivery is turned down or withdrawn.
    purgeAfter: integer("purge_after"),
    purgedAt: integer("purged_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    check(
      "resource_files_status_check",
      sql`${t.status} in ('pending', 'stored', 'failed', 'purged')`,
    ),
    check("resource_files_purpose_check", sql`${t.purpose} in ('submission', 'share')`),
    check("resource_files_size_check", sql`${t.sizeBytes} > 0`),
    check("resource_files_parent_check", sql`${t.submissionId} is null or ${t.shareId} is null`),
    uniqueIndex("resource_files_object_key_idx").on(t.objectKey),
    index("resource_files_submission_idx").on(t.submissionId),
    index("resource_files_share_idx").on(t.shareId),
    index("resource_files_uploader_idx").on(t.uploaderId, t.status),
    // The purge: due bytes, and unfinished or unattached uploads past their window.
    index("resource_files_purge_idx").on(t.status, t.purgeAfter),
    index("resource_files_upload_expiry_idx").on(t.status, t.uploadExpiresAt),
  ],
);
export * from "./ridesSchema";
