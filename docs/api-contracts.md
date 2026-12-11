# API contracts

The agreed endpoint list. Request and response **shapes live only in `src/shared/schemas/`** (named in the Schema column); this file never repeats them. Everything is served by one Worker under `/api`, same origin as the app, JSON in and out, session cookie for auth.

Auth column: `public` (no session), `user` (any signed-in user), `mod`, `admin`. Every list endpoint is paginated (`pageQuery` → `page(item)` in `common.ts`).

Rules that apply to every endpoint:

- Rate limits and caps are checked on the server before the action (`rateLimit()`), values from `src/server/limits.ts`.
- Every user-written post calls `screen()` on create **and** edit.
- Feeds never contain contact details or student IDs. Contacts come only from `GET /api/<type>/:id/contact`.
- Errors return `apiError` with a suitable status code.

## Health

| Method | Path          | Auth   | Schema                         |
| ------ | ------------- | ------ | ------------------------------ |
| GET    | `/api/health` | public | `health.ts` → `healthResponse` |

## Auth

| Method | Path                        | Auth   | Schema                                                                                          |
| ------ | --------------------------- | ------ | ----------------------------------------------------------------------------------------------- |
| POST   | `/api/auth/signup`          | public | `auth.ts` → `signupRequest` → `me`                                                              |
| POST   | `/api/auth/login`           | public | `auth.ts` → `loginRequest` → `me` (a banned account answers 403 `accountBannedResponse`, below) |
| POST   | `/api/auth/logout`          | user   | –                                                                                               |
| POST   | `/api/auth/change-password` | user   | `auth.ts` → `changePasswordRequest`                                                             |
| GET    | `/api/auth/me`              | user   | `auth.ts` → `me`                                                                                |

`me` carries `programCode`: the two-digit program code of the user's own chat room (from the student ID), or `null` for an account without one (the seeded admin). It is the code only, never the student ID. The client uses it to tell whether the chat on screen is the user's own room.

A banned account that gives the right password gets 403 `{ error: "account_banned", message: "This account is suspended.", reason: string \| null, contact: string \| null }` (`auth.ts` → `accountBannedResponse`, used by the server and the login screen). `reason` is the mod's ban reason (stored in `users.ban_reason`, cleared on unban) and `contact` is the Worker var `ADMIN_CONTACT_EMAIL` (null when empty or unset). The check runs after the password check, so a wrong password gets the usual 401 `invalid_credentials` and never the reason.

## Courses, attempts and student courses

