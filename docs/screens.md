# Screens and flows (mobile-first)

The screen specification for the built app. It records each flow, what every screen shows, and its states (loading, empty, error) at phone width (390px). It replaces the planned Figma file: the screens were designed straight in code against [`DESIGN.md`](../DESIGN.md), so this document and the running app are the reference. Desktop (1440px) uses the same screens beside the left navigation rail.

Shared rules on every screen (from `PRODUCT.md` and `DESIGN.md`):

- Pocket Planner: neutral grounds, flat rounded surfaces, one accent per palette, course hues only on data, Figtree with Noto Sans Bengali, and shadows only on floating layers.
- Every action result and error is a toast. Inline text only for per-field validation. Moderation states use a persistent `StatusNote`.
- Touch targets are at least 44px. Everything works with the keyboard.
- Student IDs, emails and full names are never shown to other students.

## App flow

```mermaid
flowchart LR
  Start([Open app]) --> S{Signed in?}
  S -- no --> Login[Log in]
  Login --> Signup[Create an account]
  Signup --> Home
  Login --> P{Must change password?}
  P -- yes --> Change[Change password]
  Change --> Home
  P -- no --> Home[Home]
  Home --> Courses[Course map]
  Home --> Materials[Materials]
  Home --> Inbox[Inbox]
  Home --> More[More sheet: phones]
  More --> Chat[Chat]
  More --> Routine[Routine]
  More --> Settings[Settings]
  More --> Mod[Moderation panel: mods only]
  Home --> Routine
  Routine --> ClassSheet[Add or edit a class]
  Chat --> Actions[Message actions sheet]
  Chat --> RoomPick[Room picker: mods and admins]
  Actions --> Report
  Actions --> MuteSheet[Remove or mute: mods and admins]
  Courses --> Sheet[Course sheet]
  Courses --> Planner[Grade planner]
  Sheet --> Attempt[Record a grade / attempts]
  Attempt --> Picker[Faculty picker]
  Materials --> Help[Help others]
  Materials --> Mine[My requests]
  Materials --> NewReq[New request]
  Materials --> Shared[Shared]
  Materials --> Share[Share materials]
  Shared --> ShareDetail[A share]
  Share --> ShareDetail
  Inbox --> ShareDetail
  Help --> Submit[Help with a request]
  Inbox --> Submit
  Inbox --> Mine
  Mine --> Report[Report sheet]
  Submit --> Report
  Settings --> Mod
  Mod --> Queue[Review queue]
  Mod --> Users[Users]
  Users --> MuteSheet
  Mod --> Faculty[Faculty directory]
  Mod --> CourseAdmin[Courses: add, edit, hide]
  Mod --> Conflict[ID conflict]
  Mod --> Import[Curriculum import]
  Mod --> Audit[Audit log: admins only]
```

Navigation:

