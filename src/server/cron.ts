import { auditActions } from "../shared/auditActions";
import { fileStoreFromEnv, type FileStore } from "./adapters/fileStore";
import { audit } from "./audit";
import type { Db } from "./db/client";
import { getDb } from "./db/client";
import { lostFoundPosts } from "./db/schema";
import { limits } from "./limits";
import { purgeDueWithPhotos } from "./photos/purge";
import { chatRepo } from "./repos/chat";
import { chatFilesRepo } from "./repos/chatFiles";
import { chatRoomNotificationsRepo } from "./repos/chatRoomNotifications";
import { lostFoundPurgeWindow } from "./repos/lostFound";
import { resourceFilesRepo } from "./repos/resourceFiles";
import { resourceRequestsRepo } from "./repos/resources";
import { resourceSharesRepo } from "./repos/resourceShares";

// Resource files have two lives: D1 keeps the small history record, while R2 holds the actual bytes.
// These scheduled jobs are the bridge between those stores: decide what is due from D1, delete the
// R2 object first, and only then mark or remove the D1 row. That order makes a storage outage retryable.
/**
 * Scheduled cleanup. Cron Triggers fire in UTC, so a job that cares about a local day computes it in
 * Asia/Dhaka itself. Each job is one function that deletes from one table and says how many rows it
 * removed. A later phase adds its job to `cronJobs` and never edits another phase's job.
 *
 * Hard deletion happens here and nowhere else: mods only soft-delete.
 */
/** The bindings a cron job may use besides the database. */
export type CronEnv = Pick<Env, "POST_PHOTOS">;

export type CronJob = {
  name: string;
  /** The audit target type of the table the job deletes from. */
  targetType: string;
  /**
   * Deletes what is due at `now` (UTC epoch ms). Returns how many rows it removed. `env` carries the
   * bindings a job may need beyond D1 (the photo bucket); jobs that only touch D1 ignore it. `deps`
   * carries the resource file store.
   */
  run(db: Db, now: number, env: CronEnv, deps: CronDeps): Promise<number>;
};

/** What a job may need besides D1. The file store is null when the R2 binding is missing. */
export type CronDeps = { files: FileStore | null };

/** Open requests whose expiry has passed, with their links. */
export const purgeExpiredResourceRequests: CronJob = {
  name: "resource_requests:expired",
  targetType: "resource_request",
  run: (db, now) => resourceRequestsRepo(db).purgeExpiredOpen(now),
};

/** Fulfilled requests, with their links, once the keep period after fulfilment is over. */
export const purgeFulfilledResourceRequests: CronJob = {
  name: "resource_requests:fulfilled",
  targetType: "resource_request",
  run: (db, now) =>
    resourceRequestsRepo(db).purgeFulfilledBefore(now - limits.resourceFulfilledKeepMs),
};

/** Direct-share history once its keep period is over, with its recipient rows. Files go sooner (below). */
export const purgeOldResourceShares: CronJob = {
  name: "resource_shares:old",
  targetType: "resource_share",
  run: (db, now) => resourceSharesRepo(db).purgeCreatedBefore(now - limits.resourceShares.keepMs),
};

/**
 * Uploaded files that are due (see `resourceFilesRepo.listDue`): bytes are deleted from R2 first, in
 * one batched call of at most `purgeBatch` keys, and only then are the rows marked purged (or deleted,
 * when no delivery names them any more). A storage failure throws before any row changes, so the same
 * files are picked up again on the next run and nothing is ever marked deleted while its bytes remain.
 * Runs after the request and share purges, so files they orphaned go the same night.
 */
export const purgeResourceFiles: CronJob = {
  name: "resource_files:due",
  targetType: "resource_file",
  async run(db, now, _env, deps) {
    const files = resourceFilesRepo(db);
    const due = await files.listDue(now, limits.resourceFiles.purgeBatch);
    let n = 0;
    if (due.length > 0) {
      if (!deps.files) throw new Error("file store unavailable");
      await deps.files.delete(due.map((f) => f.objectKey));
      n += await files.markPurged(
        due.map((f) => f.id),
        now,
      );
    }
    return n + (await files.deletePurgedOrphans());
  },
};

/**
 * Lost and found posts 14 days after they expire or are resolved, and author-deleted ones after the
 * author-delete window, except any with an open report. Photos go from R2 before the rows (the kit's
 * `purgeDueWithPhotos`), so a failed run retries instead of losing the keys.
 */
