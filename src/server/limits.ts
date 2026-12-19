import {
  AUDIT_FILTER_MAX_LENGTH,
  REASON_MAX_LENGTH,
  REASON_MIN_LENGTH,
  USER_SEARCH_MAX_LENGTH,
  USER_SEARCH_MIN_LENGTH,
} from "../shared/schemas/moderation.ts";
import { TARGET_CGPA_MAX, TARGET_CGPA_MIN } from "../shared/schemas/attempts.ts";
import { CGPA_TARGET_DEFAULT, CGPA_TARGET_MAX, CGPA_TARGET_MIN } from "../shared/schemas/cgpa.ts";
import {
  PROBATION_CGPA,
  PROBATION_NEAR_MARGIN,
  PROBATION_TERM_CREDITS,
} from "../shared/probation.ts";
import {
  FACULTY_DESIGNATION_MAX_LENGTH,
  FACULTY_INITIALS_MAX_LENGTH,
  FACULTY_INITIALS_MIN_LENGTH,
  FACULTY_NAME_MAX_LENGTH,
  FACULTY_PAGE_MAX_LENGTH,
  FACULTY_SEARCH_MAX_LENGTH,
} from "../shared/schemas/faculty.ts";
import {
  ROUTINE_INITIALS_MAX_LENGTH,
  ROUTINE_ROOM_MAX_LENGTH,
  ROUTINE_SECTION_MAX,
} from "../shared/schemas/routine.ts";
import {
  PLANNER_FALLBACK_CEILING,
  PLANNER_FALLBACK_AVERAGE,
  PLANNER_HISTORY_MIN_COURSES,
  PLANNER_MAX_SUGGESTIONS,
  PLANNER_MIN_RETAKE_EFFECT,
  PLANNER_PRIOR_COURSES,
  PLANNER_ROWS_SHOWN,
} from "../shared/planner.ts";
import {
  RESOURCE_EXPIRY_MAX_MS,
  RESOURCE_FILE_KEEP_MS,
  RESOURCE_FILE_MAX_BYTES,
  RESOURCE_FILE_RECEIVED_GRACE_MS,
  RESOURCE_FILES_PER_DELIVERY,
  RESOURCE_FULFILLED_KEEP_MS,
  RESOURCE_EXPIRY_MIN_MS,
  RESOURCE_NOTE_MAX_LENGTH,
  RESOURCE_SHARE_KEEP_MS,
  RESOURCE_SHARE_RECIPIENTS_MAX,
  RESOURCE_STUDENT_SEARCH_MAX_LENGTH,
  RESOURCE_STUDENT_SEARCH_MIN_LENGTH,
  RESOURCE_UPLOAD_WINDOW_MS,
} from "../shared/schemas/resources.ts";
import {
  LOST_FOUND_DATE_MAX_AGE_DAYS,
  LOST_FOUND_DESCRIPTION_MAX_LENGTH,
  LOST_FOUND_KEYWORD_MAX_LENGTH,
  LOST_FOUND_MAX_RENEWALS,
  LOST_FOUND_PLACE_MAX_LENGTH,
  LOST_FOUND_TITLE_MAX_LENGTH,
  LOST_FOUND_VERIFICATION_MAX_LENGTH,
} from "../shared/schemas/lostFound.ts";
import {
  CHAT_MESSAGE_MAX_LENGTH,
  CHAT_MESSAGE_TTL_MS,
  COURSE_CHAT_TTL_MS,
  CHAT_PAGE_MAX_SIZE,
  CHAT_RESYNC_MAX_PAGES,
  CHAT_MUTE_LENGTHS,
  CHAT_QUOTE_MAX_LENGTH,
} from "../shared/schemas/chat.ts";
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_FILES_PER_MESSAGE,
  CHAT_UPLOAD_WINDOW_MS,
  CHAT_VOICE_MAX_BYTES,
  CHAT_VOICE_MAX_MS,
  CHAT_VOICE_MIN_MS,
} from "../shared/chatFiles.ts";
import { PHOTO_MAX_BYTES, PHOTO_MAX_SIDE_PX, PHOTOS_MAX } from "../shared/photos.ts";
import { STUDENT_ID_MAX_AGE_YEARS } from "../shared/studentId.ts";
import { RESOURCE_URL_MAX_LENGTH } from "../shared/resourceUrl.ts";

// Every limit, cap, cooldown, expiry and threshold lives here. Feature code imports these, never inlines numbers.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const D1_MAX_BOUND_PARAMS = 100;