| Method | Path                       | Auth | Schema                                                                                                                                               |
| ------ | -------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/courses/map`         | user | `courses.ts` → `courseMap` (empty state: `curriculum: null`)                                                                                         |
| POST   | `/api/courses/import`      | mod  | `courses.ts` → `curriculumImportEnvelope` (rows checked one by one) → `importResult`                                                                 |
| GET    | `/api/attempts`            | user | `attempts.ts` → `attempt[]` (own only)                                                                                                               |
| POST   | `/api/attempts`            | user | `attempts.ts` → `attemptInput` → `attempt`                                                                                                           |
| GET    | `/api/attempts/summary`    | user | CGPA, earned and remaining credits by category (own only)                                                                                            |
| GET    | `/api/attempts/target`     | user | `attempts.ts` → `targetCgpaResponse`: the planner's saved target (own only), or null                                                                 |
| PUT    | `/api/attempts/target`     | user | `targetCgpaInput` → `targetCgpaResponse`. 0.01 to 4.00; 409 `target_not_above_current` when not above the CGPA; rate-limited (`limits.targetWrites`) |
| PATCH  | `/api/attempts/:id`        | user | `attempts.ts` → `attemptUpdate` → `attempt`                                                                                                          |
| DELETE | `/api/attempts/:id`        | user | –                                                                                                                                                    |
| GET    | `/api/student-courses`     | user | `courses.ts` → `studentCourse[]` (own only)                                                                                                          |
| POST   | `/api/student-courses`     | user | `courses.ts` → `studentCourseInput` → `studentCourse`                                                                                                |
| PATCH  | `/api/student-courses/:id` | user | `courses.ts` → `studentCourseUpdate` → `studentCourse` (code is fixed once added)                                                                    |
| DELETE | `/api/student-courses/:id` | user | – (also deletes the course's attempts)                                                                                                               |

Attempts and student courses are readable by their owner only, never by mods or admins (enforced in the repo layer); another user's student course id is a 404. An attempt's course code must be in the user's curriculum (a slot code or an alternative) or one of their student courses (400 `unknown_course`). A student course code must not clash with the curriculum or their other courses (409 `code_taken`), its category must be one of the curriculum's categories (400 `unknown_category`), and adding past `limits.studentCoursesMax` is a 409 `student_course_limit`. The import keeps valid rows and lists the rest in `rejected`; a file with no valid row is a 422 and changes nothing. **An import of a program and version that already exist replaces every course of that version, including changes made in the mod Courses screen** (added, edited and hidden courses are all reset; the course ids change).

`courseMap` slots carry `chosenCode`: the slot code or alternative the student has an attempt on (a passing attempt first, then the better grade, then the most recent), or `null` while none is taken. The client prints the choice label from it with `slotLabel()` (`src/shared/slotChoice.ts`). A hidden course (see below) is left out of the map, of "Unlocked next", of the totals and of the codes an attempt may name, unless the student already has an attempt on the slot's code or one of its alternatives; then the slot stays in all of those and the grades count as before. The map is built per request and never cached.

### Course management (mods)

| Method | Path                             | Auth | Schema                                                                |
| ------ | -------------------------------- | ---- | --------------------------------------------------------------------- |
| GET    | `/api/mod/curricula`             | mod  | `modCourses.ts` → `modCurriculum[]` (program, version, `courseCount`) |
| GET    | `/api/mod/curricula/:id/courses` | mod  | `modCourse[]`: every slot in curriculum order, hidden ones included   |
| POST   | `/api/mod/curricula/:id/courses` | mod  | `courseInput` → `modCourse` (201); added at the end of the curriculum |
| PATCH  | `/api/mod/courses/:id`           | mod  | `coursePatch` (any of the input fields) → `modCourse`                 |
| POST   | `/api/mod/courses/:id/hide`      | mod  | `courseHideRequest` (`reason`) → `modCourse`                          |
| POST   | `/api/mod/courses/:id/unhide`    | mod  | `courseHideRequest` (`reason`) → `modCourse`                          |

`courseInput`: `kind` (`course` or `elective`), `code` (capitalised; a course code like `CSE115` or `CSE115L`, an elective code like `ELECT1`), `title`, `credits` (halves, 0 to 24), `category` (an existing one or a new name), `nonCredit`, `semester` (0 to 20 or null), `alternatives` (`{ code, title }[]`, none for an elective, no repeats) and `prereq`. `prereq` is **text** in requests, for example `CSE215 and (MAT120 or MAT125)` or `60 credits completed`; empty means none. The shared parser (`src/shared/prereqText.ts`) turns it into a `PrereqRule`, so a typo is a 400 `invalid_request` with the parser's message. Responses carry the rule as JSON (`prereq: PrereqRule | null`). `and` binds tighter than `or`; brackets group.

Refusals: a code already used by another slot, as its code or as an alternative, is `409 code_taken`. A prerequisite naming a code that is not a course (or alternative) of the curriculum is `400 prereq_unknown` with `codes`. An edit that removes a code another slot's prerequisite needs is `409 code_referenced`. Hide and unhide need a `reason`; `409 already_hidden` / `not_hidden` when the slot is already in that state. Shared alternatives between slots ("choose any three") are allowed, so alternatives are not compared across slots. Every write logs an audit row (`course_add`, `course_edit`, `course_hide`, `course_unhide`) with a before-snapshot of the changed columns. An admin can reverse an edit, hide or unhide (not an add); it is `409 value_in_use` if the old code was taken since or the old values would strand another prerequisite.

## Routine

| Method | Path               | Auth | Schema                                                                  |
| ------ | ------------------ | ---- | ----------------------------------------------------------------------- |
| GET    | `/api/routine`     | user | `routine.ts` → `routineTermQuery` (`?year=&season=`) → `routineEntry[]` |
| POST   | `/api/routine`     | user | `routine.ts` → `routineInput` → `routineEntry` (201)                    |
| PATCH  | `/api/routine/:id` | user | `routine.ts` → `routineUpdate` → `routineEntry`                         |
| DELETE | `/api/routine/:id` | user | –                                                                       |
| DELETE | `/api/routine`     | user | `routineTermQuery` → `{ deleted }`: clears the whole term               |

Owner only: every user, mods and admins included, manages only their own routine; no route reads another user's, and another user's entry id is a 404. The term is `year` and `season` together, or neither for the current term (Asia/Dhaka). Times are `"HH:MM"` in Asia/Dhaka, days are NSU day letters (`S M T W R F A`, Sunday first, defined in `src/shared/routine.ts`). The end must be after the start (400). The course code must be in the user's curriculum or their student courses (400 `unknown_course`). Adding past `limits.routineEntriesMax` in a term is a 409 `routine_limit`; writes are rate-limited by `limits.routineWrites`. Overlaps are never refused: the client warns with `overlaps()` / `overlapsWith()`. The routine is never screened, sent to a model or used in a notification.

## Inbox

| Method | Path                      | Auth | Schema                            |
| ------ | ------------------------- | ---- | --------------------------------- |
| GET    | `/api/inbox`              | user | `inbox.ts` → `page(notification)` |
| GET    | `/api/inbox/unread-count` | user | `inbox.ts` → `unreadCount`        |
| POST   | `/api/inbox/:id/read`     | user | –                                 |
| POST   | `/api/inbox/read-all`     | user | –                                 |

`unreadCount` is `{ count, chatLatestId }`. `chatLatestId` is the id of the newest visible chat message in the user's own program room that someone else wrote (published, not deleted, under 24 hours old), or `null` without a room or a message. It rides on the existing poll so the chat's unread dot costs no extra request. The client compares it with the last id it saw in this browser; the server keeps no read state. For a mod or admin it is their own program's room only.

## Push

Web push is best effort and per device; the inbox stays the source of truth. A push carries only a title, body and a link to `/inbox`, built on the server from the notification type (`src/shared/notificationCopy.ts`), never payload text or anyone's identity. Push is off (the key endpoint answers `null`) until `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` are set.

| Method | Path                    | Auth  | Schema                                                                                                                |
| ------ | ----------------------- | ----- | --------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/push/public-key`  | user  | `push.ts` → `pushPublicKey` (`key: null` while push is not configured)                                                |
| POST   | `/api/push/subscribe`   | user  | `push.ts` → `pushSubscriptionInput` (rate-limited)                                                                    |
| POST   | `/api/push/unsubscribe` | user  | `push.ts` → `pushUnsubscribeInput` (own row only, idempotent)                                                         |
| POST   | `/api/push/test`        | admin | `push.ts` → `pushOk` (to the caller only; rate-limited, audited; 409 `push_not_configured` without the VAPID secrets) |

