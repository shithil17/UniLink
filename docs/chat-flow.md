# Program chat flow (sequence diagrams)

Covers the live chat of a program. Code: `src/server/features/chat/` (`routes.ts`, `service.ts`, `postTypes.ts`), `src/server/repos/chat.ts`, `src/server/chat/ChatRoom.ts` (the Durable Object), `src/server/adapters/chatBroadcaster.ts`, `src/server/cron.ts`, the mute and removal routes in `src/server/features/mod/`, and on the client `src/client/lib/useChatRoom.ts`, `chatSocket.ts` and `chatCache.ts`. Requirements are FR-105 to FR-126 in [`srs.md`](srs.md).

The rules in one paragraph. There is one room per program code, taken from the student's ID on the server. **HTTP sends, WebSockets deliver:** a message is saved by `POST /api/chat/messages` and then pushed to the open sockets of its room. The socket carries server events only (`message`, `removed`, `reactions`). A chat message is a moderated post type, so it is screened by the rules alone (see [`screening-flow.md`](screening-flow.md)), reported and hidden like any other (see [`moderation-flow.md`](moderation-flow.md)). A message lasts 24 hours. Chat has no inbox rows and no push for chat activity.

## Send and broadcast

The checks run in this order: mute, probing cooldown, rate limit (10 a minute), a retry of the same client id, the reply target, then the screen. A refused message is stored as `rejected` and shown to nobody. A message that passes writes no audit row. A held message waits in the mod queue (only after reports, or with the test-only force-review switch).

```mermaid
sequenceDiagram
  actor Me as Sender
  participant UI as Chat screen
  participant API as Worker API
  participant Scr as screen()
  participant DB as D1
  participant Room as ChatRoom for the program
  actor Peer as Other students in the room

  Me->>UI: Write a message and tap Send
  UI->>UI: Add a pending bubble with a new client id
  UI->>API: POST /api/chat/messages with body, client id and optional reply id
  API->>DB: Active mute for this user?
  alt muted
    API-->>UI: 403 muted with until and reason
    UI->>UI: Remove the bubble, toast, give the text back, flip the composer to muted
  else probing cooldown or over 10 a minute
    API-->>UI: 429 cooldown or rate_limited
    UI->>UI: Remove the bubble, toast, give the text back
  else allowed so far
    API->>DB: Is this client id already stored for this author?
    alt already stored
      API-->>UI: The earlier result again, nothing is broadcast a second time
    else stored, then deleted or expired
      API-->>UI: 410 message_gone, nothing is sent again
      UI->>UI: Remove the bubble and toast, the text is not given back
    else new message
      API->>DB: Is the reply target visible in this room?
      alt reply target gone, expired, held or in another room
        API-->>UI: 400 reply_unavailable
        UI->>UI: Remove the bubble, toast, give the text back
      else reply target fine or none
        API->>Scr: Screen the text with the rules
        Scr-->>API: approve, review or reject
        API->>DB: Insert the row with that status
        alt reject
          API->>DB: Audit row from automod and count a rejection for probing
          API-->>UI: 422 message_refused with the sentence for the category or the link problem
          UI->>UI: Remove the bubble, toast, put the text back in the composer
        else review
          API->>DB: Audit row from automod, the message waits in the mod queue
          API-->>UI: 202 pending_review
          UI->>UI: Remove the bubble, toast that a moderator will look at it
        else approve
          Note over API,DB: No audit row for a message that passes
          alt broadcast works
            API->>Room: broadcast a message event
            Room-->>Peer: message event on every open socket
            Room-->>UI: the same event, the sender upserts by id
          else broadcast fails
            API->>API: Log the error name only, the message stays saved
          end
          API-->>UI: 201 published with the saved message
          UI->>UI: Replace the pending bubble with the saved message
        end
      end
    end
  end
```

If the request never reaches the server, or the server answers with an error of its own, the bubble stays as **Not sent** with Retry and Discard. Retry sends the **same client id**, so a first attempt that did arrive is not posted twice (the stored result comes back and nothing is broadcast again). A retry still counts against the rate limit. A retry of a message that was saved and has since been deleted or expired is answered `410 message_gone` (the stored message is never put back): the bubble is dropped with a short toast and the text is not restored. A refused or limited message is dropped from the list and its text goes back to an empty composer, where the fixed text is sent with a new client id.