export const limits = {
  coach: {
    // ceiling: keeps one user from draining the model allowance. Revisit with real traffic.
    limit: 30,
    windowMs: HOUR,
    // ceiling: keeps a slow model from holding a request open. Revisit once real latency is measured.
    timeoutMs: 8 * SECOND,
    // ceiling: enough JSON for four course codes and their grades, never a free-text answer.
    maxTokens: 200,
    // ceiling: retries one transient Gemini 503; revisit against measured availability.
    gemini503Retries: 1,
    // ceiling: fallback when no semester courses are enrolled, matching the page's estimate.
    defaultProjectionCredits: 9,
  },
  /** Oldest admission year accepted at signup, in years before the current one. Defined in shared code for the client form. */
  studentIdMaxAgeYears: STUDENT_ID_MAX_AGE_YEARS,
  /** Signups per client IP. Suggested defaults until the team decides. */
  signupPerIp: { limit: 5, windowMs: HOUR },
  /** Login attempts per username. */
  loginPerUsername: { limit: 10, windowMs: 15 * MINUTE },
  /** A new account cannot post or submit links until this long after `created_at`. */
  newAccountCooldownMs: DAY,
  /** How long a session cookie stays valid. */
  sessionTtlMs: 30 * DAY,
  /** Random bytes in a session token. */
  sessionTokenBytes: 32,
  /** Random bytes in a password salt. */
  passwordSaltBytes: 16,
  // ceiling: Workers throws on PBKDF2 above 100,000 iterations. Revisit if the platform raises the cap.
  pbkdf2Iterations: 100_000,
  // ceiling: D1 allows 100 bound parameters per statement, so bulk inserts are chunked to fit. Revisit if the platform raises it.
  d1MaxBoundParams: D1_MAX_BOUND_PARAMS,
  // ceiling: a notification insert binds 6 columns (id, user, type, payload, read_at, created_at), so a D1 statement holds 16 rows at the 100-parameter cap. Revisit if the platform raises the cap.
  notifyChunkRows: Math.floor(D1_MAX_BOUND_PARAMS / 6),
  // ceiling: a phone screen shows about this many rows; more arrive through the cursor. Revisit if the inbox feels short.
  inboxPage: { defaultSize: 20, maxSize: 50 },
  // ceiling: the largest NSU course map has well under 100 rows. Revisit if a map with many more slots arrives.
  courseImportMaxRows: 300,
  // ceiling: bounds D1 rows per user; a degree has around a dozen elective slots. Revisit if students report hitting it.
  studentCoursesMax: 40,
  // ceiling: the faculty directory grows toward a thousand people across every department, so the picker and the mod panel load it a page at a time and search on the server. A phone shows about this many rows; more arrive through the cursor. Revisit if the picker feels short.
  facultyPage: { defaultSize: 20, maxSize: 50 },
  // ceiling: a faculty search is a name or initials, a few words at most. The length is defined in shared code for the client box; the word cap bounds the SQL (each word is a bound parameter and a LIKE). Revisit if a real search is cut short.
  facultySearch: { maxLength: FACULTY_SEARCH_MAX_LENGTH, maxWords: 6 },
  // ceiling: mod-entered faculty fields only need to hold real NSU names, designations, initials and profile links. Defined in shared code for the client form. Revisit if a real value is refused.
  facultyField: {
    nameMax: FACULTY_NAME_MAX_LENGTH,
    designationMax: FACULTY_DESIGNATION_MAX_LENGTH,
    initialsMin: FACULTY_INITIALS_MIN_LENGTH,
    initialsMax: FACULTY_INITIALS_MAX_LENGTH,
    pageMax: FACULTY_PAGE_MAX_LENGTH,
  },
  // ceiling: a whole transcript entered in one sitting is roughly 50 attempts. Revisit if students hit it.
  attemptWrites: { limit: 200, windowMs: HOUR },
  // ceiling: a student sets a target once and nudges it a few times while planning; this stops a loop from churning the row. Revisit if students report hitting it.
  targetWrites: { limit: 30, windowMs: HOUR },
  // ceiling: the planner runs in the browser. With fewer graded courses than this (about two terms) the student's own history says too little about their ceiling, so the fallback ceiling is assumed and predictions are called rough. Defined in shared code. Revisit once real transcripts show a better cut-off.
  plannerHistoryMinCourses: PLANNER_HISTORY_MIN_COURSES,
  // ceiling: the best grade assumed while history is thin; it only bounds the best case. Defined in shared code. Revisit if advice for new students proves too hopeful.
  plannerFallbackCeiling: PLANNER_FALLBACK_CEILING,
  // ceiling: the average a student with no history is predicted at; predictions move from it toward the student's own grades. Defined in shared code. Revisit once real transcripts show the usual first-year average.
  plannerFallbackAverage: PLANNER_FALLBACK_AVERAGE,
  // ceiling: how many courses' worth of weight that starting point keeps in each prediction; larger trusts a student's own category grades less. Defined in shared code. Revisit once predictions can be checked against real results.
  plannerPriorCourses: PLANNER_PRIOR_COURSES,
  // ceiling: each retake costs a student extra tuition, so advice names a handful at most. Defined in shared code. Revisit if students need longer plans.
  plannerMaxSuggestions: PLANNER_MAX_SUGGESTIONS,
  // ceiling: the smallest CGPA change worth listing under "retakes that help most"; below it a retake doesn't move the CGPA at two decimals. Defined in shared code. Revisit if students want the full list.
  plannerMinRetakeEffect: PLANNER_MIN_RETAKE_EFFECT,
  // ceiling: rows a planner list shows before "Show all": a term or two of courses, about two phone screens. Defined in shared code for the client list. Revisit if students keep opening the full list.
  plannerRowsShown: PLANNER_ROWS_SHOWN,
  // ceiling: the NSU scale tops out at 4.00, so a target above it can never be met and one at or below 0 means nothing. Defined in shared code for the client form. Revisit if NSU changes its scale.
  targetCgpa: { min: TARGET_CGPA_MIN, max: TARGET_CGPA_MAX },
  // ceiling: the CGPA page's own goal, kept apart from the course map planner's target. The page's slider covers 2.00 to 4.00, a goal below 2.00 is not useful, and it opens at 3.50 until the student picks one. Defined in shared code for the client form. Revisit if NSU changes its scale or probation line.
  cgpaPageTarget: { min: CGPA_TARGET_MIN, max: CGPA_TARGET_MAX, default: CGPA_TARGET_DEFAULT },
  // ceiling: NSU's probation line is a CGPA of 2.00; the warning starts 0.25 above it, about one C grade's pull on a light record; the recovery estimate assumes one 12-credit term, a normal full-time load. Defined in shared code. Revisit if NSU changes its probation rule or students find the warning too early or too late.
  probation: {
    line: PROBATION_CGPA,
    nearMargin: PROBATION_NEAR_MARGIN,
    termCredits: PROBATION_TERM_CREDITS,
  },
  // ceiling: bounds D1 rows per user and term; a term is five or six courses, each a lecture and sometimes a lab. Revisit if students report hitting it.
  routineEntriesMax: 40,
  // ceiling: a term is entered in one sitting, a few dozen writes; this stops a loop from churning rows. Revisit if students report hitting it.
  routineWrites: { limit: 100, windowMs: HOUR },
  // ceiling: NSU sections are numbered in the low tens; room and initials are short codes printed on the routine. Defined in shared code for the client form. Revisit if a real value is refused.
  routineField: {
    sectionMax: ROUTINE_SECTION_MAX,
    roomMax: ROUTINE_ROOM_MAX_LENGTH,
    initialsMax: ROUTINE_INITIALS_MAX_LENGTH,
  },
  // ceiling: a student has a phone, a laptop and a spare browser or two. Past this, subscribing is a 409 until a device is switched off. Revisit if students report hitting it.
  pushSubscriptionsMax: 5,
  /** Subscribe calls per user. Switching a device on is one call; this stops a loop from churning rows. */
  pushSubscribe: { limit: 30, windowMs: HOUR },
  // ceiling: a push is only worth showing soon after it happens; the inbox keeps the rest. Revisit if push services drop messages sooner.
  pushTtlSeconds: DAY / SECOND,
  // ceiling: one Worker request may make about 50 outbound requests on the free plan. A notify() call pushes to at most this many devices; every target still gets its inbox row. Revisit on a paid plan or when a fan-out moves to a queue.
  pushFanoutMax: 40,
  /** Test pushes an admin may send to their own devices. Enough to check a few phones, not a spam loop. */
  pushTest: { limit: 10, windowMs: HOUR },
  // ceiling: a student reports a handful of things a day; this stops a loop from flooding the queue. Revisit if mods say honest reporters are blocked.
  reportCreate: { limit: 10, windowMs: HOUR },
  autoHide: {
    // ceiling: three students agreeing is a strong signal and one or two angry reporters cannot silence a post alone, while a bad post is gone from the feed before many have seen it. Revisit if mods see many wrongly hidden posts (raise it) or bad posts stay up too long (lower it).
    reportThreshold: 3,
    // ceiling: the queue shows a held post's first reports so a mod sees why it was hidden without a long page. Revisit if mods want to read every reason.
    queueReportsPerPost: 10,
  },
  // ceiling: a student opens a handful of posts' contacts a day while looking for a ride, an item or a buy; this stops a scraper collecting every contact. Revisit if honest students are blocked.
  contactReveal: { limit: 30, windowMs: HOUR },
  // ceiling: long enough for a mod to see a post's author delete and for a reporter to file a report before the evidence is gone, short enough that deleted rows do not pile up. Revisit if reports arrive later than this.
  authorDeletePurgeMs: 7 * DAY,
  // ceiling: a phone screen shows about this many rows; more arrive through the cursor. Revisit if mods find the lists short.
  modPage: { defaultSize: 20, maxSize: 50 },
  // ceiling: a reason is one or two sentences in the audit log and the report queue. Defined in shared code for the client forms. Revisit if mods ask for longer notes.
  modReasonLength: { min: REASON_MIN_LENGTH, max: REASON_MAX_LENGTH },
  // ceiling: a two-letter minimum keeps the username prefix scan small; usernames are at most 20 characters. Defined in shared code for the client forms. Revisit if mods can't find short usernames.
  userSearchLength: { min: USER_SEARCH_MIN_LENGTH, max: USER_SEARCH_MAX_LENGTH },
  // ceiling: audit target types and ids are short keys; this bounds the filter text. Defined in shared code. Revisit if a key outgrows it.
  auditFilterMaxLength: AUDIT_FILTER_MAX_LENGTH,
  // ceiling: 12 characters from a 32-letter alphabet is about 60 bits, plenty for a password that must be replaced at the next login. Revisit if the alphabet or the login rules change.
  tempPasswordLength: 12,
  // ceiling: a request or link note is a sentence or two; a link is a host and an id. Defined in shared code for the client forms. Revisit if honest notes or links are refused.
  resourceField: { noteMax: RESOURCE_NOTE_MAX_LENGTH, urlMax: RESOURCE_URL_MAX_LENGTH },
  // ceiling: a request stays open from an hour to two months: long enough to span a term's material, short enough that stale asks do not pile up. Defined in shared code for the client form. Revisit if students want longer.
  resourceExpiry: { minMs: RESOURCE_EXPIRY_MIN_MS, maxMs: RESOURCE_EXPIRY_MAX_MS },
  // ceiling: an honest student asks for a few things a day; this stops a loop from notifying the whole cohort. Revisit if students report hitting it.
  resourceRequestCreate: { limit: 5, windowMs: DAY },
  // ceiling: one student keeps a handful of asks going at once. Past this, a new request is a 409 until one is fulfilled or lapses. Revisit if students report hitting it.
  resourceOpenRequestsMax: 10,
  // ceiling: sending a link is quick, so this is generous but stops a loop. Revisit if helpers report hitting it.
  resourceSubmit: { limit: 20, windowMs: HOUR },
  // ceiling: accepting and turning down links is a few taps per request. Revisit if students report hitting it.
  resourceDecide: { limit: 60, windowMs: HOUR },
  // ceiling: one helper sends a request a couple of links at most (a retry after a refused one). Revisit if students report hitting it.
  resourceSubmissionsPerUser: 3,
  // ceiling: a requester reads the links one by one; more than this is a pile, not help. Past it, new links are a 409. Revisit if requests routinely fill up.
  resourceSubmissionsPerRequest: 25,
  // ceiling: a notify() call writes one D1 batch (16 rows per statement), so a very large cohort stays inside one request's subrequest budget. Students past the cap are not told; the request is still open to any link. Revisit on a paid plan or when a fan-out moves to a queue.
  resourceFanoutMax: 1000,
  // ceiling: a phone screen shows about this many rows; more arrive through the cursor. Revisit if the list feels short.
  resourcePage: { defaultSize: 20, maxSize: 50 },
  // ceiling: a phone list of requests the student can help with; past this the soonest-expiring same-faculty ones show and the rest are not listed. Revisit if students report missing requests.
  resourceHelpableMax: 50,
  // ceiling: three months: long enough to find the link again after the exam, short enough to keep shared links from piling up. The UI states it. Defined in shared code so the screens can state it. Revisit if students ask for longer.
  resourceFulfilledKeepMs: RESOURCE_FULFILLED_KEEP_MS,
  // ceiling: a student posts a lost item or a listing with up to 3 photos, so this is a few posts a day. R2 bills the card, so this is part of the spending limit. Revisit if honest students report hitting it.
  photoUploadPerUser: { limit: 12, windowMs: DAY },
  // ceiling: the whole cohort's uploads for a day, the other half of the R2 spending limit (at the byte cap this is about 500 MB of new objects a day at most). Over it, posts with photos are refused until the next day. Revisit with real bucket growth.
  photoUploadGlobal: { limit: 1000, windowMs: DAY },
  // ceiling: a key never gets new content, so a browser can keep a photo for a year (the longest max-age worth sending). Revisit if a stored photo ever needs replacing in place.
  photoCacheMaxAgeSeconds: 365 * (DAY / SECOND),
  // ceiling: R2's batched delete() takes at most 1,000 keys. Fixed by the service, not a tuning knob.
  r2DeleteBatch: 1000,
  // ceiling: a multipart create or edit carries at most 3 photos at the byte cap plus a small JSON body, so a larger request is refused from its Content-Length before it is read. Revisit with the photo caps.
  photoRequestMaxBytes: PHOTOS_MAX * PHOTO_MAX_BYTES + 64 * 1024,
  // ceiling: one purge run handles at most this many posts, so its keys (3 each) stay under R2's 1,000-key batched delete and its ids (plus the type) under D1's 100 bound parameters. The rest go on the next daily run. Revisit if posts pile up faster than this a day.
  photoPurgeBatchPosts: 50,
  /** Lost and found: the field caps, the post lifetime, the cleanup window and the possible-match fan-out. */
  lostFound: {
    field: {
      titleMax: LOST_FOUND_TITLE_MAX_LENGTH,
      descriptionMax: LOST_FOUND_DESCRIPTION_MAX_LENGTH,
      placeMax: LOST_FOUND_PLACE_MAX_LENGTH,
      verificationMax: LOST_FOUND_VERIFICATION_MAX_LENGTH,
      keywordMax: LOST_FOUND_KEYWORD_MAX_LENGTH,
    },
    // ceiling: a lost or found item is claimed or given up within a month; the poster can renew once, so a post lives at most 60 days. The table's renewals check (0 to 1) must match maxRenewals. Revisit if students ask for longer.
    expiry: { lifetimeMs: 30 * DAY, maxRenewals: LOST_FOUND_MAX_RENEWALS },
    // ceiling: two weeks after a post expires or is resolved the row and its photos are deleted: long enough to look back at a resolved post, short enough that rows and R2 objects do not pile up. Revisit if students ask to keep them longer.
    purgeAfterMs: 14 * DAY,
    // ceiling: a lost item is usually reported the same week it goes missing, so only lost posts from the last two weeks are told about a new found post. Revisit if matches are missed.
    matchWindowMs: 14 * DAY,
    // ceiling: one found post notifies at most this many owners of lost posts in its category (one D1 batch, inside one request's subrequest budget). Owners past the cap are not told; the post is still in the feed. Revisit on a paid plan or when a fan-out moves to a queue.
    matchFanoutMax: 200,
    // ceiling: a phone list shows about this many rows; more arrive through the cursor. Revisit if the feed feels short.
    page: { defaultSize: 20, maxSize: 50 },
    // ceiling: a student posts a lost or found item a few times a day at most; this stops a loop from filling the feed. Revisit if honest students report hitting it.
    create: { limit: 5, windowMs: DAY },
    // ceiling: edits, resolves and renewals are a few taps per post; this stops a loop from churning rows and photo uploads. Revisit if students report hitting it.
    change: { limit: 30, windowMs: HOUR },
    // ceiling: the date of a post may be at most this many Asia/Dhaka days in the past, so a post cannot claim an item from years ago. Revisit if students report valid older dates refused.
    dateMaxAgeDays: LOST_FOUND_DATE_MAX_AGE_DAYS,
  },
  /** Program chat: message lifetime and size, page sizes and the send rate. */
  // ceiling: D1 free allows 100,000 row writes a day for the whole app, and a write counts the row plus each index. A message writes its row and 4 indexes (client id, room, age, status) plus the rate-limit upsert, about 6, and the nightly purge deletes the row and its 4 indexes again, about 5 more, so about 11 over its life: roughly 9,000 messages a day at the very most. A reaction is about 3 (row, its key index, rate-limit upsert) plus 2 at the purge. Revisit on a paid plan, or when chat nears half the allowance (about 4,500 messages a day).
  chat: {
    // ceiling: a message lasts a day from when it was sent, so a room stays about one day of talk and the table stays small. Reads filter on age; the nightly job deletes the rows, so one can be stored for up to about 48 hours. Defined in shared code because the open chat drops messages as they expire. Revisit if students ask for history.
    messageTtlMs: CHAT_MESSAGE_TTL_MS,
    // ceiling: a course room message lasts a week, long enough to reach a class that meets twice a week and short enough to keep the table and file storage small. Each message stores its own expiry, so the two kinds share one purge. Defined in shared code with the other lifetime. Revisit if students ask for longer history.
    courseTtlMs: COURSE_CHAT_TTL_MS,
    // ceiling: the mod room browser lists at most this many course rooms with a recent message; a term has a few hundred courses at most. Revisit if NSU grows well past that.
    browseCoursesMax: 500,
    // ceiling: a few sentences; a longer text is a post, not a chat line. Defined in shared code for the composer. Revisit if students hit it.
    messageMax: CHAT_MESSAGE_MAX_LENGTH,
    // ceiling: a reply quote is a glance at the original, not a copy of it. Revisit if quotes feel cut too short.
    quoteMax: CHAT_QUOTE_MAX_LENGTH,
    // ceiling: a phone screen shows about this many messages; older ones arrive through the cursor. Revisit if the room feels short.
    page: { defaultSize: 30, maxSize: CHAT_PAGE_MAX_SIZE },
    // ceiling: a fast conversation is a message every few seconds in bursts; this stops a loop from flooding a room. Revisit if students report hitting it.
    send: { limit: 10, windowMs: MINUTE },
    // ceiling: a tap-happy person swaps reactions a few times a second in bursts, and a reaction costs about 3 D1 writes, so a loop is stopped at 30 a minute. Revisit if students report hitting it.
    react: { limit: 30, windowMs: MINUTE },
    // ceiling: a mute is a cooling-off of a few hours or days, or open-ended for someone who keeps coming back; a mod can lift any of them early. Defined in shared code because the mute form lists them. Revisit if mods ask for other lengths.
    muteLengths: CHAT_MUTE_LENGTHS,
    // ceiling: a person may have the chat open on a phone, a laptop and a tab or two; the oldest socket is closed past this so one account cannot hold unlimited sockets. Revisit if students report being dropped.
    socketsPerUser: 5,
    // ceiling: the nightly purge is one DELETE ... WHERE id IN (SELECT ... LIMIT batchRows) per batch, so it takes no bound ids, and at most `maxBatches` of them per run: up to 5,000 rows a night, a bigger backlog finishes the next night. D1 allows 50 queries per Worker invocation on the free plan (1,000 paid, per Cloudflare's D1 limits page), and the other cron jobs share that invocation, so the run stays well under it. A busy day is about 9,000 messages at the very most (see above), so two nights clear the worst case. Revisit if chat grows past that or runs hit the cap often.
    purge: { batchRows: 1000, maxBatches: 5 },
    // ceiling: after a reconnect the open chat refetches the latest page, then walks back over older pages (50 messages each) until it has re-confirmed every row it holds, so a message removed while the socket was down never lingers. 10 pages is 500 messages, far more than a phone scrolls back through; rows older than that are dropped and load again from the cursor. Defined in shared code because the client does the walk. Revisit if rooms get busy enough that people routinely scroll back further.
    resyncMaxPages: CHAT_RESYNC_MAX_PAGES,
    // ceiling: generous, because every dropped connection reconnects (a deploy drops all of them at once); this only stops a loop hammering the upgrade route. Revisit if students report being refused.
    connect: { limit: 60, windowMs: MINUTE },
    /** Notifications for mentions and replies in course rooms. */
    mentions: {
      // ceiling: at most this many distinct @names of a message are looked up, in text order, so a message full of names costs one small indexed read, not a search of everyone. A name past it is just not notified. Revisit if students mention more than this many people in one line.
      lookupMax: 10,
      // ceiling: one message can notify at most this many people (the replied-to author first, then names in text order), after names that are not in the room, the sender and banned accounts are dropped, so a message cannot ring a whole class. There is no @everyone. Revisit if students need to reach more of a group at once.
      notifyMax: 5,
      // ceiling: a "Notifications off" row is kept for a year, far past the end of its term (about four months), then purged, so the table holds a person's switches for the rooms of recent terms only. Revisit if terms ever run longer than a year.
      switchKeepMs: 365 * DAY,
      // ceiling: a person flips a room's switch a few times at most; this only stops a loop. Revisit if students report hitting it.
      switchRate: { limit: 30, windowMs: HOUR },
      // ceiling: opening a room with an unread mention row makes one call to read it; this only stops a loop. Revisit if students report hitting it.
      readRate: { limit: 60, windowMs: HOUR },
    },
    /** Files, photos and voice notes in course rooms (private R2 bucket `RESOURCE_FILES`, keys under `chat/`). */
    files: {
      // ceiling: a handful of notes or photos with one message; more is an album, which a link serves better. Defined in shared code for the composer. Revisit if students hit it.
      perMessage: CHAT_FILES_PER_MESSAGE,
      // ceiling: uploads stream through the Worker (100 MB request limit); 25 MB fits slides and a short phone clip, and a message holds up to 5. Defined in shared code. Revisit with a presigned-URL upload if students need bigger files.
      maxBytes: CHAT_FILE_MAX_BYTES,
      // ceiling: 2 minutes at 32 kbps is about 0.5 MB, so 2 MB leaves room for a higher bitrate. Defined in shared code. Revisit if a browser records much larger.
      voiceMaxBytes: CHAT_VOICE_MAX_BYTES,
      // ceiling: a note shorter than a second is a mis-tap and longer than two minutes is a call. The length is display text from the recording browser; the byte cap is the real limit. Defined in shared code. Revisit if students ask for longer notes.
      voiceMinMs: CHAT_VOICE_MIN_MS,
      voiceMaxMs: CHAT_VOICE_MAX_MS,
      // ceiling: an upload is set up and sent in one sitting; an unfinished one is purged after this plus the margin below. Defined in shared code. Revisit if large uploads on slow phones run out of time.
      uploadWindowMs: CHAT_UPLOAD_WINDOW_MS,
      // ceiling: a send checks its files are inside their window and then attaches them in one D1 batch, so a send in flight finishes in seconds; an hour of margin means the purge never takes a file a send could still attach. Revisit if sends are ever slower than that.
      purgeMarginMs: HOUR,
      // ceiling: R2 bills past its free tier, so the byte caps are the spending limit: 100 MB per student a day and 2 GB across the app a day, kept 7 days, is at most about 16 GB stored (about $0.24 a month before the free tier). They count what is set up, voice notes and photos included, so an abandoned upload still counts. Materials uploads share the bucket under their own cap. Revisit with real usage.
      bytesPerUserPerDay: 100 * 1024 * 1024,
      bytesPerDay: 2 * 1024 * 1024 * 1024,
      // ceiling: a busy student sends a few files and voice notes an hour; this stops a loop. Revisit if students report hitting it.
      uploads: { limit: 30, windowMs: HOUR },
      // ceiling: opening a room loads every photo in it (up to a page of 50), and a photo then stays in the browser cache until its message expires; this stops a loop from running up R2 reads. Revisit if students report hitting it.
      downloads: { limit: 600, windowMs: HOUR },
      // ceiling: one purge run deletes at most this many files in at most `chat.purge.maxBatches` rounds, and R2's batched delete takes up to 1,000 keys. The rest go the next night. Revisit if files pile up faster than that.
      purgeBatch: 1000,
    },
  },
  // These are product and cost controls, not just UI hints: the API and cleanup job read the same
  // values, so students see the same file limits the server enforces and R2 storage can be bounded.
  /** Uploaded course files (private R2 bucket `RESOURCE_FILES`): sizes, caps and how long they are kept. */
  resourceFiles: {
    // ceiling: uploads stream through the Worker, whose request body limit is 100 MB on Free and Pro; 50 MB fits a lecture recording at phone quality. Defined in shared code so the form states it. Revisit with a presigned-URL upload if students need bigger files.
    maxBytes: RESOURCE_FILE_MAX_BYTES,
    // ceiling: a delivery is a handful of slides or notes; more is an archive, which is not allowed. Defined in shared code. Revisit if students report hitting it.
    perDelivery: RESOURCE_FILES_PER_DELIVERY,
    // ceiling: files are a hand-off, not storage: a week to download, then gone even if nobody did. The UI states it. Defined in shared code. Revisit if students miss files.
    keepMs: RESOURCE_FILE_KEEP_MS,
    // ceiling: a day after every recipient marked it received, so a failed save can still be retried. The UI states it. Defined in shared code. Revisit if students lose files after marking them received.
    receivedGraceMs: RESOURCE_FILE_RECEIVED_GRACE_MS,
    // ceiling: an upload is set up and sent in one sitting; an unfinished one is purged after this. Defined in shared code. Revisit if large uploads on slow phones run out of time.
    uploadWindowMs: RESOURCE_UPLOAD_WINDOW_MS,
    // ceiling: a mod gets a day to reverse a removal before the removed content's files are purged. Revisit if reversals arrive later than that.
    removedGraceMs: DAY,
    // ceiling: an honest student uploads a few deliveries a day; this stops a loop. Revisit if students report hitting it.
    uploadsPerUser: { limit: 30, windowMs: HOUR },
    // ceiling: R2 bills past its free tier, so these byte caps are the spending limit: 500 MB per student a day and 10 GB across the app a day keep a month well inside 10 GB-month of storage with week-long retention. Revisit with real usage and the R2 prices in the plan.
    bytesPerUserPerDay: 500 * 1024 * 1024,
    bytesPerDay: 10 * 1024 * 1024 * 1024,
    // ceiling: R2 deletes at most 1,000 keys per call; the purge takes one batch per run and the rest the next night. Revisit if the backlog grows.
    purgeBatch: 1000,
    // ceiling: downloads are a few per delivery; this stops a loop from running up R2 reads. Revisit if students report hitting it.
    downloadsPerUser: { limit: 200, windowMs: HOUR },
  },
  // Direct-share limits protect inboxes and keep D1 fan-out predictable when a student selects a group.
  /** Direct shares to named students or a batch. */
  resourceShares: {
    // ceiling: one share reaches a study group or a section, not the university. Defined in shared code. Revisit if class reps need more.
    recipientsMax: RESOURCE_SHARE_RECIPIENTS_MAX,
    // ceiling: an honest student shares a few things a day; this stops a loop from flooding inboxes. Revisit if students report hitting it.
    create: { limit: 10, windowMs: DAY },
    // ceiling: total recipients a day across all of one student's shares, so ten shares to a hundred each is the most one account can reach. Revisit with create.
    recipientsPerDay: 500,
    // ceiling: the share history stays three months (like a fulfilled request); its files are gone after a week. Defined in shared code. Revisit if students want longer.
    keepMs: RESOURCE_SHARE_KEEP_MS,
    // ceiling: receipts and withdrawals are a few taps; this stops a loop. Revisit if students report hitting it.
    actions: { limit: 120, windowMs: HOUR },
    // ceiling: a phone screen shows about this many rows; more arrive through the cursor. Revisit if the list feels short.
    page: { defaultSize: 20, maxSize: 50 },
  },
  /** Finding students to share with: by username prefix only. */
  // ceiling: two characters keep the prefix scan on the username index small; ten results fit a phone list without scrolling. Defined in shared code. Revisit if students cannot find classmates.
  studentSearch: {
    minLength: RESOURCE_STUDENT_SEARCH_MIN_LENGTH,
    maxLength: RESOURCE_STUDENT_SEARCH_MAX_LENGTH,
    results: 10,
    rate: { limit: 120, windowMs: HOUR },
  },
  /** The screening pipeline: what the rules accept and how long the model step may take. */
  screen: {
    // ceiling: the longest screened field (a description or note) is a few paragraphs; a wall of text is spam. Per-post-type schemas set tighter caps. Revisit if honest posts are rejected for length.
    textMaxLength: 2000,
    // ceiling: matches the 3-photo cap on lost-and-found and marketplace posts. Revisit with that cap.
    imagesMax: PHOTOS_MAX,
    // ceiling: the browser re-encodes to WebP at quality 0.8 with a 1600px longest side, which lands well under this. The Worker never converts images. Revisit if honest photos are rejected.
    imageMaxBytes: PHOTO_MAX_BYTES,
    // ceiling: the browser resizes the longest side to this before encoding. Revisit with the client encoder.
    imageMaxSidePx: PHOTO_MAX_SIDE_PX,
    // ceiling: a post waits on this call, so a slow model must not hold the request open. A timeout means pending_review. Revisit once Clef latency is measured.
    modelTimeoutMs: 8 * SECOND,
    // ceiling: keeps a day of model calls inside the free Workers AI allowance (the window is the UTC day, which is when Cloudflare resets it). Over this, posts wait for a moderator. Revisit with real traffic.
    modelDailyCap: 2000,
    modelCapWindowMs: DAY,
    // ceiling: the audit row keeps enough text for a mod to see what was judged, not a whole essay. Revisit if mods need more.
    snapshotMaxLength: 1000,
    // ceiling: a student ID typed in groups ("22 1 2345 0 42") spans at most this many digit groups, and a card at most five. Bounds the scan so a long run of numbers stays cheap. Revisit if people split IDs further.
    digitGroupsMax: 6,
  },
  /** "Ask a moderator to look": an author sends a rejected post to the queue. */
  // ceiling: an honest author appeals the odd post; this stops a loop from flooding the queue. Revisit if mods say honest authors are blocked.
  appeal: { limit: 5, windowMs: HOUR },
  /** Probing: someone resubmitting a post until the screen lets it through. */
  probing: {
    // ceiling: three rejections in an hour is more than an honest mistake or two. Revisit if mods see honest students flagged.
    rejections: 3,
    windowMs: HOUR,
    // ceiling: long enough to stop a retry loop, short enough not to punish a real mistake. Revisit if probing continues after the cooldown.
    cooldownMs: HOUR,
  },
} as const;
export const rideLimits = {
  // ceiling: an "I want a ride now" request with no taker stops showing to drivers after this. Revisit if students say requests vanish too fast.
  nowRequestTtlMs: 45 * MINUTE,
  // ceiling: a scheduled request stays open this long past its pickup time before expiring.
  scheduledGraceMs: 30 * MINUTE,
  // ceiling: a driver can carry this many shared-ride passengers at once. Bike and car rides are one at a time.
  sharedPassengerCap: 3,
  // ceiling: an offer must depart at least this far ahead of "now" to be listed (small slack for clock drift).
  offerPastSlackMs: 5 * MINUTE,
  // ceiling: the trip chat returns at most this many messages per poll. Revisit if trips get chattier.
  chatPageSize: 200,
  // ceiling: feeds return at most this many rows. Revisit with real traffic (D1 row-read limit).
  feedSize: 50,
  // ceiling: a driver/passenger sees recent trips only, so the history query stays small.
  tripHistorySize: 10,
  // ceiling: a completed or cancelled trip stays on screen this long so both sides see the outcome. Revisit if people miss the result.
  finishedTripVisibleMs: 10 * MINUTE,
  // ceiling: time window for both sides to confirm an Auto-Pilot match before auto-cancelling.
  autoConfirmWindowMs: 1 * MINUTE,
  // ceiling: timeout for Gemini Auto-Pilot command parsing requests.
  aiTimeoutMs: 15_000,
  // ceiling: lookahead horizon for Auto-Pilot rules without an explicit time window.
  autoNoWindowHorizonMs: 24 * HOUR,
  // ceiling: max live bids an Auto-Pilot sweep can place per cycle.
  autoMaxLiveBids: 5,
  // ceiling: max concurrent active Auto-Pilot rules per driver.
  autoMaxActiveRules: 5,
  // ceiling: max Auto-Pilot AI preview/parse calls per user per hour.
  autoPreviewPerHour: 30,
  // ceiling: max trip chat messages per user per minute.
  chatPerMinute: 30,
} as const;