An endpoint must be on a known push service host (400 `unknown_push_service`). Subscribing an endpoint that already exists moves it to the caller (same device, new login). A user holds at most `limits.pushSubscriptionsMax` devices: past it, subscribing a new one is a 409 `push_subscription_limit` (nothing is dropped; the user switches another device off first). A send the push service answers with 404 or 410 deletes that subscription. Logging out removes the device's subscription (the client unsubscribes before it calls logout).

## Reports and moderation

Schemas are in `moderation.ts`. Mod routes need the mod role (admins pass too); admin routes need the admin role. Every action takes a `reason` (3 to 300 characters) and writes an audit row with a before-snapshot.

| Method | Path                                | Auth  | Schema / note                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------ | ----------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/reports`                      | user  | `reportRequest` → `reportCreated`. Rate-limited (`limits.reportCreate`); 404 unknown target, 400 own target, 409 `already_reported` (one open report per reporter per target). When the report makes 3 different users with open reports on a moderated post, the post is hidden at once (`autoHideIfReported()`: `pending_review`, audit row `auto_hide_post` by `system`, author notified with `post_hidden`)                                                               |
| GET    | `/api/mod/users`                    | mod   | `modUsersQuery` (`q` = username prefix, cursor) → `modUserPage`. Handle and state only: no student ID, email or name                                                                                                                                                                                                                                                                                                                                                          |
| POST   | `/api/mod/users/:id/ban`            | mod   | `reasonBody`. Deletes the user's sessions and stores the reason as `ban_reason`, which the user sees at login. 409 if already banned                                                                                                                                                                                                                                                                                                                                          |
| POST   | `/api/mod/users/:id/unban`          | mod   | `reasonBody`. Clears `ban_reason`. 409 if not banned                                                                                                                                                                                                                                                                                                                                                                                                                          |
| POST   | `/api/mod/users/:id/mute`           | mod   | `chatMuteRequest` (`length`: `1h`, `6h`, `12h`, `1d`, `1w` or `indefinite`; `reason`). Mutes the user in chat, in every room, and nothing else: they can read and report but not send or react. Replaces a mute in force. Audit row `mute` (the length is in the reason). Not reversible by an admin (unmute instead). No inbox row, no push. Closes the user's chat sockets so their chat resyncs and flips at once. Same who-may-act rule as a ban (403 `forbidden_target`) |
| POST   | `/api/mod/users/:id/unmute`         | mod   | `reasonBody`. Lifts the mute and writes an `unmute` row. 409 `not_muted` (a mute that has run out counts as none). Closes the user's chat sockets                                                                                                                                                                                                                                                                                                                             |
| GET    | `/api/mod/chat/messages/:id/author` | mod   | `modUser` for the author of a chat message (with `mute`). Chat messages carry no user id, so the message actions use this to mute or unmute. 404 for an unknown message                                                                                                                                                                                                                                                                                                       |
| POST   | `/api/mod/chat/messages/:id/remove` | mod   | `reasonBody`. Removes a chat message from its room: a soft delete (audited, reversible by an admin) that closes its open reports and tells the author (`content_removed`, kind `chat_message`), then broadcasts `removed`. 404, 409 `already_removed`                                                                                                                                                                                                                         |
| POST   | `/api/mod/users/:id/reset-password` | mod   | `reasonBody` → `temporaryPassword` (shown once, `no-store`). Sets `must_change_password`, deletes sessions                                                                                                                                                                                                                                                                                                                                                                    |
| GET    | `/api/mod/id-conflict?key=`         | mod   | `idConflictQuery` → `idConflictResult`. The only response with a student ID; a hit is logged (`id_lookup`)                                                                                                                                                                                                                                                                                                                                                                    |
| POST   | `/api/mod/id-conflict/release`      | mod   | `releaseKeyRequest`. Bans the holder and replaces the key with `released:<id>` so its owner can sign up                                                                                                                                                                                                                                                                                                                                                                       |
| POST   | `/api/mod/users/:id/clear-probing`  | mod   | `reasonBody`. Clears the probing flag and any running cooldown, and restarts the rejection count. Reversible by an admin. 409 `not_flagged`                                                                                                                                                                                                                                                                                                                                   |
| GET    | `/api/mod/queue`                    | mod   | `pageQuery` → `modQueuePage`. Held posts (`pending_review`: hidden after reports from 3 different users, a mod-requested second look, or the test-only force-review switch) then open reports in one list, oldest first within each; a hidden post carries its first reports; `total` is the whole queue. 400 on a cursor that is not from this list                                                                                                                          |
| POST   | `/api/mod/posts/:type/:id/approve`  | mod   | `approvePostRequest` (reason optional). Republishes a held post, resolves its open reports, audits it and notifies the author (`post_approved`). 404 unknown post type, 409 `not_held`                                                                                                                                                                                                                                                                                        |
| POST   | `/api/mod/posts/:type/:id/reject`   | mod   | `rejectPostRequest` (`reason` for the audit log, `category` for the author). Rejects a held post, audits it and notifies the author (`post_rejected`, with the category). 404, 409 `not_held`                                                                                                                                                                                                                                                                                 |
| GET    | `/api/mod/reports`                  | mod   | `modReportsQuery` (`status`, default `open`; open runs oldest first) → `modReportPage`                                                                                                                                                                                                                                                                                                                                                                                        |
| POST   | `/api/mod/reports/:id/remove`       | mod   | `reasonBody`. Soft-deletes the reported post (a request, a link or a lost-and-found post; `softDelete()`, audited, reversible by an admin) and closes every open report on it as handled (one `resolve_report` row each). 404 unknown report, 409 `already_resolved`, `not_removable` (a user report) or `already_removed`                                                                                                                                                    |
| POST   | `/api/mod/reports/:id/resolve`      | mod   | `resolveReportRequest` (`resolved` or `dismissed`). 409 if already closed                                                                                                                                                                                                                                                                                                                                                                                                     |
| POST   | `/api/admin/users/:id/role`         | admin | `roleChangeRequest`: student to mod or mod to student                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GET    | `/api/admin/audit`                  | admin | `auditQuery` (filters: `actor`, `targetType`, `targetId`) → `auditPage`. Never returns the snapshot                                                                                                                                                                                                                                                                                                                                                                           |
| POST   | `/api/admin/audit/:id/reverse`      | admin | `reasonBody` → `reverseResult`                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Who may be acted on (`src/shared/modPolicy.ts`, enforced on the server, mirrored on the screens): nobody acts on themselves or on an admin; a mod acts on students only; an admin acts on students and mods (403 `forbidden_target`).

Reversal rules (`src/server/reverse.ts`): ban, unban, role change, key release and soft delete put the snapshot back and log a `reverse` row. A password reset, a report resolution, an ID lookup and a reversal are not reversible (409 `not_reversible` / `is_reversal`); a row is reversed once (409 `already_reversed`); a released key someone has taken since is 409 `key_in_use`; a user who is an admin now is 403 `target_protected`. A faculty edit, hide or unhide can be reversed too (adding faculty cannot; hide the row instead); if the old initials or name were taken since, it is 409 `value_in_use`. A course edit, hide or unhide can be reversed in the same way (adding a course cannot; hide it instead).

## Post kit patterns

Every user-posted type (lost and found, marketplace, later rides) mounts these two endpoints from `src/server/features/postKit/routes.ts` and reports through `POST /api/reports`. Contacts use the shared `contactsInput` schema (`common.ts`): at least one is required, and each filled value is normalized on save by `src/shared/contact.ts` (forgiving on input, strict when stored): a phone to `+8801XXXXXXXXX` (from `017…`, `8801…`, `+8801…` or `008801…`, with spaces, dashes or brackets), a WhatsApp number or link to `https://wa.me/<digits>`, and a Messenger or Facebook link or plain username to `https://m.me/<name>` (a numeric-id profile keeps its Facebook link). A value that cannot be read as that kind is a field error.