A reaction follows the same first checks (mute, probing cooldown, 30 a minute), then `PUT /api/chat/messages/:id/reaction` stores the wanted state in one write. Only a real change is broadcast (`reactions` event with counts, never who). An author's delete is a soft delete with an audit row, followed by a `removed` event.

## Open, drop, reconnect and catch up

The client keeps the socket open only while the chat screen is open and the page is visible. Every time a socket opens, and every time the page comes back to the foreground, it refetches the latest page over HTTP. That page replaces what the client holds in its range, so a deletion, a reaction or a mute it missed is picked up, and events that arrived during the fetch are applied on top. Every row the client shows after a resync was confirmed by the server in that resync: when the client holds rows older than the latest page and the room has older history, it walks back over older pages (50 a page, the largest allowed) until it covers the oldest row it holds or the history ends, up to 10 pages (`limits.chat.resyncMaxPages`). The page, the walked pages and the buffered events are merged in one step, so a half-merged list is never shown, and a failed walk applies nothing, like a failed resync. Rows older than what the walk covered (or older than the latest page when the room has nothing older) are dropped and scrolling up continues from the walk's last cursor. Reactions and quotes in those rows are refreshed the same way.

```mermaid
sequenceDiagram
  actor Me as Student
  participant UI as Chat screen
  participant API as Worker API
  participant Room as ChatRoom for the program
  participant DB as D1

  Me->>UI: Open Chat
  UI->>API: GET /api/chat/messages for the latest page
  API->>DB: Messages under 24 hours with reactions, quotes and the active mute
  API-->>UI: Page with programName, muted, items and nextCursor
  UI->>UI: Show the room
  UI->>API: GET /api/chat/socket with Upgrade, Origin and the session cookie
  API->>API: 426 if not an upgrade, 403 if the Origin differs, then session, ban, room, 60 connects a minute
  API->>Room: Forward the upgrade with the user id set by the server
  Room-->>UI: 101 and the socket opens, the oldest socket past 5 is closed with 4002
  API->>DB: After the accept, is the session still there, the user not banned and the role the same? If not, close the user's sockets in this room with 4001
  UI->>API: GET the latest page again, the resync on open
  API-->>UI: Page, merged with the events seen meanwhile

  loop while the socket is open
    Room-->>UI: message, removed or reactions events
    UI->>Room: ping every 25 seconds
    Room-->>UI: pong answered without waking the room
  end

  Note over UI,Room: The connection drops
  Room--xUI: Close frame, or no pong within 10 seconds
  UI->>UI: After 2 seconds down show Reconnecting
  loop backoff from 1 second doubling to 30 seconds, randomised
    UI->>API: GET /api/chat/socket
  end
  API-->>UI: 101 and the socket opens
  UI->>API: GET the latest page, the resync
  API-->>UI: Page with anything missed, deletions and reaction counts
  UI->>UI: Merge, replay buffered events, hide Reconnecting

  alt close code 4001, session or rights changed
    UI->>API: GET the latest page over HTTP
    alt session still valid
      API-->>UI: Page, including the mute state
      UI->>API: Reconnect after the backoff
    else 401 or 403
      UI->>UI: Look up who is signed in, then go to log in, change password or Home
    end
  else close code 4002, replaced by newer sockets
    UI->>UI: Stay closed until the window is next shown or focused
  else upgrade refused, the socket never opened
    UI->>API: GET the latest page over HTTP so a lost session is noticed
    API-->>UI: Page, or 401 and the usual sign-in handling
  end

  Me->>UI: Switch to another tab or app
  UI->>Room: Close the socket with code 1000
  Me->>UI: Come back
  UI->>Room: Open a new socket now, skipping any waiting backoff
  UI->>API: GET the latest page
```

The backoff starts at 1 second and doubles up to 30 seconds. Each wait is randomised between half and the full delay, because a deploy drops every socket at once. The count starts again only after a connection has stayed open for 10 seconds. "Reconnecting…" appears only after the socket has been down for 2 seconds, so a tab switch does not flash it. The numbers are in `chatSocket.ts`; the server-side caps are in `limits.chat`.

## Moderation and mutes reaching open chats

Every moderation path that hides, restores, approves, rejects or removes a message ends in one hook, `announceModeratedChange()`. It reads the message as it stands and tells the room: a `message` event when students can see it (published, not deleted, under 24 hours old), a `removed` event otherwise. A mute or a ban does not change the room's messages. It closes the user's sockets with 4001, and the client's resync tells it where it stands.

