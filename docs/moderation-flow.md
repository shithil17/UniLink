# Moderation flow (activity diagrams)

Covers Phase 7. Held posts share the queue with reports; a published post is held when 3 different users report it (see the report flow below and [`screening-flow.md`](screening-flow.md)). Every box that changes state writes an audit row.

## Report to resolution

```mermaid
flowchart TD
  A([Student taps Report]) --> B{Own target?}
  B -- yes --> X1[/400 refused/]
  B -- no --> C{Under 10 reports this hour?}
  C -- no --> X2[/429 rate limited/]
  C -- yes --> D{Target exists?}
  D -- no --> X3[/404/]
  D -- yes --> E{Open report from this user on this target?}
  E -- yes --> X4[/409 already_reported/]
  E -- no --> F[Store report: status open]
  F --> F1{Moderated post with 3 different users reporting?}
  F1 -- yes --> F2[Hide it: status pending_review]
  F2 --> F3[Audit row: actor system, action auto_hide_post]
  F3 --> F4[Inbox notice post_hidden to the author]
  F4 --> G
  F1 -- no --> G[Report waits in the queue, oldest first]
  G --> H[Mod opens the report]
  H --> I{Decision}
  I -- act on the content or user --> J[Soft delete, ban or other action with reason]
  J --> K[Audit row with before-snapshot]
  K --> L[Resolve with note: status resolved, all open reports on the post close]
  I -- no action needed --> M[Dismiss with note: status dismissed]
  L --> N[Audit row]
  M --> N
  N --> Z([End])
```

A hidden post is visible only to its author and mods. A mod who approves it republishes it and resolves its open reports; one who removes it soft-deletes it. Reports on a user never hide anything.

A chat message is a moderated post type (target type `chat_message`), so the same steps apply, with two differences. A held chat message is not shown in the room to anyone, its author included, and mods read it in the queue. And every change of state (hidden after reports, approved, rejected, removed, or an admin's reversal) is also broadcast to the open chats of its room, so the message leaves or returns at once. A mod can also remove a chat message straight from the room, with or without a report. The sequence is in [`chat-flow.md`](chat-flow.md).

## Acting on a user

```mermaid
flowchart TD
  A([Mod picks an action on a user]) --> B{Target is the actor or an admin?}
  B -- yes --> X[/403 forbidden_target/]
  B -- no --> C{Actor is mod and target is a mod?}
  C -- yes --> X
  C -- no --> D{Action}
  D -- ban --> E{Already banned?}
  E -- yes --> Y[/409/]
  E -- no --> F[Set banned_at, delete sessions]
  D -- unban --> G{Banned?}
  G -- no --> Y
  G -- yes --> H[Clear banned_at]
  D -- reset password --> I[Generate temporary password, set must_change_password, delete sessions]
  I --> J[Show password once, no-store]
  F --> K[Audit row: snapshot and reason]
  H --> K
  J --> K
  K --> Z([End])
```

## Mute and unmute in chat

A mute covers chat only: sending and reacting in every room. The muted user can still read and report. It follows the same who-may-act-on-whom rule as a ban.

```mermaid
flowchart TD
  A([Mod picks Mute in chat or Unmute, from a user or from a chat message]) --> B{Target is the actor or an admin?}
  B -- yes --> X[/403 forbidden_target/]
  B -- no --> C{Actor is mod and target is a mod?}
  C -- yes --> X
  C -- no --> D{Action}
  D -- unmute --> E{A mute in force?}
  E -- no --> Y[/409 not_muted/]
  E -- yes --> F[Delete the mute row]
  F --> J[Audit row unmute with the earlier mute as snapshot]
  D -- mute --> G[Pick 1 hour, 6 hours, 12 hours, 1 day, 1 week or until lifted, and a reason]
  G --> H[Save the mute and replace any mute in force]
  H --> I[Audit row mute, the length and the reason together, the earlier mute as snapshot]
  I --> K[Close the user's chat sockets]
  J --> K
  K --> L[Their chat resyncs and the composer shows the mute or comes back]
  L --> M[A nightly job deletes mutes whose end has passed, indefinite ones stay]
  M --> Z([End])
```

A mute sends no inbox row and no push: it is shown in the chat itself, with when it ends and the reason. A mute or an unmute is not reversible from the audit log (409 `not_reversible`), so the opposite action is used instead.

## ID conflict

```mermaid
flowchart TD
  A([Student cannot sign up: ID already registered]) --> B[Student contacts a mod]
  B --> C[Mod looks up the 7-digit key]
  C --> D[Audit row id_lookup]
  D --> E{Holder found?}
  E -- no --> F([Student signs up normally])
  E -- yes --> G[Mod sees holder handle, state and student ID]
  G --> H{Real owner of the ID?}
  H -- holder is --> I([Nothing to do])
  H -- holder is not --> J[Release with reason]
  J --> K[Holder banned, key replaced by released:id]
  K --> L[Audit row with snapshot]
  L --> F
```

## Admin reversal

```mermaid
flowchart TD
  A([Admin opens audit log]) --> B[Choose a row]
  B --> C{Reversible type? ban, unban, role change, key release, soft delete, faculty or course edit, hide, unhide}
  C -- no --> X1[/409 not_reversible or is_reversal/]
  C -- yes --> D{Already reversed?}
  D -- yes --> X2[/409 already_reversed/]
  D -- no --> E{Key release and key taken since?}
  E -- yes --> X3[/409 key_in_use/]
  E -- no --> F{Target is an admin now?}
  F -- yes --> X4[/403 target_protected/]
  F -- no --> G[Restore the snapshot]
  G --> H[Audit row linked by reverses_id]
  H --> Z([End])
```
