import type { PushSender } from "../../adapters/push";
import { auditActions } from "../../../shared/auditActions";
import { CHAT_MUTE_LENGTHS, type ChatMuteLength } from "../../../shared/schemas/chat";
import { canActOn } from "../../../shared/modPolicy";
import { audit } from "../../audit";
import type { Db } from "../../db/client";
import { chatRepo } from "../../repos/chat";
import { probingKey } from "../../moderation/probing";
import type { Role } from "../../middleware/types";
import { hashPassword } from "../../password";
import { reportsRepo, type ReportRow, type ReportStatus } from "../../repos/reports";
import { rateLimitsRepo } from "../../repos/rateLimits";
import { sessionsRepo } from "../../repos/sessions";
import { RELEASED_KEY_PREFIX, usersRepo, type ModUserRow } from "../../repos/users";
import { softDelete, softDeleteTargets } from "../../softDelete";
import { generateTemporaryPassword } from "../../tempPassword";

// Each action changes state, then writes its audit row with the before-snapshot a reversal needs.
// The snapshot holds only the columns the action changed, and never a password or hash.

export type Actor = { id: number; role: Role };

export type ActionFailure =
  | "not_found"
  | "forbidden_target"
  | "already_banned"
  | "not_banned"
  | "not_muted"
  | "key_already_released"
  | "role_unchanged"
  | "conflict"
  | "already_resolved"
  | "not_flagged"
  | "not_removable"
  | "already_removed";

export type ActionResult<T = Record<never, never>> =
  | ({ ok: true } & T)
  | { ok: false; reason: ActionFailure };

type Target = { ok: true; target: ModUserRow } | { ok: false; reason: ActionFailure };

/** Loads the target and applies the who-may-act-on-whom rule. */
async function loadTarget(db: Db, actor: Actor, targetId: number): Promise<Target> {
  const target = await usersRepo(db).findForMods(targetId);
  if (!target) return { ok: false, reason: "not_found" };
  if (!canActOn(actor, target)) return { ok: false, reason: "forbidden_target" };
  return { ok: true, target };
}

export async function banUser(
  db: Db,
  actor: Actor,
  targetId: number,
  reason: string,
  now: number = Date.now(),
): Promise<ActionResult> {
  const loaded = await loadTarget(db, actor, targetId);
  if (!loaded.ok) return loaded;
  if (!(await usersRepo(db).ban(targetId, now, reason)))
    return { ok: false, reason: "already_banned" };
  // A banned user's cookie is already refused by the session loader; the rows go too.
  await sessionsRepo(db).deleteAllForUser(targetId);
  await audit(
    db,
    {
      actor: actor.id,
      action: auditActions.ban,
      targetType: "user",
      targetId,
      before: { bannedAt: null },
      reason,
    },
    now,
  );
  return { ok: true };
}

export async function unbanUser(
  db: Db,
  actor: Actor,
  targetId: number,
  reason: string,
  now: number = Date.now(),
): Promise<ActionResult> {
  const loaded = await loadTarget(db, actor, targetId);
  if (!loaded.ok) return loaded;
  // Read before the unban clears it, so a reversal can put the reason back.
  const before = await usersRepo(db).findState(targetId);
  if (!(await usersRepo(db).unban(targetId))) return { ok: false, reason: "not_banned" };
  await audit(
    db,
    {
      actor: actor.id,
      action: auditActions.unban,
      targetType: "user",
      targetId,
      before: { bannedAt: loaded.target.bannedAt, banReason: before?.banReason ?? null },
      reason,
    },
    now,
  );
  return { ok: true };
}

/**
 * Mutes a user in chat (every room, nothing else in the app) for a picked length, or until a mod lifts
 * it. A new mute replaces the one in force, so the row holds the latest only; the snapshot keeps the
 * replaced one. The length goes in the audit reason with the mod's own. Not reversible by an admin:
 * do the opposite action instead (unmute, or mute again). No inbox row and no push: a mute is shown
 * in the chat itself.
 */
