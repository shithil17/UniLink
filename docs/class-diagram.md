# Class diagram (Phases 0 to 9, 12 and 13c)

Domain model from `src/server/db/schema.ts`, plus the shared strategy objects and helpers. Times are UTC epoch ms. "Private" fields never appear in a response to anyone but the owner.

## Data model

```mermaid
classDiagram
  class User {
    +int id
    +string username
    +string studentKey  «private, unique»
    +string studentSuffix  «private»
    +int admissionYear
    +Role role
    +int bannedAt?
    +bool mustChangePassword
    +string fullName?  «private»
    +string email?  «private, unique»
    +int postingBlockedUntil?
    +int probingFlaggedAt?
    +int createdAt
  }
  class Session {
    +int id
    +string tokenHash
    +int expiresAt
  }
  class Curriculum {
    +int id
    +string programCode
    +string name
    +string version
    +int effectiveFromYear
    +real totalCredits
  }
  class Course {
    +int id
    +int position
    +Kind kind  «course | elective»
    +string code
    +string title
    +real credits
    +string category
    +bool nonCredit
    +int semester?
    +Alternative[] alternatives
    +PrereqRule prereq?
    +bool hidden  «set by a mod; the row and its code stay»
  }
  class StudentCourse {
    +int id
    +string code
    +string title
    +real credits
    +string category
    +bool excluded
  }
  class Attempt {
    +int id
    +string courseCode
    +string grade
    +int termYear?
    +Season termSeason?
  }
  class RoutineEntry {
    +int id
    +int termYear
    +Season termSeason
    +string courseCode
    +int section
    +string days
    +int startMinutes
    +int endMinutes
    +string room
    +string facultyInitials
  }
  class Faculty {
    +int id
    +string name
    +string initials?  «unique, any case»
    +string designation
    +string department
    +string nsuPage?
    +bool hidden
  }
  class Notification {
    +int id
    +string type
    +json payload
    +int readAt?
  }
  class PushSubscription {
    +int id
    +string endpoint  «unique»
    +string p256dh
    +string auth
  }
  class Report {
    +int id
    +string targetType
    +string targetId
    +string reason
    +ReportStatus status  «open | resolved | dismissed»
    +int resolvedAt?
    +string resolveNote?
  }
  class AuditLog {
    +int id
    +string actor  «user id, automod or system»
    +string action
    +string targetType
    +string targetId
    +json before  «snapshot»
    +string reason?
    +int reversesId?  «unique»
  }
  class RateLimit {
    +string key
    +int windowStart
    +int count
  }

  class ModeratedPost {
    <<abstract>>
    +int id
    +int authorId
    +PostStatus status  «published | pending_review | rejected»
    +ReasonCategory moderationCategory?
    +string moderationFlags?  «JSON rule names»
    +real moderationConfidence?
    +string moderationModel?
    +int moderationAppealedAt?
    +int deletedAt?
  }

  class ChatMessage {
    +int id
    +int authorId
    +string programCode  «the room»
    +string body
    +int replyToId?  «not an enforced key: a purged original reads as unavailable»
    +string clientId  «unique per author, makes a retry safe»
    +int createdAt
    +int deletedBy?
  }
  class ChatReaction {
    +int messageId
    +int userId
    +ChatReactionKey reaction  «like | love | haha | wow | sad | angry»
    +int createdAt
  }
  class ChatMute {
    +int userId  «one row per user»
    +int mutedBy?
    +string reason
    +int mutedAt
    +int expiresAt?  «null means until lifted»
  }

  class LostFoundPost {
    +LostFoundType type  «lost | found»
    +string title
    +LostFoundCategory category
    +string description
    +string place
    +string date  «Asia/Dhaka day»
    +string phone?  «contacts, only read by the contact endpoint»
    +string whatsapp?
    +string messenger?
    +string verificationDetail?  «private to the poster»
    +LostFoundState state  «open | resolved»
    +int resolvedAt?
    +int expiresAt
    +int renewals  «0 or 1»
    +int announcedAt?  «possible-match notices sent»
  }
  class PostPhoto {
    +string targetType
    +int targetId  «not an enforced key: each post type has its own table»
    +string key  «unique, R2 object name»
    +int position  «0 is the cover»
    +int width
    +int height
    +int bytes
  }

  User "1" --> "*" Session
  User "1" --> "*" ModeratedPost : writes
  User "1" --> "*" Attempt : owns
  User "1" --> "*" StudentCourse : owns
  User "1" --> "*" RoutineEntry : owns
  User "1" --> "*" Notification : receives
  User "1" --> "*" PushSubscription : devices
  User "1" --> "*" Report : files
  ModeratedPost <|-- ChatMessage
  ModeratedPost <|-- LostFoundPost
  LostFoundPost "1" --> "0..3" PostPhoto : photos, deleted with it
  ChatMessage "1" *-- "*" ChatReaction : deleted with it
  User "1" --> "*" ChatReaction : reacts
  User "1" --> "0..1" ChatMute : muted in chat
  ChatMessage ..> ChatMessage : replies to
  User "1" --> "0..*" Report : resolves
  Curriculum "1" *-- "*" Course
  Faculty "0..1" <-- "*" Attempt : taught by
  AuditLog "0..1" <-- "0..1" AuditLog : reverses
  Attempt ..> Course : courseCode
  Attempt ..> StudentCourse : courseCode
  RoutineEntry ..> Course : courseCode
  User ..> Curriculum : program + admission year
```