| Method | Path                      | Auth | Note                                                                                                                                                                                                                                                                                                       |
| ------ | ------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/<type>/:id/contact` | user | `contactRevealHandlers(table)` → `contacts` (only the filled kinds). Rate-limited per user (`limits.contactReveal`, 429 + `Retry-After`). 404 for a missing, deleted or not-visible post (`visibleTo()`), so a hidden post is not revealed. Contacts are never in a feed                                   |
| DELETE | `/api/<type>/:id`         | user | `authorDeleteHandlers(targetType)` → `{ ok: true }`. Author only, through `softDelete()` with reason `author` (audited, gone for everyone at once, author not notified). 404 for anyone else, a missing post or one already deleted. An admin cannot reverse it (`reverse()` answers 409 `not_reversible`) |

Cleanup: a type's cron job purges with `purgeDue()` / `purgeRule()` (`src/server/repos/postKit.ts`): its own window has passed (for an author delete, `authorDeletedBefore(table, now - limits.authorDeletePurgeMs)`) and the post has no open report. Feeds filter expired rows with `notExpired()`; `expiresAtFor()` and `renewExpiry()` (`src/server/postExpiry.ts`) set and renew `expires_at` from the type's rule.

## Resources

Requests and links are user-written posts: each goes through `submitPost()` and `screen()`. A link must pass `parseResourceUrl()` in `src/shared/resourceUrl.ts` (a public `https` site, no shortener). Reports use `POST /api/reports` with the target types `resource_request` and `resource_submission`. Only the requester ever receives a link address.

| Method | Path                                      | Auth | Schema / note                                                                                                                                                                           |
| ------ | ----------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/resources/requests`                 | user | `resourceRequestInput` → `resourceRequest`. Course, faculty or both. Rate-limited per day; 409 `too_many_open`; 429 for a new account or the probing cooldown                           |
| GET    | `/api/resources/requests/mine`            | user | `pageQuery` → page of `resourceRequest` with the links sent to each (`resourceSubmissionForRequester`: link, sender username, same-faculty flag)                                        |
| GET    | `/api/resources/requests/helpable`        | user | `helpableResourceRequestList`. Open requests the student can help with; no requester and no link; same faculty first; at most `limits.resourceHelpableMax`                              |
| GET    | `/api/resources/requests/:id`             | user | `resourceRequestDetail`: the request and the caller's own links to it. 404 when unknown, removed or not visible, and for anyone but the requester when it is held, expired or fulfilled |
| POST   | `/api/resources/requests/:id/submissions` | user | `resourceSubmissionInput` (`url`, `note`). 400 `own_request`, 409 `closed`, 409 `too_many_links`; rate-limited per hour; 429 for a new account                                          |
| POST   | `/api/resources/submissions/:id/accept`   | user | Requester only (404 otherwise). One guarded update; fulfils the request and tells the uploader                                                                                          |
| POST   | `/api/resources/submissions/:id/reject`   | user | Requester only (404 otherwise). Marks the link turned down; the uploader is not told                                                                                                    |