```mermaid
sequenceDiagram
  actor Rep as Three reporters
  actor Mod as Moderator
  actor Adm as Admin
  participant API as Worker API
  participant DB as D1
  participant Room as ChatRoom for the program
  actor Peer as Students with the chat open
  actor Tgt as Muted or banned student

  Rep->>API: POST /api/reports for the chat message, one report each
  API->>DB: Store each report
  API->>DB: Count different users with open reports
  alt third reporter
    API->>DB: Status pending_review, audit row from system auto_hide_post
    API->>DB: Inbox notice post_hidden to the author
    API->>Room: removed event
    Room-->>Peer: Message leaves the room
  else fewer than three
    Note over API,DB: Nothing changes for the room
  end

  Mod->>API: Approve or reject the held message in the queue
  API->>DB: Decide once, audit row, inbox message to the author
  API->>Room: message event if visible and under 24 hours, else removed
  Room-->>Peer: Message returns, or stays out

  Mod->>API: POST /api/mod/chat/messages/id/remove with a reason
  API->>DB: Soft delete, audit row, close the open reports, tell the author
  API->>Room: removed event
  Room-->>Peer: Message leaves the room

  Adm->>API: Reverse the removal from the audit log
  API->>DB: Restore the row, audit row linked to the original
  API->>Room: message event if under 24 hours, else removed
  Room-->>Peer: Message returns, or stays out

  Mod->>API: POST /api/mod/users/id/mute with a length and a reason
  API->>DB: Check who may act on whom, save the mute, audit row mute
  API->>Room: closeUser in every room for a mod or admin target, else the target's room
  Room-->>Tgt: Close code 4001
  Tgt->>API: GET the latest page
  API-->>Tgt: muted with until and reason
  Tgt->>Tgt: Composer flips to the muted note, sending and reacting refused with 403 muted

  Mod->>API: POST /api/mod/users/id/unmute or ban
  API->>DB: Clear the mute or ban the account, audit row
  API->>Room: closeUser
  Room-->>Tgt: Close code 4001
  Tgt->>API: GET the latest page
  alt unmuted
    API-->>Tgt: muted is null, the composer comes back
  else banned
    API-->>Tgt: 401, the chat closes and the app goes to log in
  end
```

A mute lasts the picked length (1 hour, 6 hours, 12 hours, 1 day, 1 week or until lifted) and covers chat only. A new mute replaces the one in force. When its time is up the composer comes back on its own (a timer in the open chat), and the nightly job deletes the row. Logout, a password change or reset, an ID key release, a role change and an admin reversal on a user close all of that user's sockets the same way. A browser whose own session is still valid (a second device that did not log out) only resyncs and reconnects, and one whose session ended goes to log in.

A held chat message is not shown in the room to anyone, not even its author or mods. Mods read it in the review queue as a "Chat message".

## Expiry and the nightly purge

A message is 24 hours old when `created_at` is at least that far in the past. Reads, reply quotes and the unread dot filter on this, so a message is gone for students at 24 hours whether or not its row has been deleted yet. The nightly job runs once a day, so a row stays stored for up to about 48 hours.

```mermaid
sequenceDiagram
  participant Cron as Daily cron at 21:00 UTC
  participant DB as D1
  participant Aud as Audit log
  actor Me as Student with the chat open
  participant UI as Chat screen
  participant API as Worker API

  Me->>UI: Chat is open
  UI->>UI: Timer set for the next expiry
  UI->>UI: At 24 hours drop the message and any quote of it
  Me->>API: Open or resync the room
  API->>DB: Walk the room index from the newest row
  API->>API: Cut at the first row that is 24 hours old
  API-->>UI: Only messages under 24 hours

  Cron->>DB: Delete due messages, 1000 rows a batch, at most 5 batches
  Note over Cron,DB: Due means 24 hours old, any status, except an open report or a held message in the queue
  DB-->>Cron: Rows removed, reactions go with them
  Cron->>DB: Delete mutes whose end has passed
  DB-->>Cron: Rows removed, indefinite mutes stay
  Cron->>Aud: One audit row for each job that removed rows
```

A replied-to message that was purged leaves the reply pointing at nothing, so the quote reads "Message unavailable". A run that hits the batch cap leaves the rest for the next night (about 9,000 messages a day is the most the write allowance allows, so two nights clear it).

What stays longer than 24 hours: a message with an open report, or one held for review, is kept for mods until that is closed. Students still stop seeing it at 24 hours. Once the report is resolved, or the held message decided, the next night's run deletes it.