export async function muteUser(
  db: Db,
  actor: Actor,
  targetId: number,
  input: { length: ChatMuteLength; reason: string },
  now: number = Date.now(),
): Promise<ActionResult<{ until: number | null }>> {
  const loaded = await loadTarget(db, actor, targetId);
  if (!loaded.ok) return loaded;
  const repo = chatRepo(db);
  const earlier = await repo.activeMute(targetId, now);
  const { label, ms } = CHAT_MUTE_LENGTHS[input.length];
  const until = ms === null ? null : now + ms;
  await repo.setMute(targetId, {
    mutedBy: actor.id,
    reason: input.reason,
    mutedAt: now,
    expiresAt: until,
  });
  await audit(
    db,
    {
      actor: actor.id,
      action: auditActions.mute,
      targetType: "user",
      targetId,
      before: earlier ? { mutedUntil: earlier.expiresAt, muteReason: earlier.reason } : null,
      reason: `${label}: ${input.reason}`,
    },
    now,
  );
  return { ok: true, until };
}

/** Lifts a chat mute. A mute that has already run out counts as none (`not_muted`). */
export async function unmuteUser(
  db: Db,
  actor: Actor,
  targetId: number,
  reason: string,
  now: number = Date.now(),
): Promise<ActionResult> {
  const loaded = await loadTarget(db, actor, targetId);
  if (!loaded.ok) return loaded;
  const repo = chatRepo(db);
  const earlier = await repo.activeMute(targetId, now);
  if (!earlier) return { ok: false, reason: "not_muted" };
  await repo.clearMute(targetId);
  await audit(
    db,
    {
      actor: actor.id,
      action: auditActions.unmute,
      targetType: "user",
      targetId,
      before: { mutedUntil: earlier.expiresAt, muteReason: earlier.reason },
      reason,
    },
    now,
  );
  return { ok: true };
}

/**
 * Releases a student ID key held by an account that should not have it: the key becomes a tombstone
 * (so the real owner can sign up) and the holder is banned. One logged action; an admin can reverse
 * it while nobody else has taken the key.
 */
export async function releaseKey(
  db: Db,
  actor: Actor,
  targetId: number,
  reason: string,
  now: number = Date.now(),
): Promise<ActionResult> {
  const loaded = await loadTarget(db, actor, targetId);
  if (!loaded.ok) return loaded;
  const state = await usersRepo(db).findState(targetId);
  if (!state) return { ok: false, reason: "not_found" };
  if (state.studentKey.startsWith(RELEASED_KEY_PREFIX)) {
    return { ok: false, reason: "key_already_released" };
  }
  if (!(await usersRepo(db).releaseKey(targetId, state.studentKey, now))) {
    return { ok: false, reason: "conflict" };
  }
  await sessionsRepo(db).deleteAllForUser(targetId);
  await audit(
    db,
    {
      actor: actor.id,
      action: auditActions.releaseKey,
      targetType: "user",
      targetId,
      before: { studentKey: state.studentKey, bannedAt: state.bannedAt },
      reason,
    },
    now,
  );
  return { ok: true };
}

/**
 * Issues a random temporary password and returns it once. The user is signed out everywhere and must
 * choose a new password at the next login. The snapshot has the flag only: the old hash is never kept,
 * so this cannot be reversed.
 */
export async function resetPassword(
  db: Db,
  actor: Actor,
  targetId: number,
  reason: string,
  now: number = Date.now(),
): Promise<ActionResult<{ temporaryPassword: string }>> {
  const loaded = await loadTarget(db, actor, targetId);
  if (!loaded.ok) return loaded;
  const temporaryPassword = generateTemporaryPassword();
  await usersRepo(db).setTemporaryPassword(targetId, await hashPassword(temporaryPassword));
  await sessionsRepo(db).deleteAllForUser(targetId);
  await audit(
    db,
    {
      actor: actor.id,
      action: auditActions.resetPassword,
      targetType: "user",
      targetId,
      before: { mustChangePassword: loaded.target.mustChangePassword },
      reason,
    },
    now,
  );
  return { ok: true, temporaryPassword };
}

/** Promotes a student to mod or demotes a mod to student. The caller checks the actor is an admin. */
export async function changeRole(
  db: Db,
  actor: Actor,
  targetId: number,
  to: "mod" | "student",
  reason: string,
  now: number = Date.now(),
): Promise<ActionResult> {
  const loaded = await loadTarget(db, actor, targetId);
  if (!loaded.ok) return loaded;
  const from = loaded.target.role;
  if (from === to) return { ok: false, reason: "role_unchanged" };
  if (!(await usersRepo(db).setRole(targetId, from, to))) return { ok: false, reason: "conflict" };
  await audit(
    db,
    {
      actor: actor.id,
      action: auditActions.roleChange,
      targetType: "user",
      targetId,
      before: { role: from },
      reason,
    },
    now,
  );
  return { ok: true };
}

