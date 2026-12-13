# Use cases (Phases 0 to 9, 12 and 13c)

## Use case diagram

```mermaid
flowchart LR
  V([Visitor])
  S([Student])
  M([Mod])
  A([Admin])
  S -. is a .-> V
  M -. is a .-> S
  A -. is a .-> M

  subgraph UniLink
    UC1(Sign up)
    UC2(Log in / out)
    UC3(Change password)
    UC4(Install app and switch palette)
    UC5(View course map)
    UC6(Record, edit, delete attempts)
    UC7(Add / exclude own course)
    UC8(View CGPA and credits remaining)
    UC9(Read inbox, switch push on)
    UC10(Report content or user)
    UC11(Import curriculum)
    UC12(Ban / unban user)
    UC13(Issue temporary password)
    UC14(Release ID conflict)
    UC15(Resolve report)
    UC16(Promote / demote mod)
    UC17(View audit log)
    UC18(Reverse logged action)
    UC19(Send test push)
    UC20(Manage class routine)
    UC21(See today's classes)
    UC22(Chat with your program)
    UC23(Mute or unmute in chat)
    UC24(Post a lost or found item)
    UC25(Find an item and contact the poster)
    UC26(Resolve, renew or delete a post)
  end

  V --- UC1
  V --- UC2
  S --- UC3
  S --- UC4
  S --- UC5
  S --- UC6
  S --- UC7
  S --- UC8
  S --- UC9
  S --- UC10
  S --- UC20
  S --- UC21
  S --- UC22
  S --- UC24
  S --- UC25
  S --- UC26
  M --- UC11
  M --- UC12
  M --- UC13
  M --- UC14
  M --- UC15
  M --- UC23
  A --- UC16
  A --- UC17
  A --- UC18
  A --- UC19
```

Generalisation: a mod can do everything a student can, and an admin everything a mod can. Mods and admins still cannot read other students' attempts or CGPA (UC6, UC8 act on the caller's own data only). The routine (UC20, UC21) is the same: mods and admins keep their own but cannot read anyone else's.

## Use case descriptions

### UC1 Sign up (FR-1 to FR-3, FR-9)

- **Actor:** Visitor
- **Precondition:** Not signed in; under the signup limit for their IP.
- **Main flow:** Enter username, full name, NSU email, student ID, password. The system validates each field, derives key, suffix and admission year from the ID, hashes the password, creates the account and a session. The student lands on Home.
- **Alternatives:** Invalid field: inline error. ID key already registered: "this ID is already registered, contact a mod". Over the limit: 429.

### UC2 Log in / out (FR-4)

