import {
  lockdownGeneration,
  ordinaryUseAllowed,
  type RendererDatabase,
  type WorkerJobRow,
} from "@latex-renderer/database";
import { AppError, nowIso } from "@latex-renderer/shared";

export function workerClaimsAllowed(database: RendererDatabase): boolean {
  const mode = database.settings.value<string>("worker_mode", "running");
  return (
    lockdownGeneration(database) !== undefined &&
    mode !== "paused" &&
    mode !== "draining"
  );
}

export function renderInterrupted(
  db: RendererDatabase,
  jobId: string,
): boolean {
  return !ordinaryUseAllowed(db) || db.worker.interrupted(jobId);
}

export function assertRenderActive(
  db: RendererDatabase,
  jobId: string,
  generation?: string,
): void {
  if (
    generation === undefined
      ? renderInterrupted(db, jobId)
      : lockdownGeneration(db) !== generation
  )
    throw new AppError("LOCKDOWN", "Rendering suspended for maintenance", 503);
}

/** Only called after verified container shutdown and attempt cleanup. */
export function returnInterruptedJob(
  db: RendererDatabase,
  workerId: string,
  job: WorkerJobRow,
): boolean {
  if (!renderInterrupted(db, job.id)) return false;
  return db.transaction(() => {
    const state = db.worker.runtimeState(job.id);
    if (state?.cancel_requested_at != null || state?.status === "canceled")
      return (
        db.worker.markCanceled(
          job.id,
          workerId,
          job.lease_generation,
          nowIso(),
        ) === 1
      );
    return (
      db.worker.recoverQueued(
        job.id,
        workerId,
        job.lease_generation,
        nowIso(),
      ) === 1
    );
  });
}

export function claimNextJob(
  database: RendererDatabase,
  workerId: string,
  queuedBefore?: string,
  expectedJobId?: string,
): WorkerJobRow | undefined {
  return database.transaction(() => {
    if (!workerClaimsAllowed(database)) return undefined;
    const now = nowIso();
    return database.worker.claimNext(
      workerId,
      now,
      new Date(Date.now() + 30_000).toISOString(),
      queuedBefore,
      expectedJobId,
    );
  });
}