An attempt refers to a course by code, not by key: the code is a curriculum slot, one of its alternatives, or one of the user's student courses. A routine entry names its course the same way; its days are NSU day letters in week order (`MW`) and its times are minutes after midnight in Asia/Dhaka, and it is private to its owner. A report's target is a `(targetType, targetId)` pair so a new post type needs no migration. `ModeratedPost` is the shared column set (`moderationColumns`) every post table spreads in; `ChatMessage` is drawn above as one concrete post table (the others spread the same columns). A lost and found post is a moderated post with its own fields; its contacts and verification detail are never selected by a feed or detail query. A `PostPhoto` row names one object in the private R2 bucket (`<target type>/<upload id>/<random>.webp`) and belongs to a post by `(targetType, targetId)`, so the marketplace can reuse the same table; the bucket itself is a store behind `store.ts`, not a table. A chat message belongs to a room by `programCode` (two digits, the program code of the author's student ID), so a student's room is never stored on the user. Reactions are one row per message and user, and a mute is one row per user: a new mute replaces the old one.

## Behaviour: strategies and helpers

```mermaid
classDiagram
  class GradeScale {
    <<interface>>
    +name
    +points
  }
  class NSU_SCALE
  class RetakePolicy {
    <<interface>>
    +canRetake(attempts) bool
  }
  class BELOW_B_PLUS_POLICY
  class Grading {
    +gradePoints(grade, scale)
    +bestAttempt(attempts)
    +cgpa(attempts, courses)
    +earnedCredits(attempts, courses)
    +canRetake(attempts, policy)
  }
  class PrereqRule {
    <<composite>>
  }
  class CourseLeaf
  class CreditsLeaf
  class AllGroup
  class AnyGroup
  class PushSender {
    <<interface>>
    +send(subscription, message)
  }
  class WebPushSender
  class FakePushSender
  class Notify {
    +notify(db, userIds, type, payload, opts)
  }
  class Audit {
    +audit(db, entry)
  }
  class Reverse {
    +reverse(auditId, adminId, reason)
  }
  class ModPolicy {
    +canActOn(actor, target)
  }

  GradeScale <|.. NSU_SCALE
  RetakePolicy <|.. BELOW_B_PLUS_POLICY
  Grading ..> GradeScale
  Grading ..> RetakePolicy
  PrereqRule <|-- CourseLeaf
  PrereqRule <|-- CreditsLeaf
  PrereqRule <|-- AllGroup
  PrereqRule <|-- AnyGroup
  AllGroup o-- PrereqRule
  AnyGroup o-- PrereqRule
  PushSender <|.. WebPushSender
  PushSender <|.. FakePushSender
  Notify ..> PushSender : best effort
  Reverse ..> Audit : writes reversal row
  class Screen {
    <<chain of responsibility>>
    +screen(input, deps) ScreenOutcome
  }
  class Rules {
    +runRules(input) RuleResult
    +redactText(text) string
  }
  class ModelStep {
    <<interface>>
    +name
    +review(input, signal) ModelStepResult
  }
  class StubModelStep
  class FakeModelStep
  class AutoHide {
    +autoHideIfReported(db, target, opts) bool
  }
  class SubmitPost {
    +submitPost(db, env, args) SubmitResult
  }
  class Probing {
    +mayPost(db, user) MayPost
    +recordRejection(db, userId) bool
  }
  class RecordScreening {
    +recordScreening(db, outcome, target)
  }
  class ModQueue {
    +modQueue(db, params) QueuePage
    +decidePost(db, actor, target, decision)
  }
  class VisibleTo {
    +visibleTo(table, viewer) SQL
  }
  ModelStep <|.. StubModelStep
  ModelStep <|.. FakeModelStep
  Screen ..> Rules : the only link
  SubmitPost ..> Probing
  SubmitPost ..> Screen
  SubmitPost ..> RecordScreening
  RecordScreening ..> Audit : actor automod
  AutoHide ..> Audit : actor system, auto_hide_post
  AutoHide ..> Notify : post_hidden to the author
  ModQueue ..> Rules : redacts text
  ModQueue ..> Audit
  ModQueue ..> Notify : tells the author
  class PhotoKit {
    +parsePhotoForm(request, opts) PhotoForm
    +createWithPhotos(deps, args) PhotoSubmitResult
    +editWithPhotos(deps, args) EditResult
    +purgeDueWithPhotos(db, bucket, table, targetType, window) int
  }
  class WebpCheck {
    +parseWebp(bytes) WebpParse
    +checkWebp(bytes, limits) PhotoCheck
  }
  class PhotoStore {
    <<R2 bucket>>
    +putObjects(bucket, objects)
    +deleteObjects(bucket, keys)
  }
  class PhotoRoute {
    +serve(key) Response
  }
  PhotoKit ..> WebpCheck : server rules
  PhotoKit ..> SubmitPost : photos go through screen
  PhotoKit ..> PhotoStore : objects first, then rows
  PhotoRoute ..> VisibleTo : the post decides
  PhotoRoute ..> PhotoStore
  Rules ..> WebpCheck : image flags
  class ChatBroadcaster {
    <<interface>>
    +broadcast(programCode, event)
    +closeUser(userId, programCodes)
  }
  class DurableObjectBroadcaster
  class FakeChatBroadcaster
  class ChatRoom {
    <<Durable Object>>
    +fetch(upgrade)
    +broadcast(event)
    +closeUser(userId)
  }
  class ChatService {
    +sendMessage(db, env, user, room, input) SendOutcome
    +reactToMessage(db, user, messageId, reaction) ReactOutcome
    +announceModeratedChange(env, db, type, id)
    +closeChatSockets(broadcaster, who, allRooms)
  }
  ChatBroadcaster <|.. DurableObjectBroadcaster
  ChatBroadcaster <|.. FakeChatBroadcaster
  DurableObjectBroadcaster ..> ChatRoom : RPC, never throws
  ChatService ..> ChatBroadcaster : events and socket closes
  ChatService ..> Screen : rules only
  ChatService ..> Probing : cooldown and rejections
  ChatService ..> RecordScreening : refused or held only
```

Patterns in use: Strategy (grade scale, retake policy), Composite (prerequisite rules), Observer entry point (`notify`), Chain of Responsibility (`screen`: the rules decide; the model step is not called on submit), adapter plus fake (push sender, model step, chat broadcaster), Repository (`visibleTo` and the post repos). `ModelStep` is an optional later step and is not called on submit; a post is `pending_review` after 3 reports, a mod-requested second look or the test-only force switch. `ChatRoom` is a real class in the code, one instance per program code: it holds that program's sockets and stores nothing (messages live in D1), and uses WebSocket Hibernation so an idle room costs no duration. The photo kit is shared by every post type with photos: lost and found now, the marketplace later. The browser runs the same `WebpCheck` on its own output. Class names above are conceptual where the code uses plain objects and functions.
