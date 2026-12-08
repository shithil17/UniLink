import { auditActions } from "../shared/auditActions";
import { audit } from "./audit";
import type { Db } from "./db/client";
import { getDb } from "./db/client";
import { lostFoundPosts } from "./db/schema";
import { limits } from "./limits";
import { purgeDueWithPhotos } from "./photos/purge";
import { lostFoundPurgeWindow } from "./repos/lostFound";
import { resourceRequestsRepo } from "./repos/resources";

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
   * bindings a job may need beyond D1 (the photo bucket); jobs that only touch D1 ignore it.
   */
  run(db: Db, now: number, env?: CronEnv): Promise<number>;
};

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

/**
 * Lost and found posts 14 days after they expire or are resolved, and author-deleted ones after the
 * author-delete window, except any with an open report. Photos go from R2 before the rows (the kit's
 * `purgeDueWithPhotos`), so a failed run retries instead of losing the keys.
 */
export const purgeLostFound: CronJob = {
  name: "lost_found:purge",
  targetType: "lost_found",
  run(db, now, env) {
    if (!env) throw new Error("lost_found purge needs the photo bucket");
    return purgeDueWithPhotos(
      db,
      env.POST_PHOTOS,
      lostFoundPosts,
      "lost_found",
      lostFoundPurgeWindow(now),
    );
  },
};

export const cronJobs: readonly CronJob[] = [
  purgeExpiredResourceRequests,
  purgeFulfilledResourceRequests,
  purgeLostFound,
];

/**
 * Runs every job in turn. A job that throws is logged and the rest still run, so one broken cleanup
 * never blocks another. Each job that removed rows writes one audit row. Returns the rows each job removed, by job name (a failed job is absent).
 * `env` is handed to every job; a caller that runs only D1 jobs may leave it out.
 */
export async function runCronJobs(
  db: Db,
  now: number = Date.now(),
  jobs: readonly CronJob[] = cronJobs,
  env?: CronEnv,
): Promise<Record<string, number>> {
  const removed: Record<string, number> = {};
  for (const job of jobs) {
    try {
      const n = await job.run(db, now, env);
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
  env: Pick<Env, "DB" | "POST_PHOTOS">,
  ctx: ExecutionContext,
): Promise<void> {
  ctx.waitUntil(runCronJobs(getDb(env.DB), Date.now(), cronJobs, env));
}
