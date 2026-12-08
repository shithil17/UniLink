# Post screening flow (activity diagrams)

Covers content screening and the review queue. Every user-written post (rides, lost and found, marketplace, resource requests and submissions) goes through these flows on create **and** on any edit that changes screened text or photos. Code: `src/server/moderation/` (`submitPost()`, `screen()`, `runRules()`, `askModerator()`, `autoHideIfReported()`) and `src/server/features/mod/` (`modQueue()`, `decidePost()`).

Statuses on every post: `published`, `pending_review`, `rejected`. A post that is not published is visible only to its author and to mods. Every automatic decision at submit writes an audit row with actor `automod`; hiding a post after reports writes one with actor `system` (see below).

Since 8 Dec 2026 a post is published first and reviewed on report. `screen()` runs the deterministic rules only: a rules failure rejects at once, and anything else is `published` immediately. There is no model step during submit (the adapter stays for an optional later step) and no photo or ID-card hold. A post reaches `pending_review` in only three ways: three different users report it (below), the author asks a moderator to look at a rejected post, or the test-only `SCREEN_FORCE_REVIEW` switch is on.

## Submit or edit a post

```mermaid
flowchart TD
  A([Student submits or edits a post]) --> B{Account older than the new-account wait?}
  B -- no --> X1[/429 new_account: nothing saved/]
  B -- yes --> C{Posting cooldown active?}
  C -- yes --> X2[/429 cooldown: nothing saved/]
  C -- no --> D[Rules step: student IDs, card numbers, links, contact format, length, banned words, photos]
  D --> E{Any rule fired?}
  E -- yes --> R[Verdict reject, category of the most serious flag]
  E -- no --> F{Forced-review flag on? test only}
  F -- yes --> H[Verdict review]
  F -- no --> P[Status published at once]
  H --> Q[Status pending_review: hidden from everyone except the author and mods]
  R --> S[Status rejected: author sees the category message]
  P --> AU[Audit row: actor automod, category, redacted text snapshot]
  Q --> AU
  S --> AU
  AU --> T{Rejected automatically?}
  T -- no --> Z([End])
  T -- yes --> U[Count the rejection for this user]
  U --> V{3rd rejection within the hour?}
  V -- no --> Z
  V -- yes --> W[1-hour posting cooldown, user flagged in the mod panel]
  W --> Z
```

A post that passes the rules is never held at submit, and a post with photos or in the "ID or card" category is treated the same as any other. The rules still reject a student ID, a card number or a bad photo, so those never go live.

## Review on report

```mermaid
flowchart TD
  A([A student reports a published post]) --> B[Report stored, status open]
  B --> C{3 different users have open reports on it?}
  C -- no --> Z([End: the post stays up, the report waits in the queue])
  C -- yes --> D[One guarded update: status pending_review]
  D --> E{Post was still published?}
  E -- no --> Z
  E -- yes --> F[Audit row: actor system, action auto_hide_post]
  F --> G[Inbox notice to the author: post_hidden]
  G --> H[Post joins the review queue with its reports]
  H --> Z
```

The threshold is `limits.autoHide.reportThreshold` (3). It counts different users with an open report, so one student reporting twice, or the author, never reaches it. Two reporters change nothing visible. Only posts of a moderated type count; a report on a user does not hide anything. The queue shows a hidden post with its first `limits.autoHide.queueReportsPerPost` (10) reports, so a mod sees why it was hidden.

## Ask a moderator to look

```mermaid
flowchart TD
  A([Author taps Ask a moderator to look on a rejected post]) --> B{Under 5 asks this hour?}
  B -- no --> X1[/Refused: rate limited/]
  B -- yes --> C{Own post, not deleted?}
  C -- no --> X2[/Refused: not found/]
  C -- yes --> D{Status rejected?}
  D -- no --> X3[/Refused: not rejected/]
  D -- yes --> E[Status pending_review, marked as asked]
  E --> F[Post joins the review queue]
  F --> Z([End])
```

Each post type exposes this through its own route. Editing instead of asking runs the post through the full screening flow again and clears the ask.

## Review queue

```mermaid
flowchart TD
  A([Mod opens Queue]) --> B[Queue size at the top: held posts plus open reports]
  B --> C[Held posts first, then open reports, oldest first within each]
  C --> D{Item}
  D -- held post --> E[Mod reads the text with IDs and card numbers redacted, author username, rule flags, and for a post hidden by reports, the reports]
  E --> F{Decision}
  F -- approve --> G[Status published, its open reports resolved]
  F -- reject with a category and reason --> H[Status rejected with that category]
  G --> I{Still held when saved?}
  H --> I
  I -- no --> X[/409 another mod already decided/]
  I -- yes --> J[Audit row with before-snapshot and reason]
  J --> K[Inbox message to the author: approved, or the category message]
  K --> Z([End])
  D -- report --> L[Resolve or dismiss with a note, see moderation-flow.md]
  L --> Z
```

A mod approving a hidden post republishes it and resolves its open reports; removing it (from a report) soft-deletes it and closes the reports. The author never sees the mod's reason or which rule fired, only the category message from [`reject-reasons.md`](reject-reasons.md).

## Probing flag

```mermaid
flowchart TD
  A([Mod opens Users]) --> B[Flagged users show a Flagged badge and any active cooldown]
  B --> C{Honest mistakes?}
  C -- no --> D([Leave the flag, consider a ban])
  C -- yes --> E[Clear flag with a reason]
  E --> F[Flag and cooldown cleared, rejection count reset]
  F --> G[Audit row with snapshot: an admin can reverse it]
  G --> Z([End])
```
