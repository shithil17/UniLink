# Resource sharing flow (sequence diagrams)

Covers material requests and what is sent to them (a Google Drive or Docs link, or uploaded files), and direct shares from one student to others. Code: `src/server/features/resources/` (`routes.ts` for requests, `files.ts` for uploads and downloads, `shares.ts` for direct shares, `access.ts`, `announce.ts`, `postTypes.ts`, `view.ts`), `src/server/repos/resources.ts`, `resourceFiles.ts`, `resourceShares.ts`, `src/server/adapters/fileStore.ts`, `src/server/cron.ts`, `src/shared/resourceUrl.ts`, `src/shared/resourceFiles.ts`.

A request, a response to it and a direct share are user-written posts, so each goes through `submitPost()` and `screen()` (see [`screening-flow.md`](screening-flow.md)); only the text (notes) is screened, never file bytes. A **new link** must be a Google Drive or Docs link: `driveUrlProblem()` in `resourceUrl.ts` (used by the forms and again by the server) first applies the general rule (a full `https` link with no credentials or port, a public host, no shortener), then requires the host to be exactly `drive.google.com` or `docs.google.com`. Subdomains, look-alikes (`drive.google.com.evil.org`, `drive-google.com`, punycode hosts) and every other site are refused. UniLink never calls Google, so it cannot check that the file behind a link is actually shared; the form says so. Links sent before this rule (any public https site) are still shown to their requester.

**Changed behaviour (2026-12):** a response to a request used to accept any public https link (YouTube, transfer.it, and so on). New responses now accept a Drive or Docs link, or files. Existing links keep working.

## Request, notification and link

```mermaid
sequenceDiagram
  actor Req as Requester
  participant API as Worker API
  participant Scr as screen()
  participant Mod as Moderator
  participant Inbox as notify()
  actor Help as Helper

  Req->>API: Post a request (course, faculty or both, note, expiry)
  API->>API: Rate limit, expiry range, open-request cap, new-account wait
  API->>Scr: Screen the note
  Scr-->>API: published, pending_review or rejected
  alt published
    API->>Inbox: Fan-out to students whose attempt matches every field set
    Inbox-->>Help: Notification with the request id only
  else pending_review
    API-->>Req: Waiting for a moderator (only the requester sees it)
    Mod->>API: Approve the held request
    API->>Inbox: Fan-out, now
    Inbox-->>Help: Notification with the request id only
  else rejected
    API-->>Req: Category message, nothing is sent
  end

  alt Helper opens the notification
    Help->>API: Open the request screen
  else Helper uses the Help others tab
    Help->>API: List open requests for any course they recorded, any faculty
    API-->>Help: Rows, Same faculty first, no requester and no link
    Help->>API: Open one
  end

  Help->>API: Send a link (a safe https link) and an optional note
  API->>API: Rate limit, own request, still open, per-user and per-request caps, new-account wait
  API->>Scr: Screen the note
  Scr-->>API: published, pending_review or rejected
  alt published
    API->>Inbox: Tell the requester a link arrived
    Inbox-->>Req: Notification, opens My requests
  else pending_review
    API-->>Help: Waiting for a moderator
    Mod->>API: Approve the held link
    API->>Inbox: Tell the requester
  end
  Req->>API: My requests
  API-->>Req: Link, sender username and same-faculty line (only here)
```

Who is told: every student whose attempts match **every field the request sets** (the course, the faculty member, or both on the same attempt), once each, excluding the requester and banned users, up to `limits.resourceFanoutMax`. The requester is never told who or how many. Help others works the other way round: it lists open requests when the helper looks, so a course recorded after the request was posted still shows it. Notifications are not sent again.

## Accept, turn down, report