- **Main tabs.** On a phone, a floating pill bar with five slots: Home, Courses, Materials, Inbox (unread badge) and More. More opens a bottom sheet titled "More" with the rest, each row with an icon, a name and a one-line hint: CGPA & Retakes ("Overview and Retake ROI Lab"), Rides ("Campus carpool and shared rides"), Chat ("Program and course chats"), Lost and found ("Post and find lost items on campus"), Routine ("Your classes for the week"), Mod ("Held posts, users and curriculum", mods and admins only) and Settings ("Theme, password and account"). From `md`, a left rail lists Home, Courses, CGPA & Retakes, Materials, Rides, Chat, Lost and found, Routine, Inbox (unread badge), Mod (mods and admins only) and Settings; it is 240px wide when open and icons only when collapsed. Students never see Mod. Chat is not on the phone bar (the bar holds four tabs plus More), so its unread dot, a 10px accent dot with no number, shows on the Chat rail item, on More while Chat sits inside it, and on the Chat row of the More sheet. The current tab is marked by `aria-current` and a sliding `brand-soft` pill on phones, and the pill sits on More while a screen from the More sheet is open (the sheet's current row is tinted and ticked, and screen readers hear "More, Routine open"); the rail uses a `brand-soft` active row. The bar slides away while scrolling down and returns on scrolling up, and is hidden while the chat is open. Home also links to the full routine, and moderation is also listed under Settings. The Mod tab stays marked while any `/mod/...` screen is open.
- **No tabs when they would lead nowhere.** Log in, Create an account and the forced Change password screen show only the wordmark; the tabs return once the user is signed in and has no temporary password.
- **Moderation sections.** From `md`: an underline tab row (Queue, Users, Faculty, Courses, ID check, Audit log for admins, Import). On a phone seven sections do not fit a row, so the screen shows "Moderation" with a button naming the current section; it opens a bottom sheet listing every section the role can open, each with a one-line hint. The current row is tinted and ticked (`aria-current="page"`), and choosing a row closes the sheet.
- **Back paths.** Mod sections are peers of one top-level panel, so they need no back. Change password, opened from Settings, shows "Settings" with a back chevron above its title (not while the change is forced). Sheets (course sheet, pickers, mod sheets) close with their X, Esc or a tap on the scrim.

App-wide states: "You're offline" full screen with Retry when there is no connection; "A new version is ready" toast with a reload action after an update; an "Add to Home Screen" hint on iOS Safari that can be dismissed.

## Log in and sign up (Phase 2)

### Log in (`/login`)

| Element      | Notes                                                                                                                                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title        | "Log in"                                                                                                                                                                                                                                                             |
| Fields       | Username, Password                                                                                                                                                                                                                                                   |
| Primary      | Log in                                                                                                                                                                                                                                                               |
| Secondary    | Link to "Create an account"                                                                                                                                                                                                                                          |
| Errors       | Wrong username or password, rate limited: one toast each. Banned (right password only): a toast that stays until dismissed, with the reason (if any) and "Contact the admins at" a mailto link (no link when no address is set), plus the same text under the fields |
| After log in | Home, or Change password when `must_change_password` is set (FR-6)                                                                                                                                                                                                   |

### Create an account (`/signup`)

| Field          | Notes                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------- |
| Username       | 3 to 20 lowercase letters, digits, underscore. Shown to others.                                |
| Full name      | Helper: "Private. Other students never see it."                                                |
| NSU email      | Must end in `@northsouth.edu`. Helper: "Private. Other students never see it."                 |
| NSU student ID | Placeholder `221 1234 042`; spaces and dashes are fine. Inline error names the problem (FR-2). |
| Password       | 8 to 128 characters                                                                            |

Primary: Create account. Errors: ID already registered (with a pointer to ask a mod, see the ID conflict flow), username taken, signup limit reached. Validation runs from the shared Zod schema, field by field.

### Change password (`/change-password`)

Current password and New password. Reached by choice from Settings, or forced after a mod reset or on the seeded admin's first login; while forced, every other screen redirects here.

## Course map (Phase 4)

### Home (`/`)

- Header and degree summary (CGPA, earned and remaining credits, a 14px credit bar). When a routine exists, the next class or in-progress class leads the summary; Today’s timeline follows.
- "Unlocked next" with its count and a "Course map" link: the first six courses whose prerequisites are now met, each with its state mark. When there are more, a muted "Showing 6 of 12" line ends the list.
- Empty: "No course map for your program yet. It will show up here once a moderator adds it. Your progress starts counting then."
- Error: "Couldn't load your progress. Check your connection and try again."

### Course map (`/courses`)

- Header "Course map" with the CGPA summary.
- Degree credits (earned of required, with any credits over the total) and a credit bar, then a "Categories" jump list: each category with its earned and required credits and its own credit bar (names come from the curriculum file, such as General Education, Math & Science, Major Core). Below it, one hairline list per category.
- Each row: state mark, code, title, credits. **Choice slots:** a slot that accepts more than one course shows every code joined with "/" (the slot code first, then its alternatives, for example `ENG115/BEN205`) and the titles joined with " / ", wrapping onto two lines at 390px, until the student records an attempt on one of them. After that the row shows that course's code and title. If several of the codes have attempts, the course that counts is shown: a passing attempt over a failed one, then the better best grade, then the most recent attempt. Lab slots (`CSE115L`) work the same way. "Unlocked next" on Home and the course sheet header use the same label. A course a moderator has hidden is not in the list, unless the student already has a grade on it. State marks are shape-coded, never colour alone: filled = done, hollow = available, struck = locked, half = waived. A "Can retake" tag shows where the retake policy allows it.
- "Your extra courses" section lists the student's own electives and extras; excluded ones carry an "Excluded" tag.
- "Add a course" opens the student course form: Course code (cannot change once added), Title, Credits, Category, "Exclude from transcript". Helper: "It fills the next open elective in its category."
- **Elective trails** (programs that list them, today CSE): the trail category carries one quiet line under its header: "Take at least 2 from one trail" until a trail has a done course, then "Artificial Intelligence: 1 of 2 done, 1 added", and "Trail met: Artificial Intelligence (2 of 2 done)" once a trail has the minimum. Empty elective rows there read "Pick from a trail" (elsewhere "Any discipline"), and "Add course" opens the **trail picker** sheet instead of the form: a search box (code or title), then each trail as a section with "n of 2 done", rows with a mark (plus = addable, filled = done, hollow = added), title, code and credits. Tapping an addable row adds that course to the category with a toast and closes the sheet; done and added rows are disabled and tagged "Done" or "Added". The footer "Course not listed? Add it yourself" opens the usual form, preset to the trail category; Cancel goes back to the picker.
- A category whose courses are all non-credit (CSE Internship) shows "Non-credit" instead of "0 / 0 cr", in the header and in the jump list.
- Student course form, open electives: typing a course code (after a short pause) looks it up in every imported curriculum and trail list. If found, an empty Title and Credits are filled and the code field says "Found: Principles of Economics, 3 cr"; typed values are never overwritten and an unknown code says nothing. Outside the trail category the Category field carries the hint "Any course from any discipline. A course like one you already took won't count."
- Empty: "No course map for your program yet".

### Course sheet

A bottom sheet on phone, side panel on desktop, opened from any course row.

- Code, title, credits, "Non-credit" tag when it applies, the prerequisite rule in words, and "Or take instead" alternatives. For a choice slot the header shows the joined codes and titles until one is taken; afterwards it shows the course taken, and the list is titled "Other choices for this slot".
- Locked course: "You haven't met the prerequisites yet." Recording a grade still works (students fix data that way).
- Waiving: record the grade "WV". The course counts as done and earns credits, never affects CGPA, and shows the half mark.
- Own courses add Edit and "Delete course".

## CGPA and attempts (Phase 6)

Inside the course sheet, under "Your attempts":

| State       | What shows                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| No attempts | "Record a grade": quick form with Grade only ("Pick a grade"), and "Add term and faculty" for the full form |
| Attempts    | One row per attempt: grade, term, faculty; the counting one is tagged "Best"; Edit and "Delete attempt"     |
| Retake      | "Retake allowed" or "Retake not allowed" from the retake policy                                             |
| Add another | "Add an attempt" opens the full form                                                                        |
| Loading     | "Loading your attempts..."                                                                                  |
| Error       | "Your attempts did not load. You can still record a grade."                                                 |

Grade choices are compact selectable chips; the selected grade uses `brand-soft` and `brand-ink`. Full attempt form: Course, Grade, Term (optional, "Pick the term you took it in."), Faculty (optional; a picker, see below; the list loads when the picker opens; if it fails to load the sheet says so with a Retry, and the student can still choose "No faculty" and save). Buttons: "Record a grade" (quick), "Save attempt" (new), "Save changes" (edit). Toasts: "Grade saved", "Attempt updated", "Attempt deleted".

**Faculty picker.** The Faculty field is a button showing the chosen "Name (INITIALS)" or "No faculty". Tapping it opens a bottom sheet (centred on desktop) titled "Who taught it?" with a search box ("Search by name or initials", focused on open), a department filter ("All departments" or one department) and a hairline list. The first row is "No faculty". Each row shows the name with initials in brackets (no brackets when the person has none) and a muted line "designation · department". The chosen row is tinted and ticked. The search is sent to the server a moment after typing pauses and covers the whole directory, not only the rows on screen; a new search or department starts again from the first page. Search matches the start of any name word, or the start of the initials, without regard to case or accents, and ignores titles like "Dr."; exact initials rank first. Empty result: "No faculty match that search." Keyboard: type, Arrow up/down to move, Enter to pick, Esc to close. The list shows a page at a time with a "Show more" button. A faculty member a moderator has hidden is not in the list, but an attempt that already names them keeps showing the name. Attempt rows show "Name (INITIALS)".

CGPA summary (Home and Course map): the CGPA to two decimals, or "No CGPA yet"; Earned and Remaining credits; a credit bar; "Every category has its credits." once nothing remains. Only the student sees their attempts and CGPA; mods cannot.

## Class routine (Phase 9)

Everyone has their own routine, mods and admins included (they reach it from Home, since the Mod tab takes the Routine tab's place). Nobody else ever sees a user's routine, mods and admins included, and it is never used for notifications. Times are Asia/Dhaka.

### Home: next class and Today

- **Summary panel.** While a class is on, it reads "In class now" with the minutes left ("left in this class"); otherwise, if a class is still to come today, "Next class" with the minutes until it starts ("until it starts"). Below: the course code and title, the time range, and "Section 2 · Room 304 · RkZ". With no class left today, or no routine, the panel shows the degree standing as before (credits, credit bar, "Record a grade"). While the routine loads, a flat placeholder holds the panel's place so it does not swap.
- **Today.** A section header "Today" with a "Full routine" link, then today's classes in time order on a time rail: start and end on the left, a hairline, then the course, title and details. The class in progress sits on a `brand-soft` row marked "Now"; finished classes are in `faint` ink (and say "Finished" to screen readers), so neither state is colour alone. The clock refreshes every 30 seconds and when the app comes back to the foreground.
- Empty (no routine): "Add the classes you're taking this term and today's will show up here." with an "Add your routine" link. No class today: "No classes today." Loading: two flat placeholder rows. Error: "Today's classes didn't load. Check your connection and try again." with Retry.

### Routine (`/routine`)

A calendar of the current term, like a phone's calendar app, with Month, Week and Day views. The routine repeats every week of the term, so each date shows the classes held on its weekday. The view and date are in the URL (`?view=month&date=2026-10-21`); Week and today are the defaults.

- Header "Routine" with the current term (for example "Fall 2026") and the one primary button, "Add class".
- A row with the view switch (Month · Week · Day, a segmented control) and "Today" (disabled while today is shown). Under it the period on screen ("October 2026", "Oct 18 - 24", "Wednesday, Oct 21") with back and forward arrows: a month, a week or a day at a time.
- **Week** (the default): a time grid, Sunday to Saturday, 8 AM to 6 PM (wider when a class starts earlier or ends later), one hairline per hour. Each column header shows the weekday and date; today's date sits on a `brand-soft` chip, and tapping a header opens that day. Classes are rounded course-hue blocks at their times: the code (and on wider screens the time and room); classes on now use the shared current-state styling, finished ones are faint, and a thin brand line marks the current time in today's column. Classes that clash share their slot side by side; on a phone those narrow blocks drop their text, and the full label is read out and shown in the sheet. Tapping a block opens Edit class; tapping an empty slot opens "Add a class" with that day and time filled in (a 90-minute class from the nearest half hour).
- **Day**: the same grid for one date, with each block showing the code and title, the time range and "Section 2 · Room 304 · RkZ".
- **Month**: whole weeks covering the month, Sunday first. Each date shows its classes: on wider screens up to three as "8:00 AM CSE115" with "N more" after, on a phone one short course-hue bar per class. Other months' dates are faint; today's date uses the brand accent. Tapping a date opens it in Day.
- Dates outside the term have no classes; a day outside it says "This day is outside Fall 2026, so it has no classes." Term dates come from the shared term start dates until moderators can set each term's start and end.
- No classes at all: "No classes yet. Add the ones you're taking this term, or tap an empty slot on the grid." A day with none: "No classes this day."
- "Clear this term" (only when there are classes) asks first: "Clear this term's routine?" / "This deletes all N classes from this term. It can't be undone." with "Keep them" and "Clear routine". Toast "Routine cleared".
- Loading: a flat placeholder at the grid's size. Error: "Your routine didn't load" with the reason and "Try again".

### Class sheet

A bottom sheet titled "Add a class" or "Edit class", with "Times are Dhaka time. Only you can see your routine. Adding a course opens its chat."

| Field              | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Course             | A field showing the chosen code and title ("Pick a course" when empty). It opens a sheet, "Which course is this class?", with a search box ("Search by code or title", focused) over the student's curriculum courses, alternatives and own courses. Each row shows its state mark, code and title; courses the student can take now come first, then locked ones, then done ones. Search matches a code with or without spaces ("cse 2", "cse225", "115") or the start of title words ("data struct"). Arrow keys and Enter pick; "No course matches that search." when nothing does. A saved class whose course left the list keeps it. |
| Section            | A number, 1 to 99                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Days               | Seven toggles with the letters NSU prints: S M T W R F A. Helper: "The letters NSU prints: S is Sunday, R is Thursday, A is Saturday." "Pick at least one day" when none                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Starts, Ends       | Times; "Pick a start time", "Pick an end time"; the end must be after the start                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Room (optional)    | Free text as printed on the NSU routine                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Faculty (optional) | Faculty initials as printed on the NSU routine, free text (not the faculty picker)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

When the days and times clash with another class: "This overlaps another class. You can still save it." naming each clashing class, its days and its time. It never blocks saving; touching times (one ends at 10:00, the next starts at 10:00) are not a clash. Buttons: "Add class" / "Save changes"; on an existing class, "Delete class" asks "Delete this class from your routine?" first. Toasts: "Class added", "Class updated", "Class deleted".

## Moderation panel (Phases 7 and 8)

- **Review queue** (`/mod/queue`): "Review queue" with the waiting count. Tabs: Waiting, Handled, Dismissed. Waiting mixes held posts and open reports. A post is held when 3 different students reported it (it is hidden from everyone but its author and mods until a mod decides), or when its author asked a moderator to look at a rejected post. A held chat message appears as "Chat message" and, being a message, can only be approved or rejected here (there is no ask-a-moderator step for chat). A held post row shows the text (IDs and card numbers redacted), the author's username, "Rules that matched", the first reports on it with their reasons when it was hidden by reports, and "The author asked a moderator to look at this." when it applies. Actions: Approve (the post is republished and its open reports close), Reject (category plus reason). Report rows: Mark handled or Dismiss with a note; on a reported request, link or lost-and-found post also Remove, which opens a sheet "Remove this request", "Remove this link" or "Remove this post" with a required Reason (3 to 300 characters) and then the confirm sheet ("Remove request" or "Remove link", naming what is removed, who reported it and the reason; it says the open reports close and an admin can reverse it from the audit log). Toast "Link removed. Reports closed." or "Request removed. Reports closed." A report on a user has no Remove (use Users). Empty: "Nothing is waiting for you."
- **Users**: search by username prefix; rows show handle and state badges (Banned, Flagged, Muted); the user sheet offers Ban, Unban, Reset password, Clear flag, "Mute in chat" ("Change mute" while one runs) and, while muted, Unmute, each with a reason. A muted user's sheet also says "Muted in chat until 21 Oct 2026, 3:07 pm. Reason: ..." (or "until a moderator lifts it"). Muting opens the mute sheet described under [Chat](#chat); a toast says "User muted" or "User unmuted".
- **Faculty** (`/mod/faculty`, mods and admins): "Faculty" with an "Add faculty" button. The same search and department filter as the picker, plus a "Show hidden" switch; the list is searched on the server and pages in with "Show more"; rows show name (initials), "designation · department" and a "Hidden" badge. Tapping a row (or "Add faculty") opens a sheet with Name, Initials (optional), Designation, Department and NSU page (optional); "Save changes" / "Add faculty". Taken initials show under Initials, a taken name under Name. Existing rows also have a Visibility section: a required reason and "Hide" (or "Show again" for a hidden row). Toasts: "Faculty added", "Faculty updated", "Faculty hidden", "Faculty shown again". Empty: "No faculty match that search." Every change is in the audit log; admins can reverse an edit or a hide.
- **Courses** (`/mod/courses`, mods and admins): "Courses" with a curriculum picker (program and version, from the imported curricula), an "Add course" button, a search box ("Search by code or title", which also matches alternatives) and a "Show hidden" switch (with the hidden count). The slots are listed by category in curriculum order; each row shows the title, the code (joined with its alternatives), "elective", the semester, the credits and a "Hidden" badge. Each category header has "Add here". Tapping a row opens a bottom sheet with Kind (course or elective placeholder), Code, Title, Credits (halves like 1.5), Non-credit, Category (pick one or "New category..."), Semester (optional), "Or take instead" (code and title pairs, added and removed one by one; courses only) and Prerequisites as text (`CSE215 and (MAT120 or MAT125)`, `60 credits completed`; empty for none). A text mistake or a prerequisite on a course the curriculum doesn't have shows under Prerequisites; a code already used by another slot shows under Code. Existing rows also have a Visibility section: a required reason and "Hide" (or "Show again"); a hidden course leaves students' maps unless they already have a grade on it, and grades are never deleted. Toasts: "Course added", "Course updated", "Course hidden", "Course shown again". Empty: "No courses found". Every change is in the audit log; admins can reverse an edit, a hide or a show.
- **ID conflict**, **Curriculum import** and **Audit log** (admins: filter, Reverse) as described in [`moderation-flow.md`](moderation-flow.md). When the chosen file's program and version are already imported, the import screen shows a note: "Importing replaces every course of this version, including changes made in the Courses screen." The intro text says the same.

Flows for screening and the queue are in [`screening-flow.md`](screening-flow.md).

## Lost and found

Post what you lost or found and reach each other. A post that passes the screening rules is up at once; it is hidden only after 3 different students report it (see [`screening-flow.md`](screening-flow.md)). Every message is a toast.

### Feed (`/lostfound`)

- Title "Lost and found", "Post what you lost or found, and reach each other.", and a "New post" button. Under it, tabs "All", "Lost" and "Found", a search box ("Search posts", matched on the keyword) and a "Filters" button with a count badge for the filters set. "Filters" opens a panel below the bar with Category ("Any category" or one of the eight), Place (text, "Library, cafeteria") and Date (the shared date field, "Any date"). "Clear filters" sits in a space that is always reserved above the list, so nothing moves when it appears. The list is one flat panel of hairline rows, newest first, 20 at a time with "Show more". Each row (at least 96px tall) has a 72px cover (the first photo, or a plain mark when there is none; the box never changes size as images load), the title, "place · date" (for example "Library · 21 Oct 2026"), and a printed "Lost" or "Found" badge beside the category. No row carries a contact.
- While filters change, the previous rows stay (dimmed) so nothing jumps. Empty: "Nothing posted yet." / "New lost and found posts show up here." With filters on (including a tab): "Nothing matches." / "Try fewer filters or another keyword." Loading: four placeholder rows. Error: "Posts didn't load" with Retry.
- Under the list: "My posts", and the note "The app does not hold items or verify ownership. You can also check with campus security or the lost-property office."

### New post and Edit post (`/lostfound/new`, `/lostfound/:id/edit`)

One form on a flat panel. At the top, a note with an info icon: "Leave student ID numbers and card numbers out of the text. A post that contains one is rejected. Describe the item instead." The post type cannot change after saving.

| Field                          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What happened                  | Two chips: "I lost something" and "I found something"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Title                          | Placeholder "Black wallet, blue water bottle"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Category                       | A select, "Pick a category". Choosing "ID or card" swaps the note above the photo picker for the cover-the-number note below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Description                    | Placeholder "Colour, brand, marks, anything that helps", with a counter                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Place                          | A text field, placeholder "Library, 2nd floor", with quick pick chips under it from `src/shared/places.ts` (Cafeteria, Library, Library 2nd floor, Admin building, NAC, SAC, Gate 1, Gate 8). Tapping a chip fills the field; any text still works                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Date lost / Date found         | The shared date field (day, month, year). Not in the future, and not older than the post limit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Verification detail (optional) | Found posts only: something only the owner would know. Only the poster ever sees it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Contacts                       | Phone, WhatsApp and Messenger, at least one. A switch under the phone, "I use this number on WhatsApp", copies the phone into the WhatsApp field (read-only while it is on, off by default; an edit starts on when the saved WhatsApp link is the phone's own). Under the group: "Add at least one. Only students who are signed in can open your contact details." Any common format is accepted and tidied on save: `01712 345678` becomes `+8801712345678`, a WhatsApp number or link becomes a `wa.me` link, a Messenger or Facebook link or username becomes an `m.me` link. A value that cannot be read gets a toast naming the field                                                                                                                                                                                                      |
| Photos                         | A "Photos" label with the count ("1 of 3"), a note, and three tiles. Up to 3, picked and compressed to WebP in the browser (resized to 1600px, quality 0.8, location data dropped). An empty slot shows "Add", a photo has a remove button ("Remove photo 1") and, after the first, "Earlier" to move it up; the first reads "Cover". The note is always three lines tall at 390px, whichever text it holds, so choosing the category moves nothing. General: "Up to 3 photos. The first one is the cover. No documents and no faces of people." For "ID or card": "Up to 3 photos. The first one is the cover. No faces. Cover the ID or card number so it can't be read. Anyone can see the photos." Below the picker: "The app does not hold items or verify ownership. You can also check with campus security or the lost-property office." |

Buttons: "Post" or "Save changes" and "Cancel". Toasts: "Your post is up.", "Your post was updated.", or "Saved. It stays hidden while a moderator looks at it." when the edit is held. A post already held after reports can't be edited: the edit screen goes back to the post, and a save that reaches the server toasts "A moderator is looking at this post. You can edit it after they decide.". A refused post toasts the server's sentence (the daily limit of 5 posts, a new account, the posting cooldown, the photo upload cap, or the first field error). Photo toasts: "You can add up to 3 photos." for a fourth, "That file isn't a usable photo. Pick a different one." for a file that is not WebP, "That photo is too large. Pick a smaller one." or "That photo is too large in pixels. Pick a smaller one.", "That photo carries hidden data. Pick a different one.", "That file isn't a photo we can read. Pick a different one." and "That photo couldn't be prepared.".

### Post detail (`/lostfound/:id`)

- Wide screens show two columns: the photo gallery on the left (it stays in view while the details scroll) and the details on the right; phones stack them.
- **Photo gallery.** The photos sit as a stack of loose prints on `surface` cards: the first on top, the others peeking out behind it, lower and tilted. Drag or flick the top card in any direction and it flies off and slides back under the stack, or springs back if the throw was short. Under the stack, "Previous photo" and "Next photo" buttons with a counter "1 / 3" do the same, and the arrow keys work when the stack has focus. One photo is a single card with no controls and no stack. Reduced motion crossfades instead. The frame's ratio comes from the whole set (the median, between 4:5 and 4:3) and never changes while you swipe, so tall and wide photos both show whole and nothing shifts. Tapping the top card opens a full-screen viewer titled with the post's title and "Photo 2 of 3": swipe, use the arrow keys or (from `md`) the side arrows, and close with the "Close" button or Esc. A post with no photos shows no gallery and the details use one column.
- Header: the "Lost" or "Found" badge (and "Resolved" when closed), the title, then a description and rows for Category, Place and Date (dd Mon yyyy).
- **Contact.** On someone else's post, one button "Show contact details"; after the tap, a button for each contact the poster gave. Contacts are fetched only on that tap (30 an hour, otherwise a toast), so they are never in the feed or the page data; the poster alone gets their own contacts in the response, to prefill the edit form. The buttons sit in a wrapping row, each full width on a phone: "Call +880 1712-345678" (opens the dialer), "WhatsApp" and "Messenger" (open in a new tab). A WhatsApp button only appears when a WhatsApp link was saved, so a poster who ticked "I use this number on WhatsApp" shows both Call and WhatsApp for one number. The note "The app does not hold items or verify ownership. You can also check with campus security or the lost-property office." sits under them.
- The poster also sees, in place of the contact button, the verification detail ("Verification detail, only you can see this", under a lock icon) and a "Manage this post" panel. It opens with a line about the post's life: the time left ("<n> days left." style) and "You can renew it once." or "Already renewed once.", or "Resolved. It is removed from the feed and deleted later." and "Expired. It is removed from the feed and deleted later." for a closed one. An open post has "Mark resolved" (confirm "Mark as resolved": "Use this once the item is back with its owner.", "The post leaves the feed for everyone else at once."; toast "Marked as resolved."), "Edit" (disabled, in the same place, while the post is held for a moderator: the status note above explains why, and an edit sent anyway is toasted "A moderator is looking at this post. You can edit it after they decide.") and "Renew" (once, 30 more days: toast "Renewed for another 30 days."; a second try toasts "You've already renewed this post once." and the button stays aria-disabled), and every post has "Delete this post" (confirm "Delete this post": "This removes your post for everyone straight away. You can't undo it.", "Nobody can see it or its contact details any more."; toast "Your post was deleted." and the screen goes to My posts). Others see "Report this post" with the shared report sheet.
- Status note (poster only): "Hidden while a moderator looks at it. Your post is shown to others again once it is approved." after 3 reports, or "A moderator didn't approve this post." with the category message and the button "Ask a moderator to look" (toast "A moderator will take another look.").
- A post that was resolved, expired or removed shows "This post isn't available." / "It was resolved, it expired or it was removed." to everyone but its poster and mods. Loading: a placeholder. Error: "The post didn't load" with Retry.

### My posts (`/lostfound/mine`)

The poster's own posts, any status, as the same rows with a state badge: Live, Resolved, Expired, Not approved, or "Hidden for review" while a moderator looks. Empty: "No posts yet." / "Lost or found something? Post it here." Loading: three placeholder rows. Error: "Your posts didn't load" with Retry.

### Notifications

| Inbox row                                                    | Opens                        |
| ------------------------------------------------------------ | ---------------------------- |
| "A found post may match your lost item"                      | That post                    |
| "Your post is hidden for now"                                | That post (the author's own) |
| "Your post is live" or "Your post wasn't approved"           | That post                    |
| "A moderator removed something you posted" (with the reason) | My posts                     |

## Chat

Talk live with the students of your program, in one room per program. A message that passes the screening rules is up at once; it is hidden only after 3 different students report it (see [`screening-flow.md`](screening-flow.md)), and it disappears for everyone 24 hours after it was sent. The rules are in [`legal-drafts.md`](legal-drafts.md) and are not shown in the app yet. How it works behind the screen is in [`chat-flow.md`](chat-flow.md). Every message to the user is a toast.

### Chat list (`/chat`)

An ordinary screen on a phone (wordmark, floating tab bar, scrolls like the others), titled "Chat". One row per chat: a mark (the program room's icon, or the course's hue with its department letters), the name (program name, or course code), a one-line preview ("alice: see you", "You: thanks", "No messages yet" when there is none or it expired), the time (today's time, else "21 Oct 2026", Asia/Dhaka) and an unread dot (screen readers hear "Unread."). The program room is first, then this term's course rooms in the server's order (newest message first). With no course in the routine the last row reads "Add your classes to open their chats" and links to the routine. Mods and admins also get a "Browse rooms" button that opens the room picker; an account with no program room and no courses sees "Pick a room" instead of rows. Loading is five placeholder rows; failure is "The chats didn't load" with Retry. The list refreshes with the inbox poll and when the window regains focus, and an open room updates its own preview as messages arrive. From `lg` the list stays on the left (hairline separated, no shadow) beside the open room, with the open row marked, or beside a quiet "Pick a chat" pane. Opening a room from the list pushes it on phones, so Back returns to the list, and replaces the open room from `lg`, so switching rooms does not pile up history. Old `/chat?program=54` links go to `/chat/program?program=54`; `/chat/course/cse225L` goes to `/chat/course/CSE225`.

### Chat room (`/chat/program`, `/chat/course/<code>`)

- **Layout.** A full-screen surface: no wordmark header, no phone tab bar, and the page never scrolls, only the list of messages. On a phone and up to `md` it fills the screen with a back button (aria label "Back", which returns to the list, never out of the app), the room below it, and the composer at the bottom in place of the tab bar. From `lg` it fills the area beside the chat list, with no back button; the message column and the composer are capped at a reading width and centred. When the on-screen keyboard opens on a phone the screen shrinks to the visible area, so the composer stays above the keyboard, and toasts sit above the composer.
- **Header.** The room's program name as the title, for example "BS in Computer Science & Engineering", and one status line under it that is always there, so its height never changes: "Messages disappear after 24 hours" in the program room, "Messages and files disappear after 7 days" in a course room, "Reconnecting…" once the live connection has been down for 2 seconds, and "No program yet" for an account without a room. For a mod or admin the title is a button with a chevron (screen readers hear "<program name>. Change room") that opens the room picker.
- **Messages.** Oldest at the top, newest at the bottom, grouped by day with a divider reading "Today", "Yesterday" or the date as "21 Oct 2026". Others' messages sit on the left on a `surface` bubble with the author's username above (once for a run of messages by the same person). Yours sit on the right on a `brand-soft` bubble, named "You". Each bubble ends with the time ("3:07 pm"). Bangla text uses Noto Sans Bengali. Links open in a new tab. A message that mentions you has a 2px accent edge and a "Mentioned you" line above its text; `@username` is bold in the accent colour. Reaction counts sit under the text as small chips (emoji and count); tapping one removes your reaction or swaps it for that one. A reply shows a quote of the original in a tinted box above its text, with the author and the first words (cut at 100 characters); tapping it jumps to the original when that is loaded. When the original has expired, been removed or is held, the quote reads "Message unavailable". Each message has a 44px "Message actions" button (always there on touch, revealed on hover or focus with a mouse).
- **New messages.** At the bottom, the list stays pinned to the newest message. Scrolled up, it never moves under your finger, and a floating "New messages" button appears when someone else writes. Your own message always scrolls into view. Scrolling near the top loads the next older page.
- **Composer.** A text field "Write a message" (it grows to about five lines, then scrolls) and a trailing button that is a microphone ("Record a voice note") in a course room while the field and the files panel are empty, and "Send message" otherwise (off while the field is empty); both sit in the same place and size. Enter sends with a mouse or hardware keyboard and Shift+Enter starts a new line; on a touch keyboard Enter starts a new line and the button sends. Enter never sends while a Bangla keyboard is composing. A character count such as "420/500" appears from 400 characters, in a line that is always reserved, and turns red past 500. Typing `@` opens a list "People to mention" above the composer with the usernames from the messages already loaded: arrows move, Enter or Tab picks, Esc closes. Tapping Reply puts a strip above the field, "Replying to <username>" with the quote and a "Cancel reply" button.
- **Unsent messages.** A message you just sent shows at once, faded, with "Sending…". If it did not reach the server it stays with a red "Not sent" and two buttons, Retry and Discard. Retry sends it again as the same message, so it cannot arrive twice. A message the server refuses is removed from the list, a toast says why, and its text goes back into the composer so it can be fixed (when the composer is empty).
- **Files and photos (course rooms only).** The program room has no attach button. In a course room an "Attach files" button sits left of the field. It picks several files or photos at once (up to 5 per message; a sixth toasts "You can attach up to 5 files to a message."). Photos, HEIC included, are converted to WebP on the phone before they upload; if that fails a toast says so and nothing uploads. Other allowed files upload as they are. Above the field, a files panel with the hint "Check files for your student ID before sending." lists each file in a fixed 48px row: a thumbnail or type icon, the name, "size · state" (Waiting, Preparing photo, Uploading 40%, Ready, Didn't upload), a thin progress bar, Retry after a failure and Remove (Cancel while running, which aborts the upload). A row never changes height. Send is on with text or at least one ready file, and off with the reason in its accessible name while a file uploads or has failed ("Sending waits for the uploads." / "Retry or remove the file that didn't upload."); Enter respects the same rule. A message may be only files. If the server refuses the message, its text, reply and files return to the composer; if the files are gone ("files_unavailable"), the text returns and a toast explains. Muting, changing room or leaving cancels the uploads.
- **Photos and files in bubbles.** A photo reserves its shape before it loads (clamped between 3:4 and 8:5), loads lazily, and fades in; if it fails it shows a quiet "Photo unavailable" box. Two to five photos form a two-column grid. Tapping a photo opens the full-screen viewer (swipe, close, Escape) and never the actions sheet. Alt text is "Photo from <username>". Other files are hairline rows with a type icon, the truncated name, "EXT · size" and a Download button; a failed download is a toast. A voice note is a fixed-size player (play/pause, its waveform, its length): played bars are accent, unplayed muted, the fill glides with the sound and a small dot marks the position; dragging the waveform seeks. The waveform shows before the note is played, without downloading it; a note without one shows an even row of small bars. A message with no text shows no empty text block. Reply bars, quotes, delete and remove confirmations, and the chat list preview name a text-less message "Photo" or its file name; Copy is hidden when there is no text; deleting says "Its file goes too." / "Its files go too.", or "The voice note is deleted with it." for a voice note. Only the sender of a pending message sees it before it is confirmed; its photos show at once from the local copy. Mods see the same photos and file rows in the review queue and in reports.
- **Voice notes (course rooms only).** The microphone button asks for the microphone only when tapped. The composer row is replaced at the same height by Cancel, a recording dot, a live waveform of the microphone (thin rounded bars, the newest entering at the right and sliding left, silence as dots; screen readers hear "Recording") and a "0:07 / 2:00" timer (only the elapsed time under 420px; it turns red for the last 10 seconds), and Stop; Esc stops and keeps the recording. It stops by itself at 2:00 and when the app is hidden, and goes to review: Delete, a player (the recording's own waveform as its progress bar, and its length), and Send. Under one second toasts "Hold on for at least a second" and discards. A refused microphone toasts by cause (blocked: how to allow it; none found; busy). A failed send toasts and the note stays in review for Retry. If the server refuses a sent note it returns to review when the composer is free, otherwise a toast says it was dropped. Muting discards the recording. Leaving the room while recording or reviewing asks "Discard voice note" first (Back, list links, room switch, closing the tab). Players play one note at a time, load on the first tap, and offer Download when the browser cannot play it. Mods get the same player in the queue and reports.
- **7 days notice.** In a course room the top of the history, and the empty state, say that messages and files disappear after 7 days and to save what you need.
- **Muted.** In place of the composer, a tinted note of the same height: "You're muted in chat" and "Muted until 21 Oct 2026, 3:07 pm. <reason>" or "Muted until a moderator lifts it. <reason>". You can still read, scroll, report and delete your own messages. Tapping a reaction toasts "You're muted in chat, so you can't react right now." The note goes by itself when the end time passes.
- **Loading.** Six placeholder bubbles on both sides, and a placeholder where the program name goes. **Error:** "The chat didn't load" / "Check your connection and try again." with Retry. **Empty:** "Nobody has written yet" / "Be the first. Say hi to your program." (a course room: "Say hi to your class."). **Not open to you** (a course room that is not in your routine this term, or that left it while you were in it; the server answers 404 and closes the socket): "This chat isn't open to you" / "It opens when the course is in your routine this term." with "Open your routine", no composer, no reconnecting. **No room:** a student sees "Pick a program" / "You aren't in a program yet. Pick one to open its chat."; a mod or admin without a program sees "You aren't in a program, so pick a room to open its chat." above the list of rooms.
- **Notifications switch (course rooms).** A 44px bell button at the right of the room header, labelled "Notifications for CSE327", pressed (bell) while notifications are on and unpressed (bell with a slash) while off. It only appears for a person whose own routine has the course (a mod browsing the room has none), never in a program room. It flips at once; the toast says what happened: "Notifications off for CSE327. You'll still see the unread dot." or "Notifications on for CSE327."; a failure puts it back with the server's reason as a toast. The word "mute" is never used (it means a moderator's chat mute). The title keeps its space down to 320px.
- **Opening at a message.** A mention or reply notification opens `/chat/course/<code>?message=<id>`. Once the room has loaded, the message is scrolled into view (no animation with reduced motion), marked for a moment with the same outline as a jump to a quoted original, and given focus so a screen reader reads it. If it is not on the first page, older pages are loaded until it is found, until the loaded messages are older than it, or for at most 10 pages. When it is gone (deleted, hidden or expired) the room opens at the bottom with the toast "That message is gone. Here is the room." The parameter is then removed from the address, so a refresh does nothing more and a second link to the same room works again. A room from a finished term, or one the person left, shows "This chat isn't open to you".
- **Mentions read on opening.** Opening a course room that has an unread mention or reply row marks that row read (one small call, made only when the unread answer lists the room), so a stale unread row never silences later mentions there. A mention that arrives while the room is open and shown is read the same way a few seconds later.
- **Held.** A message held for a moderator (only after reports, or while testing) toasts "A moderator will look at your message before it shows up." and does not appear in the room for anyone, you included. If a moderator approves it, you get an inbox row "A moderator approved your chat message"; it shows in the room again only while it is under 24 hours old.
- **Reconnecting.** When the connection drops, the screen stays readable and the status line says "Reconnecting…" only if it stays down for 2 seconds. It catches up by itself, so messages, deletions and reaction counts missed meanwhile appear when it is back.

### Message actions sheet

The "Message actions" button on a message opens a bottom sheet (centred from `md`) titled "Message". At the top, a row of the six reactions (👍 Like, ❤️ Love, 😂 Haha, 😮 Wow, 😢 Sad, 😡 Angry), each a 44px target, your current one marked; tapping one closes the sheet and applies it, and tapping your current one removes it. Below, 56px rows:

| Row            | Who                      | What it does                                                                                                                                                                                         |
| -------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reply          | everyone                 | Starts a reply and puts the cursor in the composer                                                                                                                                                   |
| Copy text      | everyone                 | Copies the message. Toast "Copied", or "Couldn't copy. Select the text instead."                                                                                                                     |
| Delete         | the author, own messages | Confirm sheet "Delete message": "This removes your message for everyone in the room." with the message, and "Replies to it will show “Message unavailable”." Button "Delete"                         |
| Report         | others' messages         | The shared report sheet "Report this message" with "What is wrong" and "Send report". Toast "Report sent. A moderator will take a look."                                                             |
| Remove message | mods and admins          | Sheet "Remove this message" with a required reason, then the confirm sheet "Remove message". Toast "Message removed"                                                                                 |
| Mute in chat   | mods and admins          | Always shown so the sheet never changes size; dimmed until the author is looked up, and while the viewer may not act on them (a mod on a mod or an admin). Becomes "Unmute" when the author is muted |

Remove sheet: "It disappears for everyone in the room and any reports on it close. An admin can reverse it from the audit log." The reason field says "The author sees this reason in their inbox. It also goes in the audit log." The confirm sheet says "This message will be removed for everyone in the room.", lists From, Message and the reason, and adds "Any open reports on it close as handled." and "The author is told it was removed and sees your reason. An admin can reverse the removal from the audit log."

### Mute sheet

Opened from "Mute in chat" or "Unmute" in the actions sheet, or from a user's sheet in Users. Title "Mute <username>" or "Unmute <username>". Muting says "They can still read and report in chat, but can't send messages or react." and asks "How long" with six chips: 1 hour, 6 hours, 12 hours, 1 day (the default), 1 week and Until lifted. A required reason follows, with the hint "They see it next to when the mute ends. It also goes in the audit log." (unmuting: "It goes in the audit log.", and the sheet says "They can send messages and react in chat again."). Buttons "Mute" and "Unmute". The confirm sheet "Mute user" says "<username> will be muted in chat.", lists the user, the length and the reason, and adds "They can read and report, but can't send messages or react, in any room.", then "It lasts until a mod unmutes them." or "It ends by itself. You can unmute them sooner.", and "They see when it ends and your reason. A mute that is already running is replaced." Toasts "User muted" and "User unmuted". The muted person's open chat flips to the muted note within a moment.

### Room picker (mods and admins)

A bottom sheet titled "Choose a room" with "Programs, and courses with a recent message. Type a course code to open any course.", a search box "Search rooms" and a fixed-height list: "Course rooms, last 7 days" (code and "Last message today"; no member information) then "Programs" (name and two-digit code), the current room ticked. Typing a well-formed course code that is not listed ("cse327", "CSE 327L") adds a row "Open CSE327". Picking a room replaces the address (`/chat/program?program=<code>` or `/chat/course/<code>`), so Back does not step through rooms; picking your own program drops the parameter. The list is fetched again when it is older than 30 seconds. Empty search: "No room matches that." Error: "The programs didn't load" / "Check your connection and try again." with Retry. Loading: six placeholder rows. Mods and admins can read and write in any room. The Chat dot covers every room of their own (program and courses) except the one on screen; reading a program room they opened from the picker does not clear their own room's dot.

### Toasts

| When                                       | Toast                                                                                                                                                                             |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A message is refused (a rule)              | The sentence for the category, worded for a message, for example "This message seems to include personal details, like an ID or a card number, which can't be posted on UniLink." |
| A message is refused (a link)              | "Link shorteners aren't allowed. Paste the full link instead", "Use the https link. Plain http links aren't allowed" or "Use a full https link to a public website"               |
| Sending while muted                        | "You're muted in chat, so you can't send messages or react right now."                                                                                                            |
| After rejected messages (probing cooldown) | "You can send messages again shortly. Try again later."                                                                                                                           |
| Too many messages or reactions             | "Too many attempts. Try again later."                                                                                                                                             |
| Replying to a message that is gone         | "That message is no longer there, so it can't be replied to."                                                                                                                     |
| Message held for a moderator               | "A moderator will look at your message before it shows up."                                                                                                                       |
| Reacting to a message that is gone         | "That message is gone, so it can't be reacted to."                                                                                                                                |
| A reaction did not save                    | "Couldn't save your reaction. Try again."                                                                                                                                         |
| Older messages did not load                | "Older messages didn't load. Try again."                                                                                                                                          |
| A report is sent                           | "Report sent. A moderator will take a look."                                                                                                                                      |

### Notifications

Program chat creates no inbox row and no push for ordinary activity: a mention, a reply or a reaction there does not notify anyone. Course rooms notify for mentions and replies only. The shared moderation notices reach an author in both:

| Inbox row                                                                                                   | Opens                     |
| ----------------------------------------------------------------------------------------------------------- | ------------------------- |
| "A moderator approved your chat message"                                                                    | Chat                      |
| "Your post is hidden for now" (after 3 reports)                                                             | Chat                      |
| "A moderator removed your chat message"                                                                     | Chat                      |
| "Someone mentioned you in CSE327" or "Someone replied to you in CSE327" (label "Course chat"; never a name) | That room, at the message |

## Grade planner (Phase 9b)

A third view in Courses where a student sets a target CGPA, tries mock grades and reads advice on whether the remaining courses reach it or a few retakes are worth paying for. It is private to the student, and the advice is arithmetic on their own grades, never a promise. How the advice is worked out is in [`planner-flow.md`](planner-flow.md).

### Planner (`/courses?view=planner`)

- **View switch.** The Courses header has a segmented switch: List and Planner on a phone; List, Planner and Roadmap from `md`. The view is in the URL (`?view=planner`).
- **Layout.** On a phone the CGPA and target panel comes first, then the tabs. From `xl` the panel is a 360px column beside the tabs.
- Loading: a flat placeholder panel and four placeholder rows. Error: "Couldn't load your grades" / "The planner needs them. Check your connection and try again." with Retry.

### Your CGPA and target

| Element         | Notes                                                                                                                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title           | "Your CGPA", with an "At target today" badge once the real CGPA is at or above the target                                                                                                                                              |
| Current         | The CGPA to two decimals, or "–" with the note "No grades yet"                                                                                                                                                                         |
| Projected       | The CGPA with the mock grades, with the note "With 2 mock grades" (or "With 1 mock grade"). Equal to Current when there are no mocks                                                                                                   |
| Target CGPA     | A text field with a decimal keypad, placeholder `3.50`, and the button "Save target". Helper: "From 0.01 to 4.00, above your CGPA." while no target is saved, "Set a higher target to keep going." once it is reached                  |
| Field errors    | "Enter a number between 0.01 and 4.00." and "Use at most two decimal places." from the shared schema; from the server "Your CGPA is already 3.35. Set a target above it." Any other error is a toast. Toast on success: "Target saved" |
| Target problems | Loading: two flat placeholder bars. Error: "Your target did not load." with "Try again"                                                                                                                                                |

### Tabs

A tab row under the panel: **Advice**, **Retakes** (with its row count) and **Upcoming** (with its row count). Retakes and Upcoming appear only while they have rows; if the open list empties, the screen falls back to Advice.

**Advice**

- Title for the outcome: "Target reached" or "Reached with your mock grades", "Too early to call", "No retakes needed", "One retake would help" or "A few retakes would help", "A stretch", "Out of reach" or "Too many retakes needed", then one short sentence ("On track without retakes.", "Retaking 2 courses gets you there.").
- Hairline rows: "Predicted at graduation", "Needed in your remaining N credits" ("over 4.00" above 4.00, "Any passing grade" at or below 0) and "Your usual average there". Out of reach adds "Best case" and "Straight A's". Too early and reached show no rows.
- "Suggested retakes" (or "Retakes that help most" when out of reach): one row per course with the state mark, code, title, credits and the move, such as `D → C+` (read out as "D to C+").
- Foot: what the predictions rest on ("Predicted from your grades by category (average 3.22)." or "Rough until you have 8 graded courses (2 so far). Best case assumes A-." or, while too early, "Predictions start at 8 graded courses (2 so far).") and "Estimates only. Retake rules and fees are set by NSU."
- No target: "Set a target CGPA to see what you need." While the target loads: two placeholder lines. If it failed: "No advice until your target loads."

**Retakes** and **Upcoming**

- A line "Try a grade on any course. Mocks stay on this device." and, once any mock is set, "Clear mock grades".
- One hairline list. Each row: state mark, code, title, "3 cr · best D" (or "3 cr · General Education" for a course with no grade yet), a grade picker (No mock, then A to F) and, once picked, a "Mock" badge on a `brand-soft` row. Under a mocked past course: "Retake: D becomes B." or "No change: your best stays B+." Mocks stay in this browser, per account and curriculum version, and never change anything outside the planner.
- **Retakes** lists graded courses a retake is allowed on (best grade below B+), worst grade first, with "2 courses hidden: already B+ or better." under the list. **Upcoming** lists every unfinished credit-bearing slot, including elective slots with no course picked, each taking a first-attempt mock; a required course that only has an F reads "best F".
- A list opens on its first 10 rows plus any row with a mock; "Show all 24" shows the rest.
- Nothing left: "Nothing left to plan", under the advice panel.

## Materials (Phase 10)

Students ask for course materials and answer with a link or with files, and share links or files straight with classmates. Files are kept for a short time only (7 days, or 24 hours after they're marked received). Only the student who asked can see a response; only a share's recipients can open it. Times are Asia/Dhaka. The flow, file types and limits are in [`resource-flow.md`](resource-flow.md).

### Materials (`/resources`)

- Header "Materials" with "Ask for notes, send them to someone who asked, or share them with classmates." and the buttons "New request" and "Share".
- A tab row: **Help others** (with a count of requests the student has not answered yet), **My requests** and **Shared**. My requests is the default; `?tab=help` opens Help others and `?tab=shared` opens Shared. Switching tabs replaces the URL entry, so Back leaves the screen.

**Help others**

- One flat panel of hairline rows. Each row: the course chip and the faculty name ("Name (INITIALS)"), the note (two lines at most), then a line with a "Same faculty" tag when the student had that faculty member, the time left ("3 days left", "Under an hour left") and "You sent a link" or "You sent 2 links". A chevron ends the row; tapping it opens the request screen.
- Order: same faculty first, then the soonest to expire. At most 50 rows. It lists open requests for any course the student has recorded (whichever faculty member taught it) and faculty-only requests for a faculty member the student had. It never shows who asked or any link.
- Empty: "Nothing to help with right now." / "Requests for courses you've recorded show up here." Loading: three placeholder rows. Error: "Requests didn't load" with Retry.

**My requests**

- Under the tabs, a line with an info icon: "A request that expires without an accepted link is deleted. Once you accept a link, the request and its links are deleted 3 months later. Save what you need before then."
- One flat panel per request, newest first, 20 at a time with "Show older". The head shows the course chip and the faculty name, a state badge (Open, Fulfilled, Expired), the note and an expiry line: "3 days left. Expires 20 Nov, 6:00 pm, then it is deleted.", "Fulfilled 12 Nov. Deleted on 10 Feb." or "Expired 5 Nov. It is deleted automatically."
- A request that is not published shows a status note: "Hidden while a moderator looks at it. Your request is shown to others again once it is approved." (it was reported by 3 students) or "A moderator didn't approve this request."
- Under the head, one hairline row per response (a link or files): the sender's username, a line "Took it with the same faculty" or "Different faculty, or not recorded" (only when the request names a faculty member), the time since it was sent, the sender's note, then the buttons. "Open on drive.google.com" opens the link in a new tab (named for its host, `noopener noreferrer nofollow`). While the request is open and the link is undecided there are "Accept" and "Turn down"; otherwise an "Accepted" or "Turned down" badge. Every link has a "Report" button.
- A file response lists each file (name, size, "Available until 20 Nov, 6:00 pm", "Expired" or "Removed") with a "Download" link on available files, then "Mark received" (or a "Received" badge). Marking received tells the sender, and the files are deleted 24 hours later. The info line under the tabs adds the file keep sentence.
- With nothing sent: "Nothing sent yet. You'll get a notification when a link or file arrives." (open) or "Nothing was sent."
- **Accept** opens a confirm sheet, "Accept this link": "Accepting closes your request. You can't change your mind afterwards.", "Sent by `username`", and three effects: no more links can be sent, the sender is told, and the request and its links are deleted 3 months from now. Button "Accept link", toast "Link accepted. Thanks for closing the loop." **Turn down** acts at once: toast "Link turned down".
- Empty: "No requests yet." / "Ask for a course's notes and students who took it are told." with "New request". Loading: a flat placeholder panel. Error: "Your requests didn't load" with Retry.

### New request (`/resources/new`)

Title "New request", "Ask other students for materials." One form on a flat panel.

| Field                                | Notes                                                                                                                                                                                                            |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Course (optional)                    | A button showing the chosen code ("Any course" when empty) that opens the course picker "Which course?" over the courses on the student's own course map; an X button clears it                                  |
| Faculty (optional)                   | The faculty picker, "Which faculty member?". Helper under it: "Pick a course, a faculty member, or both. Students who took what you pick are told." With neither: "A request needs a course, a faculty, or both" |
| What are you looking for? (optional) | A text box, placeholder "Midterm notes, past papers, lecture slides", with a counter "0 / 300"                                                                                                                   |
| Keep it open for                     | Five choices: 1 day, 3 days, 7 days (the default), 14 days, 1 month. Helper: the two deletion sentences from My requests                                                                                         |

Buttons: "Post request" and "Cancel" (both return to Materials). Toast: "Request posted. You'll get a notification when someone sends a link." A clean request is published at once. A refused post is a toast with the server's sentence: the daily limit, "You can have 10 open requests at a time.", or, for a new account, the title "New accounts can't post yet" with how long to wait.

### Help with a request (`/resources/:id`)

Reached from a notification ("A student is looking for a resource") or a row on Help others.

- Title "Help with a request". The request in a flat panel (course chip, faculty, note, expiry line), then "Only the student who asked can open your link, and they see your username next to it."
- Two choice tiles: **Share a link** (default) and **Upload a file**. Only the chosen form shows; switching never sends the other one.
- **Upload a file**: "Add files" (up to 5; "0 / 5 files"), the allowed types and "Up to 50 MB each.", then one row per file with its size, "Uploading 40%" and a progress bar, "Uploaded" or "Didn't upload" with Retry, and Remove (Cancel while uploading). An unsupported or oversized file is refused with a toast before upload. "Send files" waits for every file; toast "Files sent. You'll get a notification when they're received."
- **Share a link** form: Link (a URL field, placeholder `https://drive.google.com/...`; helper "Any https link: Google Drive, YouTube, Samsung Cloud, transfer.it and so on. Make sure anyone with the link can open it."; errors "Use a full https link to a public website" and "Link shorteners aren't allowed. Paste the full link instead") and Note (optional, placeholder "What is in it, for example Midterm notes, Spring 2026", counter "0 / 300"). Button "Send link". Toast "Link sent. You'll get a notification if it is accepted." A clean link is published at once. A refused send is a toast with the server's sentence ("You can't send a link to your own request.", "This request is no longer open.", "This request can't take another link from you.", or the new-account wait).
- **What you sent**: the student's own links and files for this request, each with the host, the time since, the note, a badge (Sent, Accepted, Turned down) and, when held or not approved, the same status note as above. Never anyone else's link.
- A ghost button "Report this request" opens the report sheet.
- Closed (fulfilled, expired, hidden or removed, or an id that does not exist): "This request is closed." / "It was fulfilled, it expired or it was removed. Thanks for looking." with "Back to inbox". Opening your own request goes to My requests. Loading: a flat placeholder panel. Error: "The request didn't load" with Retry.

### Report sheet

A bottom sheet titled "Report this request", "Report this link or files" or "Report this share", with "Say what is wrong, such as a link that isn't what it claims or a request that breaks the rules. Moderators read every report." One field, "What is wrong" (3 to 300 characters, the shared reason rule), and the buttons "Send report" and "Cancel". Toast "Report sent. A moderator will take a look." A second open report from the same student on the same target is refused with "You already reported this." The report reaches the review queue, where a request is labelled by course and faculty and a link by its address.

### Notifications

| Inbox row                                                                                              | Opens                                                               |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| "A student is looking for a resource"                                                                  | Help with a request                                                 |
| "Someone answered your request"                                                                        | My requests                                                         |
| "A student shared material with you"                                                                   | The share                                                           |
| "What you sent was received"                                                                           | The share, or Help others for a response to a request               |
| "Your link was accepted"                                                                               | Nothing: the row is only marked read                                |
| "A moderator removed your request for materials" or "A moderator removed a link you sent to a request" | Materials. The second line reads "Reason: <the moderator's reason>" |

Every resource notification (requests, responses, shares, receipts and moderator decisions on any of them) shows a small "Resource sharing" label above its title in the inbox. Personal messages are not part of this; they will be a separate category.

### Shared (`/resources?tab=shared`)

- An info line: the file keep sentence and "Shares stay in your history for 3 months."
- **Shared with you**: one row per share, newest first, 20 at a time: "From `username`", what it is ("Link · drive.google.com" or "2 files") and the note, the time since, and a badge when there is one (Received, Expired, Withdrawn, Removed). Empty: "Nothing shared with you yet."
- **You shared**: "To 3 students", the content line, and a badge: "1 of 3 received", "Received by all", "Waiting for review", "Not approved", "Expired", "Withdrawn" or "Removed". Never who the students are. Empty: "You haven't shared anything." with "Share something".

### Share materials (`/resources/share`)

- Title "Share materials", "Send a link or files straight to classmates.", and "Each student gets it in their inbox with your username. Nobody sees who else got it."
- **What**: the same two tiles and forms as Help with a request (link, or files with progress and Retry), and a note.
- **Who**: "Find students" (type 2+ letters of a username; results are usernames with "Add"), "Picked by name: N" with each student as a removable pill (a student who can no longer receive shares is marked "Can't receive"), and an optional **Batch** row of years ("None", 2026, 2025, ...) with the count it reaches: "Admitted 2023 (IDs starting 23): 41 students on UniLink." The batch members are never listed.
- A reserved line "Sends to N students" (the server's deduplicated count), then "Review and send", which always opens a confirm sheet ("Send to N students", what is sent, that nobody sees the other recipients, that a withdrawal does not undo downloads, and the file keep sentence). If the selection changed in between, the send is refused with the new count and the line updates.

### A share (`/resources/shares/:id`)

- Title "Shared with you" or "You shared". One panel: from whom / to how many, the content line, the time and badge, the note, then the files with Download links, "Open on drive.google.com" for a link, and "Mark received" (recipient) or "Withdraw" (sender, with a confirm sheet).
- A recipient sees "A moderator removed this share.", "The sender withdrew this share." or "The files have expired and were deleted." when it can no longer be used, and "Report this share". A share that is not theirs, or held: "This share isn't available."
