import type { RendererDatabase, WorkerJobRow } from "@latex-renderer/database";
import { nowIso } from "@latex-renderer/shared";

export function workerClaimsAllowed(database: RendererDatabase): boolean {
  const mode = database.settings.value<string>("worker_mode", "running");
  return mode !== "paused" && mode !== "draining";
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