There is no route to edit or delete a request or a link. Expired and old fulfilled requests are hard-deleted by the daily cron (`src/server/cron.ts`).

## Rides, lost and found, marketplace

The three post types share one pattern (the post kit). `<type>` is `rides`, `lostfound` or `market`.

| Method | Path                       | Auth | Schema                                      |
| ------ | -------------------------- | ---- | ------------------------------------------- |
| GET    | `/api/<type>`              | user | feed query → `page(<summary>)`, no contacts |
| GET    | `/api/<type>/mine`         | user | own posts, any status                       |
| GET    | `/api/<type>/:id`          | user | `<summary>` (subject to `visibleTo(user)`)  |
| POST   | `/api/<type>`              | user | `<input>`                                   |
| PATCH  | `/api/<type>/:id`          | user | `<input>`                                   |
| POST   | `/api/<type>/:id/renew`    | user | –                                           |
| POST   | `/api/<type>/:id/resubmit` | user | "Ask a moderator to look"                   |
| GET    | `/api/<type>/:id/contact`  | user | `common.ts` → `contacts`, rate-limited      |

Type-specific:

| Method | Path                         | Auth | Schema / note                     |
| ------ | ---------------------------- | ---- | --------------------------------- |
| PATCH  | `/api/rides/:id/seats`       | user | single `UPDATE`, auto `full` at 0 |
| POST   | `/api/lostfound/:id/resolve` | user | –                                 |
| POST   | `/api/market/:id/sold`       | user | –                                 |

Schemas: `rides.ts` (`rideInput`, `rideFeedQuery`, `rideSummary`), `lostFound.ts` (`lostFoundInput`, `lostFoundSummary`), `marketplace.ts` (`listingInput`, `listingSummary`).

### Lost and found (`/api/lostfound`)

Implemented in `src/server/features/lostfound/routes.ts`; SQL in `src/server/repos/lostFound.ts`. Every route needs a login. Target type for reports, removals, photos and the mod queue: `lost_found`. Create and edit are `multipart/form-data` (the photos contract below): field `data` is `lostFoundInput` as JSON, field `photos` is repeated (an edit may send kept keys). Dates are the Asia/Dhaka calendar day as `YYYY-MM-DD` (the UI shows day-month-year); instants are epoch ms.

