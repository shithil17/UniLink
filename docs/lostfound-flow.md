# Lost and found flow (sequence diagrams)

Covers lost and found posts with their photos. Code: `src/server/features/lostfound/` (`routes.ts`, `announce.ts`, `view.ts`), `src/server/photos/` (`multipart.ts`, `submit.ts`, `store.ts`, `purge.ts`, `targets.ts`), `src/server/features/photos/routes.ts`, `src/server/features/postKit/routes.ts`, `src/server/repos/lostFound.ts` and `postPhotos.ts`, `src/server/postExpiry.ts`, `src/server/cron.ts`, `src/shared/webp.ts`, `src/client/lib/imageEncode.ts`. Requirements are FR-98 to FR-104 and FR-127 to FR-134 in [`srs.md`](srs.md).

A lost or found post is a user-written post, so it goes through `submitPost()` and `screen()` like every other post type (see [`screening-flow.md`](screening-flow.md)): a post that passes the rules is published at once and is hidden only after 3 different students report it. This file covers what is specific to it: photos, possible matches, contact reveal and the post's life.

## Post with photos

Create and edit are one multipart request: the post's fields as JSON under `data`, and up to 3 WebP files under `photos` (on an edit, a kept photo is sent as its key). Every file is checked before the rate limits, R2 or the screen are touched. The browser has already redrawn each photo on a canvas, which drops EXIF and GPS, and the server refuses any file that still carries an `EXIF` or `XMP ` section.

```mermaid
sequenceDiagram
  actor P as Poster
  participant UI as Lost and found form
  participant API as Worker API
  participant Scr as screen()
  participant R2 as R2 bucket
  participant DB as D1

  P->>UI: Pick photos
  UI->>UI: Resize to 1600 px, redraw on a canvas, save WebP at quality 0.8
  UI->>UI: Check the result with the shared WebP parser
  P->>UI: Fill the fields and tap Post
  UI->>API: POST /api/lostfound as multipart, data and photos
  API->>API: Request size, then each file checked (WebP, 512 KB, 1600 px, no EXIF or XMP)
  alt bad file
    API-->>UI: 400 invalid_photo or 413, a toast, nothing stored
  else files ok
    API->>API: Fields, date, 5 posts a day
    API->>DB: Count the uploads (12 a user a day, 1000 for the app)
    alt over an upload cap
      API-->>UI: 429 upload_cap, nothing stored
    else under the caps
      API->>Scr: submitPost with the texts, contacts and photos
      Scr-->>API: published, or rejected by the rules
      API->>R2: Write every photo object
      API->>DB: Insert the post row, status published or rejected
      API->>DB: Insert the photo rows
      alt a database write fails
        API->>R2: Delete the objects it just wrote
        API->>DB: Delete the post row if it was inserted
        API-->>UI: 500, nothing is left behind
      else all stored
        API-->>UI: 201 with the post and its status
      end
    end
  end
```

The order is objects first, rows second, so a post never points at a photo that is not stored. A Worker killed between the two writes would leave an orphan object (a `ceiling:` in `photos/submit.ts`). An edit works the same way for new photos and then deletes the photos the edit removed from R2 after the database update. An edit with nothing changed does no work and no screening.

A post the rules refuse is saved all the same, as `rejected`: only its poster (and mods) can see it, it shows "Not approved" with the reason category, and the poster can edit it or tap "Ask a moderator to look" (`POST /api/lostfound/id/resubmit`, which sends it to the review queue). Nothing of it is in the feed and no possible-match notice goes out.

A post that 3 reports (or the screen) moved to `pending_review` cannot be edited until a moderator decides: `PATCH` answers 409 `held_for_review` before any photo, upload cap or R2 write, and the UPDATE is guarded with `status <> 'pending_review'`, so a report landing mid-edit gets the same 409 and the objects the edit just wrote are deleted. Without that, an edit would be screened, pass and write `published`, undoing the hold. Resolve and renew change only the state and the expiry, never the status, and "Ask a moderator to look" only moves a rejected post to the queue, so none of them can republish a held post. Resources have no edit or resubmit route for requests or links, so they have no such path.

The screening rules read the title, description, place and the private verification detail. A student ID or a card number makes the post `rejected` in every category. The category ID or card allows photos, and the form asks the poster to cover the number, but no photo is read and none is held for review.

