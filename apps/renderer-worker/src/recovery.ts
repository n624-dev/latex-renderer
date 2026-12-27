import { renderInterrupted } from "./queue.js";
import type { RendererDatabase } from "@latex-renderer/database";
import { nowIso } from "@latex-renderer/shared";
import type { WorkerConfig } from "./config.js";
import {
  dockerStopVerified,
  rendererContainerName,
  RendererCleanupDeferred,
  runDocker,
} from "./docker.js";
import { pruneRecoveredStageAttempt } from "./stage-recovery.js";

export async function recoverStaleLeases(
  database: RendererDatabase,
  config: WorkerConfig,
): Promise<void> {
  for (const job of database.worker.staleLeases(nowIso())) {
    // A retry fences the previous recovery claim but cleans the same attempt.
    const recovery = /:recovery:(\d+)(?::(\d+))?$/.exec(job.lease_owner);
    const attemptGeneration =
      Number(recovery?.[1]) === job.lease_generation
        ? Number(recovery?.[2] ?? job.lease_generation - 1)
        : job.lease_generation;
    const claimedAt = nowIso(),
      recoveryOwner = `${config.workerId}:recovery:${job.lease_generation + 1}:${attemptGeneration}`,
      recoveryGeneration = database.transaction(() =>
        database.worker.claimExpiredLease(
          job,
          recoveryOwner,
          claimedAt,
          new Date(Date.now() + 300_000).toISOString(),
        ),
      );
    if (recoveryGeneration === undefined) continue;

    let containerIds: string[];
    let operation = "inventory";
    try {
      containerIds = (
        await runDocker([
          "ps",
          "-aq",
          "--filter",
          `label=latex-renderer.job=${job.id}`,
        ])
      )
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (!containerIds.every((id) => /^[a-f0-9]{12,64}$/.test(id)))
        throw new Error("Docker returned an invalid renderer container ID");
      operation = "stop";
      for (const id of containerIds) await dockerStopVerified(id);
      // A disk cleanup helper reuses the exact attempt name but has no Job
      // label. Fence it too, including after a worker restart.
      if (config.outputDisk || config.outputPools?.length) {
        operation = "cleanup_helper";
        await dockerStopVerified(
          rendererContainerName(job.id, attemptGeneration),
          true,
        );
      }
      operation = "prune";
      await pruneRecoveredStageAttempt(
        database,
        config,
        { id: job.id, lease_generation: attemptGeneration },
        recoveryOwner,
        recoveryGeneration,
      );
    } catch (error) {
      database.transaction(() => {
        if (
          database.worker.expireRecoveryClaim(
            job.id,
            recoveryOwner,
            recoveryGeneration,
            nowIso(),
          ) !== 1
        )
          return;
        database.audit({
          actorType: "system",
          actorId: config.workerId,
          action: "render.lease_recovery_deferred",
          targetType: "job",
          targetId: job.id,
          result: "failed",
          metadata: {
            reason: "container_state_unavailable",
            recoveryStep: operation,
            attemptGeneration,
            ...(error instanceof RendererCleanupDeferred && error.details),
          },
        });
      });
      continue;
    }
    const exists = containerIds.length > 0;

    const timestamp = nowIso();
    database.transaction(() => {
      const current = database.worker.runtimeState(job.id);
      const interrupted = renderInterrupted(database, job.id);
      const canceled =
        current?.status === "canceled" || current?.cancel_requested_at != null;
      const changed = canceled
        ? database.worker.markCanceled(
            job.id,
            recoveryOwner,
            recoveryGeneration,
            timestamp,
          )
        : exists && !interrupted
          ? database.worker.recoverFailed(
              job.id,
              recoveryOwner,
              recoveryGeneration,
              timestamp,
            )
          : database.worker.recoverQueued(
              job.id,
              recoveryOwner,
              recoveryGeneration,
              timestamp,
            );
      if (changed !== 1) return;
      database.audit({
        actorType: "system",
        actorId: config.workerId,
        action: "render.lease_recovered",
        targetType: "job",
        targetId: job.id,
        result: exists && !interrupted && !canceled ? "failed" : "success",
        metadata: {
          previousStatus: job.status,
          containerFound: exists,
          previousLeaseOwner: job.lease_owner,
          previousLeaseGeneration: job.lease_generation,
          recoveryLeaseGeneration: recoveryGeneration,
        },
      });
    });
  }
}