| Method | Path                          | Schema / note                                                                                                                                                                                                                                                                                                                                             |
| ------ | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/lostfound`              | `lostFoundFeedQuery` (`type`, `category`, `place` text, `date`, `q` keyword, `cursor`, `limit`) → `lostFoundFeedPage`. Newest first; only published, open, unexpired, undeleted posts (`visibleTo()`); `cover` is the first photo. No contacts, no verification detail                                                                                    |
| GET    | `/api/lostfound/mine`         | `pageQuery` → `lostFoundMinePage`: the caller's own posts, any status, with `status`, `reviewCategory`, `appealed`, `renewals` and their `verificationDetail`                                                                                                                                                                                             |
| POST   | `/api/lostfound`              | multipart, `lostFoundInput` + up to 3 photos. `place` is free text; the form offers quick picks from `src/shared/places.ts` → 201 `lostFoundDetail`. Rate-limited per day (`limits.lostFound.create`); 400 `invalid_date` (future, or older than `limits.lostFound.dateMaxAgeDays`); 429 for a new account, the probing cooldown or the photo upload caps |
| GET    | `/api/lostfound/:id`          | `lostFoundDetail` with photos. 404 when missing, deleted, not visible, or (for anyone but its poster and mods) resolved or expired. `verificationDetail`, `contacts` (to prefill the edit form; no one else ever gets contacts here), `status`, `reviewCategory` and `renewals` appear only for the poster                                                |
| PATCH  | `/api/lostfound/:id`          | multipart like create → `lostFoundDetail`. Poster only (404 otherwise); the type cannot change (400 `type_locked`); 409 `closed` once resolved or expired. Screened again when a screened field, the category or the photos change; a change that needs no screening saves contacts and date only                                                         |
| POST   | `/api/lostfound/:id/resolve`  | Poster only. Hides the post from everyone else at once; 409 `not_open` if already closed                                                                                                                                                                                                                                                                  |
| POST   | `/api/lostfound/:id/renew`    | Poster only. Adds `limits.lostFound.expiry.lifetimeMs` (30 days), once (`renewExpiry()`); 409 `renewal_limit` or `expired` → `{ ok, expiresAt, renewals }`                                                                                                                                                                                                |
| POST   | `/api/lostfound/:id/resubmit` | "Ask a moderator to look": `askModerator()` for the poster's own rejected post. 404, 409 `not_rejected`, 429                                                                                                                                                                                                                                              |
| GET    | `/api/lostfound/:id/contact`  | Post kit `contactRevealHandlers`. Also 404 for a resolved or expired post (poster and mods excepted)                                                                                                                                                                                                                                                      |
| DELETE | `/api/lostfound/:id`          | Post kit `authorDeleteHandlers("lost_found")`                                                                                                                                                                                                                                                                                                             |

Rules: a post that passes the screen rules is published at once, photos and the "ID or card" category included (the form asks the poster to cover the ID or card number; the rules still reject a visible number). `GET /api/photos/:key` follows the post: a held post's photos are for its poster and mods, and a resolved or expired post's photos are for its poster and mods too. The verification detail (found posts only) is screened with the other text but is never returned to anyone except its poster, and the mod queue does not show it. A found post that is published (at once, after an edit, or when a mod approves it) sends `lost_found_possible_match` (`{ postId }`, once per post) to the owners of open, published, unexpired lost posts in the same category created in the last `limits.lostFound.matchWindowMs` (14 days), excluding the poster, at most `limits.lostFound.matchFanoutMax`. Cleanup (`purgeLostFound` in `src/server/cron.ts`): posts and their photos are hard-deleted 14 days after expiry or resolution, and author-deleted posts after `limits.authorDeletePurgeMs`, never while a report on the post is open. `CronJob.run(db, now, env?)` now receives the `POST_PHOTOS` bucket for jobs that purge photos.

## Chat

Program chat, mounted at `/api/chat`. Schemas are in `chat.ts`. Target type for reports, removals and the mod queue: `chat_message`. Every route needs a login. A student's room always comes from their own student ID (the program code, two digits), and the `program` query is read for mods and admins only. A user with no program and no valid `program` gets 400 `no_room`. Flows are in [`chat-flow.md`](chat-flow.md).

| Method | Path                              | Auth | Schema / note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------ | --------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/chat/rooms`                 | mod  | `chatRooms`: every program as `{ programCode, programName }`, for the room picker                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| GET    | `/api/chat/messages`              | user | `pageQuery` + `chatRoomQuery` (`program`) → `chatPage`: `{ programCode, programName, muted, items, nextCursor }`. Newest first, up to `limits.chat.page` (default 30, max 50), only published, undeleted messages under 24 hours old. `nextCursor` is the id of the oldest item. `muted` is `{ until, reason }` while the caller is muted, else `null`, so a resync also carries the mute. 400 `invalid_request` for a bad cursor                                                                                               |
| POST   | `/api/chat/messages`              | user | `chatRoomQuery`, `chatSendInput` (`body` 1 to 500, `clientId` a UUID, optional `replyToId`) → 201 `chatSendResult` `{ status: "published", message }`, or 202 `{ status: "pending_review" }`. 422 `chatRefused` (`message_refused`, the category sentence or link problem), 403 `chatMuted` (`muted`, `until`, `reason`), 429 `cooldown` (probing, with `Retry-After`) or `rate_limited` (10 a minute), 400 `reply_unavailable` or `no_room`. A repeat of a stored `clientId` returns the earlier result and broadcasts nothing |
| DELETE | `/api/chat/messages/:id`          | user | Post kit `authorDeleteHandlers("chat_message")` → `{ ok: true }`. Author only (404 otherwise), soft delete with reason `author`, then broadcasts `removed`                                                                                                                                                                                                                                                                                                                                                                      |
| PUT    | `/api/chat/messages/:id/reaction` | user | `chatReactInput` (`reaction`: `like`, `love`, `haha`, `wow`, `sad` or `angry`, or `null` to clear) → `chatReactResult` `{ reactions, myReaction }`. The wanted end state, so a retry cannot flip it. One reaction per user per message. 403 `muted`, 429 (30 a minute), 404 for a message that is gone, expired, held or in a room the caller cannot open. Broadcasts `reactions` only when something changed                                                                                                                   |
| GET    | `/api/chat/socket`                | user | WebSocket upgrade, `?program=` for mods and admins. See below                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

There is no edit route: a message is never edited. Reactions are sent through `PUT` rather than a toggle, so the client works out "same one removes, another swaps" and sends the result.

### Socket

The checks run in this order: 426 `upgrade_required` when the request is not a WebSocket upgrade, 403 `forbidden` when the `Origin` header is missing or its host is not the app's host (WebSockets ignore CORS, so this is what stops another site using a signed-in visitor's cookie), then the session (401), ban and forced password change, the room (400 `no_room`), a connect limit of 60 a minute per user (`limits.chat.connect`, 429), and only then the room's Durable Object, with the user id set by the Worker and never by the client. A user keeps at most `limits.chat.socketsPerUser` (5) sockets: the oldest is closed with 4002 when a sixth opens.