export const purgeLostFound: CronJob = {
  name: "lost_found:purge",
  targetType: "lost_found",
  run(db, now, env) {
    return purgeDueWithPhotos(
      db,
      env.POST_PHOTOS,
      lostFoundPosts,
      "lost_found",
      lostFoundPurgeWindow(now),
    );
  },
};

/**
 * Files, photos and voice notes in course rooms that are due: those of a message due for purge (its
 * own expiry, however it was removed, except one in the mod queue or with an open report), and
 * uploads no message took once their window and a margin are over. R2 objects go first, in batched
 * deletes of at most `purgeBatch` keys, and only then the rows, so a storage failure throws before any
 * row changes and the next run retries. Runs before the message purge, which leaves a message with
 * file rows alone.
 */
export const purgeChatFiles: CronJob = {
  name: "chat_files:due",
  targetType: "chat_file",
  async run(db, now, _env, deps) {
    const files = chatFilesRepo(db);
    let n = 0;
    for (let round = 0; round < limits.chat.purge.maxBatches; round++) {
      const due = await files.listDue(now, limits.chat.files.purgeBatch);
      if (due.length === 0) break;
      if (!deps.files) throw new Error("file store unavailable");
      await deps.files.delete(due.map((f) => f.objectKey));
      n += await files.deleteRows(due.map((f) => f.id));
      if (due.length < limits.chat.files.purgeBatch) break;
    }
    return n;
  },
};

/**
 * Chat messages a day old, whatever their status, except ones with an open report or waiting in the
 * mod queue. Reactions go by cascade. Bounded batches per run (`limits.chat.purge`).
 */
export const purgeChatMessages: CronJob = {
  name: "chat_messages:purge",
  targetType: "chat_message",
  run: (db, now) => chatRepo(db).purgeDue(now),
};

/** Chat mutes whose end has passed, so a long-gone reason is not kept. Indefinite mutes stay. */
export const purgeChatMutes: CronJob = {
  name: "chat_mutes:expired",
  targetType: "chat_mute",
  run: (db, now) => chatRepo(db).purgeExpiredMutes(now),
};

/** "Notifications off" switches of rooms from long-finished terms (`limits.chat.mentions.switchKeepMs`). */
export const purgeChatRoomSwitches: CronJob = {
  name: "chat_room_notifications_off:old",
  targetType: "chat_room_switch",
  run: (db, now) =>
    chatRoomNotificationsRepo(db).purgeBefore(now - limits.chat.mentions.switchKeepMs),
};

export const cronJobs: readonly CronJob[] = [
  purgeExpiredResourceRequests,
  purgeFulfilledResourceRequests,
  purgeOldResourceShares,
  purgeResourceFiles,
  purgeLostFound,
  purgeChatFiles,
  purgeChatMessages,
  purgeChatMutes,
  purgeChatRoomSwitches,
];

/**
 * Runs every job in turn. A job that throws is logged and the rest still run, so one broken cleanup
 * never blocks another. Each job that removed rows writes one audit row. Returns the rows each job removed, by job name (a failed job is absent).
 * `env` is handed to every job.
 */
export async function runCronJobs(
  db: Db,
  now: number,
  jobs: readonly CronJob[],
  env: CronEnv,
  deps: CronDeps = { files: null },
): Promise<Record<string, number>> {
  const removed: Record<string, number> = {};
  for (const job of jobs) {
    try {
      const n = await job.run(db, now, env, deps);
      // Every automatic action is audited; a job that removed nothing has nothing to record. A failed
      // audit write counts as the job failing.
      if (n > 0) {
        await audit(
          db,
          {
            actor: "system",
            action: auditActions.cronPurge,
            targetType: job.targetType,
            targetId: job.name,
            reason: `removed ${n} rows`,
          },
          now,
        );
      }
      removed[job.name] = n;
    } catch (err) {
      console.error("cron job failed", job.name, err instanceof Error ? err.name : "unknown");
    }
  }
  return removed;
}

/** The Worker's `scheduled()` handler. */
export async function scheduled(
  _controller: ScheduledController,
  env: Pick<Env, "DB" | "POST_PHOTOS" | "RESOURCE_FILES">,
  ctx: ExecutionContext,
): Promise<void> {
  ctx.waitUntil(
    runCronJobs(getDb(env.DB), Date.now(), cronJobs, env, { files: fileStoreFromEnv(env) }),
  );
}
