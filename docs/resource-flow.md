# Resource sharing flow (sequence diagrams)

Covers material requests and the links sent to them. Code: `src/server/features/resources/` (routes, `announce.ts`, `postTypes.ts`), `src/server/repos/resources.ts`, `src/server/cron.ts`, `src/shared/resourceUrl.ts`. Links only: UniLink hosts no files.

Both a request and a link are user-written posts, so each goes through `submitPost()` and `screen()` (see [`screening-flow.md`](screening-flow.md)). A note that passes the rules is published at once. It is held only when 3 different users report it (see Review on report below), until a mod approves or removes it. The URL itself is checked by one shared rule (`resourceUrl.ts`, used by the form and again by the server): a full `https` link to a public website, with link shorteners and private or numeric hosts refused.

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
  Scr-->>API: published or rejected (the rules decide alone)
  alt published
    API->>Inbox: Fan-out to students whose attempt matches every field set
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
  Scr-->>API: published or rejected
  alt published
    API->>Inbox: Tell the requester a link arrived
    Inbox-->>Req: Notification, opens My requests
  else rejected
    API-->>Help: Category message, nothing is sent
  end
  Req->>API: My requests
  API-->>Req: Link, sender username and same-faculty line (only here)
```

Who is told: every student whose attempts match **every field the request sets** (the course, the faculty member, or both on the same attempt), once each, excluding the requester and banned users, up to `limits.resourceFanoutMax`. The requester is never told who or how many. Help others works the other way round: it lists open requests when the helper looks, so a course recorded after the request was posted still shows it. Notifications are not sent again.

## Review on report

A request or link that was published stays up until 3 different users have open reports on it. Then it moves to `pending_review` (an audit row by `system`, a `post_hidden` notice to its author) and is hidden from everyone except its author and mods. A mod approving it republishes it and resolves its open reports; removing it soft-deletes it and closes the reports. See [`screening-flow.md`](screening-flow.md).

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
- **Hidden (after reports) and rejected requests** that pass their expiry are deleted too: the first job removes every unfulfilled request past its expiry, whatever its screening status.