The socket is server to client only. What a client sends is ignored, except the text `ping`, which the room answers with `pong` without waking the Durable Object. Events are JSON, validated with `chatEvent`, and are the same for every viewer (no event carries a user id or marks the viewer's own reaction):

| Event       | Shape                                       | Meaning                                                                                                                              |
| ----------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `message`   | `{ type: "message", message: chatMessage }` | A message was added, or restored (approved by a mod, or a removal reversed). The client upserts by id and keeps its own `myReaction` |
| `removed`   | `{ type: "removed", id }`                   | A message is gone: deleted, removed, hidden after reports, rejected, or too old. Quotes of it read "Message unavailable"             |
| `reactions` | `{ type: "reactions", id, reactions }`      | The message's counts after a change. Counts only, never who                                                                          |

| Close code | When                                                                                                                                                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4001       | The user's session or rights changed: logout, password change or reset, ban, ID key release, role change, an admin reversal on the user, a mute or an unmute. The client checks its session over HTTP, then reconnects or goes to log in |
| 4002       | Evicted for a newer socket past 5. The client does not reconnect until the window is next shown or focused                                                                                                                               |
| 1000       | The client closed it itself (the screen was hidden or left)                                                                                                                                                                              |

Delivery is best effort and the saved row is the truth. A failed broadcast is logged and never fails the request. Every time a socket opens, and when the page returns to the foreground, the client refetches `GET /api/chat/messages`, which picks up what it missed.

Rules: a message is screened by `screen()` on create (no edit, so no second screen). A refused one is stored as `rejected` and never shown or broadcast, and counts towards the probing cooldown. A message that passes writes no audit row. Chat does not call `canPost()`'s 24-hour new-account check. Reports use `POST /api/reports` with `chat_message`. Cleanup (`purgeChatMessages` and `purgeChatMutes` in `src/server/cron.ts`): messages 24 hours old are hard-deleted whatever their status, except ones with an open report or held in the mod queue, and expired mutes are deleted, in the daily 21:00 UTC run.

## Faculty and finder

| Method | Path                             | Auth  | Schema                                                                                              |
| ------ | -------------------------------- | ----- | --------------------------------------------------------------------------------------------------- |
| GET    | `/api/faculty`                   | user  | `faculty.ts` → `page(facultyOption)`: visible faculty, `?q=&department=&cursor=&limit=` (see below) |
| GET    | `/api/faculty/profiles`          | user  | Phase O1: `faculty.ts` → `page(facultySummary)`, `?q=` keyword                                      |
| GET    | `/api/faculty/:slug`             | user  | Phase O1: profile + recent papers                                                                   |
| GET    | `/api/mod/faculty`               | mod   | `faculty.ts` → `page(modFaculty)`: same query plus `?hidden=include`                                |
| POST   | `/api/mod/faculty`               | mod   | `facultyInput` → `modFaculty` (201)                                                                 |
| PATCH  | `/api/mod/faculty/:id`           | mod   | `facultyPatch` (any of the input fields) → `modFaculty`                                             |
| POST   | `/api/mod/faculty/:id/hide`      | mod   | `facultyHideRequest` (`reason`) → `modFaculty`                                                      |
| POST   | `/api/mod/faculty/:id/unhide`    | mod   | `facultyHideRequest` (`reason`) → `modFaculty`                                                      |
| PUT    | `/api/admin/faculty/:id/summary` | admin | Phase O1: `faculty.ts` → `facultySummaryUpdate`                                                     |
| POST   | `/api/finder/match`              | user  | Phase O2: `faculty.ts` → `finderMatchRequest` → `finderMatchResponse`                               |

`GET /api/faculty` returns `{ items: [{ id, name, initials | null, designation, department }], nextCursor }`, a page of `limits.facultyPage` rows (`limit` up to the max). `q` searches the whole directory on the server: every word must start a word of the name, or the text (spaces removed) must start the initials, without regard to case, accents on the query or titles like "Dr."; results rank exact initials, then initials prefixes, then names, each by name. `department` narrows it. Without `q` the order is name, then id. `nextCursor` is the id of the last row and is only valid for the same `q` and `department`; a cursor naming no row is `400`. `GET /api/mod/faculty` takes the same query and returns the same shape with `modFaculty` items; it lists visible rows only unless `hidden=include`. Hidden faculty are left out, but an attempt that already names a hidden faculty member still carries `faculty: { name, initials }` (see `attempt` in `attempts.ts`), so the student's own history keeps the name.

`facultyInput`: `name` (2 to 100), `initials` (optional, 2 to 6 letters or digits, unique across the university without regard to case), `designation`, `department` (a code from `src/shared/departments.ts`), `nsuPage` (optional, https on `northsouth.edu` or a subdomain). Empty `initials` and `nsuPage` mean none. Conflicts answer `409` with `error: "initials_taken"` or `"name_taken"` (the same name in the same department), which the form shows under the Initials and Name fields. Hide and unhide need a `reason`; `409 already_hidden` / `not_hidden` when the row is already in that state. Every write logs an audit row (`faculty_add`, `faculty_edit`, `faculty_hide`, `faculty_unhide`) with a before-snapshot of the changed columns; an admin can reverse an edit, hide or unhide (`409 value_in_use` if the old initials or name were taken since).

## Server helpers

```ts
// src/server/notify.ts — the single Observer entry point.
// Types: `notificationType` in src/shared/schemas/inbox.ts. A payload never names another user.
notify(db: Db, userIds: number[], type: NotificationType, payload: Record<string, unknown>, opts: { now?: number; push?: PushSender | null } = {}): Promise<void>
// Pass `push: pushSenderFromEnv(c.env)` (src/server/adapters/push.ts) to also push to the targets' devices.
// A push failure never throws; at most `limits.pushFanoutMax` devices are pushed per call.

// src/server/moderation/submit.ts — what every post type calls on create and on an edit of screened text.
// mayPost (new-account wait, probing cooldown) → screen() → save(values) → audit as automod → count a rejection.
// A post that passes the rules is published at once. `env.SCREEN_FORCE_REVIEW` is read for tests only.
submitPost(db: Db, env: { SCREEN_FORCE_REVIEW?: string }, args: { user; targetType: string; input: ScreenInput; save: (values) => Promise<number> }): Promise<SubmitResult>
// SubmitResult = { ok: false; reason: "new_account" | "cooldown"; retryAfterMs } | { ok: true; id; outcome; cooldownStarted }

// src/server/moderation/screen.ts — the deterministic rules only; no model step runs on submit.
// A rule violation rejects at once; otherwise the post is published. SCREEN_FORCE_REVIEW=1 (test only) holds every
// post that passes the rules for review. The model adapter stays for an optional later step.
screen(input: { texts: string[]; images?: Uint8Array[]; contacts?: Contacts }, deps: { forceReview?: boolean }): Promise<ScreenOutcome>
// ScreenOutcome = { verdict: "approve" | "review" | "reject"; status: PostStatus; category: ReasonCategory; source: "rules" | "forced"; flags; confidence; scores; modelName; snapshot }

// src/server/moderation/autoHide.ts — review on report. Called after a report is stored.
// When `limits.autoHide.reportThreshold` (3) different users have open reports on a moderated post, one guarded
// UPDATE moves it to pending_review, an audit row (actor system, action auto_hide_post) is written and the author
// gets a `post_hidden` notice. Returns whether this call hid the post.
autoHideIfReported(db: Db, target: { type: string; id: number }, opts?: { postTypes?; push?; now? }): Promise<boolean>

// src/server/moderation/appeal.ts — "Ask a moderator to look" on the author's own rejected post (rate-limited).
askModerator(db: Db, input: { userId: number; targetType: string; targetId: number }): Promise<AskModeratorResult>

// src/server/adapters/chatBroadcaster.ts — pushes chat events to a program's room and closes a user's sockets.
// The real one calls one Durable Object per program code (`CHAT_ROOMS`, class `ChatRoom`). The fake records calls.
interface ChatBroadcaster {
  broadcast(programCode: string, event: ChatEvent): Promise<void>
  closeUser(userId: number, programCodes: readonly string[]): Promise<void>
}
// `chatBroadcasterFromEnv(env)` wraps it in `neverThrowing()`: a failure is logged (error name only) and never thrown.

// src/server/features/chat/service.ts — shared by the chat routes and every moderation path.
// After anything that hides, restores, approves, rejects or removes something, the call site runs this. A no-op for any
// type except `chat_message`, which is read as it stands and broadcast as `message` (visible and under 24 hours) or `removed`.
announceModeratedChange(env: { CHAT_ROOMS }, db: Db, targetType: string, id: number): Promise<void>
// After a ban, logout, password change or reset, key release, role change, reversal on a user, mute or unmute: closes the
// user's sockets (their own room for a student, every room for a mod or admin) with code 4001. Never throws.
closeChatSockets(broadcaster: ChatBroadcaster, who: { id; role; programCode }, allRooms?: boolean): Promise<void>

// src/server/repos/visibility.ts — the one filter on every post query: published, or own post, or viewer is a mod.
visibleTo(table: ModeratedTable, viewer: { id: number; role: Role } | null): SQL | undefined
```

## Photos (post photos kit)

Shared by every post type with photos (`lost_found`, later `listing`). The type's own create and edit endpoints take one `multipart/form-data` request instead of JSON; this section is the contract they all follow. Only WebP is stored, in the private R2 bucket (binding `POST_PHOTOS`). Rides have no photos.

| Method | Path               | Auth | Schema                                                                                                                                       |
| ------ | ------------------ | ---- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/photos/:key` | user | streams `image/webp`; `Cache-Control: private, max-age=<limits.photoCacheMaxAgeSeconds>, immutable`; 404 for anything the caller may not see |

- **Multipart body** (`src/server/photos/multipart.ts` → `parsePhotoForm`): field `data` holds the post's own fields as JSON (validated by the type's shared Zod schema); field `photos` is repeated, in final order, at most `limits.screen.imagesMax` (3). Each is a file (a new photo) or, on an edit only, the key string of a photo the post already has. The first is the cover. Browser helper: `photoFormData()` in `src/client/lib/photoForm.ts`.
- **A bad photo** (not WebP, over `limits.screen.imageMaxBytes`, a side over `limits.screen.imageMaxSidePx`, an `EXIF` or `XMP ` chunk, a fourth photo, a key that is not the post's) is 400 `photoFieldError` (`photos.ts`) with `field: "photos"`, or 413 when the body is over `limits.photoRequestMaxBytes`. It is answered before R2, the upload caps or the model step are touched. A missing or unreadable `data` is 400 `invalid_request` with `field: "data"`.
- **Upload caps:** one `rateLimit()` hit per new photo, per user (`limits.photoUploadPerUser`) and global (`limits.photoUploadGlobal`), per UTC day. Over either the type's route answers 429 with `Retry-After` (`createWithPhotos` returns `reason: "upload_cap"`), before anything is written.
- **Screening:** the photos go through `screen()` with the text on create, and on an edit that adds, removes or reorders photos. The rules reject a bad photo; a photo that passes is published with the post at once. A post is hidden only after reports from 3 different users.
- **Write order:** objects to R2, then the post and `post_photos` rows to D1. If the D1 write fails the objects are deleted. Photos an edit removes are deleted from R2 after the D1 update.
- **Visibility of `GET /api/photos/:key`:** the key's row names the post; the type's `visibleTo()` and not-deleted rule apply (authors see their held posts; mods and admins also see held and deleted posts). Hidden, pending, deleted, unknown and missing keys are the same 404.
- **Responses** list photos as `postPhotoList` (`photos.ts`: `key`, `width`, `height`, cover first); the browser loads each from `/api/photos/<key>`.
- **Cleanup:** removal and author delete are soft deletes and keep the objects. A type's cron job calls `purgeDueWithPhotos()`, which deletes the objects (one batched `delete()`, at most 1,000 keys) before the photo and post rows.