```mermaid
sequenceDiagram
  actor Req as Requester
  participant API as Worker API
  participant Inbox as notify()
  actor Up as Uploader
  participant Q as Mod queue
  actor Mod as Moderator

  alt Accept
    Req->>API: Accept a link (after a confirm sheet)
    API->>API: One guarded update: still open, theirs, link published and live
    API-->>Req: Request fulfilled, no more links accepted
    API->>Inbox: Tell the uploader
    Inbox-->>Up: Your link was accepted
  else Turn down
    Req->>API: Turn a link down
    API-->>Req: Link marked Turned down, it stops counting toward the caps
  else Report
    Req->>API: Report a link or a request, with a reason
    API->>Q: Open report (one open report per reporter and target, 10 reports an hour)
    Mod->>Q: Remove the content, resolve or dismiss, audited
  end
```

Taking content down is a soft delete with an audit row (`softDelete()` in `src/server/softDelete.ts`); an admin can reverse it, and the row is never hard-deleted by a mod. A report row on a request or a link in the queue has three actions: Remove, Dismiss and Mark handled. Remove asks for a short reason (3 to 300 characters) and a confirmation, then calls `softDelete()` through `POST /api/mod/reports/:id/remove`: the content stops showing to everyone, the audit log gets a `soft_delete` row with the reason, and every open report on that target closes as handled (one `resolve_report` row each, note "Removed: <reason>"). Dismiss and Mark handled leave the content as it is. `softDelete()` also tells the author through `notify()` (type `content_removed`, payload `{ kind, reason }` only): the inbox row reads "A moderator removed your request for materials" or "A moderator removed a link you sent to a request" with "Reason: <the mod's reason>", and the push shows a generic line without the reason. Tapping it opens Materials, since the removed item is gone for its author too. Nothing is sent when the mod is the author, on a reversal, or for the cron purges. If the content was already removed, Remove answers 409 and the mod closes the report with Mark handled.

The uploader is not told when a link is turned down. A helper who has opened a request can also report it from the request screen. Only the requester can report a link, and only once it is published; a request is reportable by anyone who can see it.

## Expiry and purge

```mermaid
sequenceDiagram
  participant Cron as Cron, 03:00 Dhaka
  participant DB as D1
  participant Audit as audit()

  Cron->>DB: Delete open requests whose expiry has passed, with their links
  DB-->>Cron: n rows
  opt n is more than 0
    Cron->>Audit: actor system, job name, removed n rows
  end
  Cron->>DB: Delete fulfilled requests accepted more than 90 days ago, with their links
  DB-->>Cron: n rows
  opt n is more than 0
    Cron->>Audit: actor system, job name, removed n rows
  end
```

- **Expiry.** The requester picks it (1, 3, 7, 14 or 30 days; the server accepts 1 hour to 60 days). A request past its expiry is shown as expired and takes no links straight away, before the cron removes it. It also drops out of Help others and stops being visible to everyone but its requester.
- **After accepting.** A fulfilled request and its links stay for 90 days (shown as "3 months" in the screens), so the requester can save what they need. Then the cron deletes them.
- **Schedule.** The cron trigger is `0 21 * * *` in UTC, which is 03:00 in Asia/Dhaka. Hard deletion happens only here; mods only soft-delete.
- **Held and rejected requests** that pass their expiry are deleted too: the first job removes every unfulfilled request past its expiry, whatever its screening status.

## Files: upload, delivery and download