- **Main flow:** Enter username and password; the system sets the session cookie. Log out deletes the session (and the device's push subscription).
- **Alternatives:** Wrong credentials: generic error. Banned: refused. Over 10 attempts in 15 minutes: 429. `must_change_password` set: redirect to UC3.

### UC3 Change password (FR-5, FR-6)

- **Main flow:** Enter current and new password. The system replaces the hash, ends other sessions, clears `must_change_password`.

### UC5 View course map (FR-16, FR-17)

- **Main flow:** Open Courses. The system picks the curriculum by program code and admission year, marks each slot done, available or locked, and shows category and degree credit totals.
- **Alternative:** No curriculum for the program: empty state.

### UC6 Record an attempt (FR-18, FR-23 to FR-25)

- **Main flow:** Tap a course, choose grade, term and optional faculty. The system checks the retake rule, saves, and the map and CGPA update.
- **Alternative:** Best grade already B+ or above: the system refuses with a retake error.

### UC10 Report (FR-31)

- **Main flow:** Tap Report on a target, give a reason. The system stores an open report.
- **Alternatives:** Own target: refused. Already reported: 409. Over 10 per hour: 429.

### UC12 Ban a user (FR-33, FR-35, FR-37)

- **Actor:** Mod
- **Main flow:** Search the username, choose Ban, enter a reason. The system sets `banned_at`, deletes their sessions and writes an audit row with a snapshot.
- **Alternatives:** Target is an admin, a mod (for a mod actor) or the actor: 403. Already banned: 409.

### UC14 Release an ID conflict (FR-34)

- **Main flow:** A student cannot sign up because someone else holds their ID key. The mod looks up the key (logged), sees the holder's handle and state, and releases it with a reason. The holder is banned and the key is replaced by `released:<id>`, so the real owner can sign up.

### UC18 Reverse an action (FR-38)

- **Actor:** Admin
- **Main flow:** Open the audit log, choose a reversible row, enter a reason. The system restores the snapshot and writes its own audit row linked to the original.
- **Alternatives:** Not reversible (password reset, report resolution, ID lookup, a reversal): 409. Already reversed: 409. Released key since taken: 409. Target now an admin: 403.

### UC20 Manage class routine (FR-61 to FR-63, FR-65, FR-66)

- **Actor:** Student (mods and admins too, for their own routine)
- **Main flow:** Open Routine (mods and admins: "Full routine" on Home), tap "Add class", pick the course, section, days, start and end time, and optionally the room and faculty initials. The system saves it to the current term and shows it under each of its days.
- **Alternatives:** The times clash with another class that day: the form warns and the student can still save. End not after start, no day picked or a course outside the student's curriculum: refused. 40 classes in the term: 409. Edit or delete a class; clear the whole term after confirming. Another user's class: not found.

### UC21 See today's classes (FR-64)

- **Actor:** Student
- **Main flow:** Open Home. The system works out today in Asia/Dhaka, lists today's classes in time order with the current one highlighted and finished ones dimmed, and the summary panel shows the class in progress or the next one.
- **Alternatives:** No routine: a link to add one. No classes today: "No classes today." and the degree standing in the panel.

### UC22 Chat with your program (FR-105 to FR-113, FR-115 to FR-119, FR-124)

- **Actor:** Student (mods and admins too, who can also open any room)
- **Main flow:** Open Chat. The system works out the room from the program code in the student's ID, shows the last messages (each lasts 24 hours) and opens a live connection. The student writes a message, optionally replying to one or mentioning a username, and sends it. The system checks the mute, the cooldown and the rate limit, screens the text, saves it and shows it to everyone with the room open. The student can react to a message, delete their own, and report someone else's.
- **Alternatives:** Muted: the composer shows when the mute ends and why, and sending and reacting are refused. Refused by the screen (a student ID, a card number, a link that is not a safe `https` link): a toast says what to change and the text goes back to the composer. Over 10 messages a minute or in the probing cooldown: refused. No connection: the message shows as "Not sent" and Retry sends it once. Connection lost: "Reconnecting…", then it catches up on its own. A mod or admin picks a room from the room picker. No program (the seeded admin): pick a room first.

### UC23 Mute or unmute in chat (FR-123)

- **Actor:** Mod (admins too)
- **Main flow:** From a chat message's menu, or from the user's sheet in Users, choose Mute in chat, pick 1 hour, 6 hours, 12 hours, 1 day, 1 week or until lifted, and give a reason. The system saves the mute, writes an audit row and closes the user's chat connections, so their chat shows the mute at once. Unmute ends it with a reason and its own audit row.
- **Alternatives:** The target is the actor, an admin, or a mod while the actor is a mod: 403, and the Mute row is dimmed. Unmuting someone who is not muted: 409. A mute that has run out is gone. A mute cannot be reversed from the audit log: unmute, or mute again.

### UC24 Post a lost or found item (FR-98, FR-99, FR-104, FR-127 to FR-134)

- **Actor:** Student
- **Main flow:** Open Lost and found, tap "New post", pick "I lost something" or "I found something", fill the title, category, description, place and date, add at least one contact, and optionally up to 3 photos (a found post may also carry a private verification detail). The browser shrinks and re-encodes each photo, which removes its location data. The system checks the files, the daily limits and the screening rules, stores the photos and the post, and shows it in the feed at once. A found post tells the owners of matching open lost posts.
- **Alternatives:** A student ID or a card number in the text: the post is saved as "Not approved" and the poster can edit it or ask a moderator to look. A file that is not a usable WebP, a fourth photo, a photo over the size cap, or a photo with metadata: a toast, nothing saved. Over 5 posts a day, over the photo upload caps, a new account, or the posting cooldown: refused with a toast. A date in the future or too old: refused.

### UC25 Find an item and contact the poster (FR-98, FR-100, FR-101, FR-103, FR-131)

- **Actor:** Student
- **Main flow:** Open Lost and found, filter by lost or found, category, place, date or keyword, and open a post. The system shows the photos as a stack of cards with a full-screen view. The student taps "Show contact details" and gets Call, WhatsApp and Messenger buttons for the contacts the poster gave.
- **Alternatives:** The post was resolved, expired or removed: "This post isn't available." and its photos stop loading. Over 30 reveals an hour: refused with a toast. A student can report a post.

### UC26 Resolve, renew or delete a post (FR-102, FR-133)

- **Actor:** Student (the poster)
- **Main flow:** From the post's "Manage this post" section, edit it, mark it resolved (it leaves the feed at once), renew it once for another 30 days, or delete it. My posts lists every post of the poster, in any state.
- **Alternatives:** A second renewal or a renewal of a closed post: 409. A resolved or expired post and its photos are deleted 14 days later, a deleted one after 7 days, never while a report on it is open.