## Possible match

When a found post is published, whether by the screen or by a moderator's approval, the owners of open lost posts in the same category that were created in the last 14 days are told, once per found post, up to 200 owners.

```mermaid
sequenceDiagram
  participant API as Worker API
  participant DB as D1
  participant N as notify()
  actor O as Owner of a lost post
  actor F as Poster of the found post

  API->>DB: Mark the found post announced, only if not announced yet
  alt already announced, or not live
    API->>API: Do nothing
  else first time
    API->>DB: Owners of open published lost posts, same category, last 14 days, at most 200
    API->>N: One notice per owner with the post id only
    N-->>O: Inbox row and a push, A found post may match your lost item
  end
  Note over F,O: The poster is never in the list. Nobody is told who else was notified. Editing the post sends nothing more
```

A lost post, a post that is held, rejected, resolved, expired or deleted, and a post that was announced before are skipped. A held found post announces when a moderator approves it.

## Contact reveal

Contacts are never in the feed, the detail of someone else's post or a notification. The poster's own detail carries them, to fill the edit form.

```mermaid
sequenceDiagram
  actor Q as Student
  participant UI as Post screen
  participant API as Worker API
  participant DB as D1

  Q->>UI: Open someone else's post
  UI->>API: GET /api/lostfound/id
  API-->>UI: Post and photo keys, no contacts
  Q->>UI: Tap Show contact details
  UI->>API: GET /api/lostfound/id/contact
  API->>API: Signed in, then 30 reveals an hour
  alt over the limit
    API-->>UI: 429, a toast
  else allowed
    API->>DB: Post still open, not expired, visible to this student
    alt not available
      API-->>UI: 404
    else available
      API-->>UI: Phone, WhatsApp and Messenger as given
      UI->>UI: Buttons Call, WhatsApp and Messenger that open the dialer or an https link
    end
  end
```

A phone number shows as "Call" with the number. If the poster ticked "I use this number on WhatsApp" the WhatsApp link is the same number.

## Resolve, renew, expire and purge

```mermaid
sequenceDiagram
  actor P as Poster
  participant API as Worker API
  participant DB as D1
  participant Cron as Daily cron at 21:00 UTC
  participant R2 as R2 bucket

  P->>API: POST /api/lostfound/id/resolve
  API->>DB: state resolved, resolved_at now, only while open and not expired
  Note over API,DB: Others get 404 for the post and its photos from now on
  P->>API: POST /api/lostfound/id/renew
  alt first renewal and still open
    API->>DB: expires_at plus 30 days, renewals 1
  else second renewal
    API-->>P: 409 renewal_limit
  else already expired or resolved
    API-->>P: 409 expired
  end
  P->>API: DELETE /api/lostfound/id
  API->>DB: Soft delete by the author, hidden at once

  Note over Cron: Each night, 03:00 Asia/Dhaka
  Cron->>DB: Posts resolved or expired over 14 days ago, or author-deleted over 7 days ago, with no open report, oldest first, at most 50
  Cron->>R2: Delete the photo objects of those posts
  alt the delete throws
    Cron->>Cron: Stop, every row is still there and the next run retries
  else deleted
    Cron->>DB: Delete the photo rows, then the post rows
  end
```

A post lives 30 days and can be renewed once, for another 30 days from its current end, so at most 60. A moderator's removal is a soft delete that stays until the post's normal window has passed, so an admin can reverse it and its photos come back. A post with an open report is never purged. How a photo is served is in the next section.

## Serving a photo

```mermaid
sequenceDiagram
  actor S as Student
  participant API as Worker API
  participant DB as D1
  participant R2 as R2 bucket

  S->>API: GET /api/photos/lost_found/upload/random.webp
  API->>API: Signed in
  API->>DB: The photo row, then its post
  alt unknown key, hidden, held, deleted, resolved or expired post
    API-->>S: 404, the same for every case
  else visible to this student
    API->>R2: Get the object
    API-->>S: image/webp, private, one year, immutable
  end
```

The poster, moderators and admins skip the resolved and expired test and, for a held post, are the only ones who pass. A browser keeps a photo it has loaded, so a post's photo can still show on a device that had it cached, up to a year.