Files live in a private R2 bucket (binding `RESOURCE_FILES`), never in D1. D1 keeps one `resource_files` row per file: the uploader, its purpose, a random server-made object key (never sent to a client), the cleaned name, the content type picked from the extension (never the browser's), the size, a status (`pending`, `stored`, `failed`, `purged`) and the times that drive its cleanup.

```mermaid
sequenceDiagram
  actor Up as Uploader
  participant API as Worker API
  participant R2 as R2 (private)
  participant DB as D1

  Up->>API: POST /api/resources/uploads (purpose, request id or share, name, size)
  API->>API: Rate limit, new-account wait, name and type, size cap, daily byte caps, request still open
  API->>DB: resource_files row: pending, random key, upload window
  API-->>Up: id, upload URL, window end (no key)
  Up->>API: PUT /api/resources/uploads/:id (the bytes, with progress)
  API->>API: Uploader's own pending upload, inside its window, Content-Length equals the size set up
  API->>R2: Stream the bytes (fixed length)
  API->>R2: Read the first 16 bytes
  alt bytes match the type
    API->>DB: stored (window restarts)
    API-->>Up: stored
  else mismatch or damaged
    API->>R2: Delete the object
    API->>DB: failed (cannot be retried)
    API-->>Up: 400 file_rejected
  else interrupted or R2 down
    API-->>Up: 503 upload_failed (still pending: retry the same upload)
  end
  Up->>API: Send the response or share with the file ids
  API->>DB: One batch: the delivery row and the file attachments (guarded: own, stored, unattached, same purpose)
```

- **Transport.** The browser sends the bytes to the Worker, which streams them into R2 through the binding. No signing secrets, no public bucket and no extra dependency are needed; the binding is the credential. The ceiling is the Worker request body limit (100 MB on Free and Pro), so the file cap is 50 MB. A presigned-URL upload (R2 S3 API keys and a signing library) would lift that cap and is the documented next step if students need bigger files.
- **Never trusted from the browser:** the name (cleaned: no path, control or bidi characters, at most 120 characters with the extension kept), the type (from the extension, then the first bytes are checked against it: `%PDF-`, the OLE header for `.ppt`/`.doc`/`.xls`, the zip header for `.pptx`/`.docx`/`.xlsx`, PNG, JPEG, WebP, `ftyp` for MP4/MOV, the Matroska header for WebM), the size (the declared size must equal `Content-Length` and the stored size) and the completion claim (the server marks a file stored only after its own checks).
- **Retries.** A repeated `PUT` after a timeout, when the first one finished, returns the same stored file. A response or share that fails because a file changed in between is taken out again and its files put back, so the student can send again with the same uploads. A direct share carries a client key; a retried send returns the share already made, never a second one.
- **Downloads.** `GET /api/resources/files/:id` checks the caller every time (`access.ts`): the requester of the request a published, live response answers; a recipient of a published, live share; the uploader (while the delivery is not removed); a mod or admin (to judge a report or a held post). Anyone else gets `404 not_found`, exactly like a file that does not exist. An allowed caller gets `410 file_gone` once the file is due or purged. The file streams with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, `Cache-Control: private, no-store`, so the app's origin never renders it.

## Receipt and cleanup

- **Received.** The requester marks a file response received (`POST /api/resources/submissions/:id/received`); each recipient of a direct share marks it received for themself (`POST /api/resources/shares/:id/received`). Both are guarded updates, so a repeat or a race changes nothing and notifies once. For a share, nothing happens to the files until **every** recipient has marked it: one recipient receiving never removes the file from the others. Then the purge time is brought forward to 24 hours later (the grace, so a failed save can still be retried) and the sender is told once (`resource_received`).
- **Purge** (`resource_files:due`, after the request and share purges in the daily cron): R2 objects are deleted first, in one batched call of at most 1,000 keys, and only then are rows marked `purged` (or deleted when no delivery names them). If R2 fails, the job throws before any row changes and the same files are picked up the next night. Due files are: uploads never finished or never sent, past their window; files past their purge time (7 days after sending, or 24 hours after everyone received them); files of a response turned down by the requester, the screen or a mod; files of a withdrawn share; files whose delivery was deleted (with its request, share or user: the foreign key sets the parent to null, and the purge cleans that orphan); and files of content a mod removed, 24 hours after the removal (downloads stop at once; the day leaves room for a reversal).
- **History.** A share's row, its recipients and its file names stay for 90 days after the files are gone, then the share purge (`resource_shares:old`) deletes them.

## Direct shares

```mermaid
sequenceDiagram
  actor S as Sender
  participant API as Worker API
  participant Scr as screen()
  participant Inbox as notify()
  actor R as Recipients

  S->>API: Search students by username prefix (2+ characters, 10 results, usernames only)
  S->>API: Optional batch: count of students admitted in a year (no list)
  S->>API: Preview the selection: deduplicated count, names that can't receive
  S->>S: Confirm sheet: "Send to N students"
  S->>API: POST /api/resources/shares (recipients + expected count, link or file ids, note, client key)
  API->>API: Same client key? return that share. Rate limits, no self, all names eligible, count equals the preview, recipients per day, files attachable
  API->>Scr: Screen the note
  API->>API: One batch: share row, one recipient row per student (re-checked inside the batch), file attachments
  alt published
    API->>Inbox: resource_shared to each recipient, payload { shareId } only
  else held
    API-->>S: Waiting for a moderator; recipients are told on approval
  end
  R->>API: Open the share (marks it opened), download, mark received
```

- **Batch.** `users.admission_year` is the two-digit year the student ID starts with (it picks the curriculum). It is the only cohort the data supports, so a batch means "everyone admitted in 20YY". The server resolves it; the sender sees how many students it reaches, never who they are, and no per-student admission year is ever returned (search returns usernames only).
- **Privacy.** A recipient sees the sender's username, the content and their own receipt, never the other recipients. The sender sees counts (sent to, received by), never a list. Notifications carry the share id only: no link, no file, no names.
- **Withdraw.** The sender can withdraw a share: recipients lose the link and the downloads, and the files are purged on the next run. Anyone who already downloaded a file keeps it; the confirm sheet says so.
- **Moderation.** A share is a post type (`resource_share`) in the moderation registry, the soft-delete targets and the report targets. A recipient can report it; a mod removes it like any post (soft delete, audit row, the sender is told). A removed share shows recipients "A moderator removed this share" with no link, note or file names.

## R2 setup

Local dev and tests need nothing: Wrangler simulates the bucket from the top-level `r2_buckets` entry. For each deployed environment, once:

1. Enable R2 on the Cloudflare account (dashboard, R2) and turn on a usage-based billing notification. R2 bills past its free tier; the byte caps in `limits.ts` (`resourceFiles.bytesPerUserPerDay`, `resourceFiles.bytesPerDay`) are the spending limit.
2. Create the private buckets: `vp run r2:create:staging` and `vp run r2:create:prod` (`unilink-resource-files-staging` and `unilink-resource-files-prod`). Leave public access, the `r2.dev` URL and custom domains off.
3. Add the backstop lifecycle rule, which deletes any object older than 15 days even if the cron never ran: `vp run r2:lifecycle:staging` and `vp run r2:lifecycle:prod`.
4. Apply migration `0021_resource_file_sharing.sql` with the usual migration process before deploying the code that uses it.

No secrets are needed. `wrangler.jsonc` names the bucket per environment, and `worker-configuration.d.ts` is regenerated with `vp run cf:types`.

## Limits and retention

All in `src/server/limits.ts` (sizes in shared code, so the screens state them):

| Limit                   | Value                                                                        |
| ----------------------- | ---------------------------------------------------------------------------- |
| File types              | PDF, PPT, PPTX, DOC, DOCX, XLS, XLSX, PNG, JPG/JPEG, WebP, MP4, MOV, WebM    |
| File size               | 50 MB each, 5 files per delivery                                             |
| Upload window           | 1 hour to send the bytes, then 1 hour to send the delivery                   |
| Uploads                 | 30 an hour per student; 500 MB a day per student; 10 GB a day across the app |
| File kept               | 7 days after sending, or 24 hours after every recipient marked it received   |
| Removed content's files | Purged 24 hours after the removal                                            |
| Direct share            | Up to 100 students; 10 shares and 500 recipients a day per student           |
| Share history           | 90 days                                                                      |
| Student search          | 2 to 20 characters, 10 results, 120 searches an hour                         |
| Downloads               | 200 an hour per student                                                      |