/**
 * Clears the probing flag and lifts any cooldown still running. The rejection count restarts too, so
 * the next rejection is the first again. The snapshot holds both user columns, so an admin can reverse
 * it (the restored flag and cooldown; the count is not brought back).
 */
export async function clearProbingFlag(
  db: Db,
  actor: Actor,
  targetId: number,
  reason: string,
  now: number = Date.now(),
): Promise<ActionResult> {
  const loaded = await loadTarget(db, actor, targetId);
  if (!loaded.ok) return loaded;
  const before = await usersRepo(db).probingState(targetId);
  if (!before || !(await usersRepo(db).clearProbing(targetId))) {
    return { ok: false, reason: "not_flagged" };
  }
  await rateLimitsRepo(db).reset(probingKey(targetId));
  await audit(
    db,
    {
      actor: actor.id,
      action: auditActions.clearProbingFlag,
      targetType: "user",
      targetId,
      before,
      reason,
    },
    now,
  );
  return { ok: true };
}

/** Logs that a mod looked up a student ID key. The key itself is not written, only the holder's id. */
export async function logIdLookup(
  db: Db,
  actor: Actor,
  holderId: number,
  now: number = Date.now(),
): Promise<void> {
  await audit(
    db,
    { actor: actor.id, action: auditActions.idLookup, targetType: "user", targetId: holderId },
    now,
  );
}

export async function resolveReport(
  db: Db,
  actor: Actor,
  reportId: number,
  outcome: Exclude<ReportStatus, "open">,
  note: string | null,
  now: number = Date.now(),
): Promise<ActionResult<{ report: ReportRow }>> {
  const reports = reportsRepo(db);
  const report = await reports.resolve(reportId, outcome, actor.id, note, now);
  if (!report) {
    return {
      ok: false,
      reason: (await reports.findById(reportId)) ? "already_resolved" : "not_found",
    };
  }
  await audit(
    db,
    {
      actor: actor.id,
      action: auditActions.resolveReport,
      targetType: "report",
      targetId: reportId,
      before: { status: "open" },
      reason: note ?? outcome,
    },
    now,
  );
  return { ok: true, report };
}

/**
 * Removes the content a report points at (a soft delete, so an admin can reverse it) and closes every
 * open report on it as handled. `softDelete()` tells the author and writes the removal's audit row with the reason; each
 * closed report gets its own row like any other resolution. A target that was already removed leaves
 * the reports as they are: the mod closes them with Mark handled.
 */
export async function removeReported(
  db: Db,
  actor: Actor,
  reportId: number,
  reason: string,
  now: number = Date.now(),
  push?: PushSender | null,
): Promise<ActionResult<{ resolved: number; target: { type: string; id: number } }>> {
  const reports = reportsRepo(db);
  const report = await reports.findById(reportId);
  if (!report) return { ok: false, reason: "not_found" };
  if (report.status !== "open") return { ok: false, reason: "already_resolved" };

  return removeContent(db, actor, report.targetType, Number(report.targetId), reason, now, push);
}

/**
 * Soft-deletes a piece of content (with its audit row and the author's notice) and closes every open
 * report on it as handled. The shared tail of removing a reported item and of a mod removing a chat
 * message straight from the room.
 */
export async function removeContent(
  db: Db,
  actor: Actor,
  targetType: string,
  targetId: number,
  reason: string,
  now: number = Date.now(),
  push?: PushSender | null,
): Promise<ActionResult<{ resolved: number; target: { type: string; id: number } }>> {
  if (!Object.hasOwn(softDeleteTargets, targetType) || !Number.isSafeInteger(targetId)) {
    return { ok: false, reason: "not_removable" };
  }
  const removed = await softDelete(
    db,
    { actor: actor.id, targetType, targetId, reason },
    { now, push },
  );
  if (!removed.ok) {
    return {
      ok: false,
      reason: removed.reason === "already_deleted" ? "already_removed" : "not_found",
    };
  }

  const note = `Removed: ${reason}`;
  const closed = await reportsRepo(db).resolveOpenForTarget(
    targetType,
    String(targetId),
    actor.id,
    note,
    now,
  );
  for (const row of closed) {
    await audit(
      db,
      {
        actor: actor.id,
        action: auditActions.resolveReport,
        targetType: "report",
        targetId: row.id,
        before: { status: "open" },
        reason: note,
      },
      now,
    );
  }
  return { ok: true, resolved: closed.length, target: { type: targetType, id: targetId } };
}
