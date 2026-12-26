import { renderInterrupted } from "./queue.js";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RendererDatabase, WorkerJobRow } from "@latex-renderer/database";
import { newId, nowIso } from "@latex-renderer/shared";
import {
  syncArtifactTree,
  syncPublishedAncestors,
} from "../../../deploy/scripts/durable-storage.mjs";
import {
  publishArtifacts,
  validateArtifacts,
  type ValidatedArtifact,
} from "./artifact-validator.js";
import type { WorkerConfig } from "./config.js";

export function isArtifactStorageFull(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOSPC" || error.code === "EDQUOT")
  );
}

export async function recordFailure(
  database: RendererDatabase,
  config: WorkerConfig,
  job: WorkerJobRow,
  message: string,
  errorCode: string,
  status: "rejected" | "failed",
): Promise<void> {
  const jobId = job.id;
  /* eslint-disable no-control-regex -- strip terminal controls from hostile parser errors. */
  const controlCharacters =
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u009b]/g;
  /* eslint-enable no-control-regex */
  const safeMessage = message.replace(controlCharacters, "");
  // A later stage must never publish a generic failure over an immutable PDF
  // generation (a retry's lease number may equal the PDF storage generation).
  if (
    database.outputStages.checkpoint(jobId)?.pdf_status === "succeeded" ||
    database.artifacts.hasPublishedPdf(jobId)
  ) {
    database.transaction(() => {
      if (renderInterrupted(database, jobId)) return;
      const current = database.jobs.get(jobId);
      if (current === undefined) return;
      if (current.cancel_requested_at !== null) {
        database.worker.markCanceled(
          jobId,
          config.workerId,
          job.lease_generation,
          nowIso(),
        );
        return;
      }
      if (
        database.worker.finishFailure(
          jobId,
          status,
          errorCode,
          safeMessage.slice(0, 16384),
          nowIso(),
          current.output_size ?? 0,
          config.workerId,
          job.lease_generation,
        ) !== 1
      )
        return;
      database.audit({
        actorType: "system",
        actorId: config.workerId,
        action: "render.svg.failed",
        targetType: "job",
        targetId: jobId,
        result: status,
        metadata: { code: errorCode },
      });
    });
    return;
  }
  const root = join(config.storageRoot, "jobs", jobId),
    failureRoot = join(root, "attempts", `${job.lease_generation}-failure`),
    staging = join(failureRoot, "staging"),
    candidateOutput = join(failureRoot, "output"),
    output = join(root, "outputs", String(job.lease_generation));
  let published = false,
    committed = false;
  const renewLease = (): boolean =>
    database.worker.heartbeat(
      job.id,
      config.workerId,
      job.lease_generation,
      nowIso(),
      new Date(Date.now() + 30_000).toISOString(),
    ) === 1;
  if (!renewLease()) return;
  try {
    let artifacts: ValidatedArtifact[] = [];
    let diagnosticsUnavailable = false;
    try {
      await rm(failureRoot, { recursive: true, force: true });
      // prepare-host.sh installs a default ACL for the rootless renderer mapping;
      // do not fall back to a world-writable staging directory on failure paths.
      await mkdir(staging, { recursive: true, mode: 0o770 });
      await chmod(staging, 0o770);
      await writeFile(join(staging, "compile.log"), `${safeMessage}\n`, {
        mode: 0o660,
      });
      await writeFile(
        join(staging, "errors.json"),
        `${JSON.stringify({ success: false, exitCode: null, errors: [{ file: "main.tex", line: null, message: safeMessage }], warnings: [] }, null, 2)}\n`,
        { mode: 0o660 },
      );
      await writeFile(
        join(staging, "dependencies.json"),
        '{"inputs":[],"outputs":[],"inputsOmitted":0,"outputsOmitted":0}\n',
        { mode: 0o660 },
      );
      artifacts = await validateArtifacts(config, staging, false);
      await publishArtifacts(staging, candidateOutput, artifacts);
      await syncArtifactTree(
        candidateOutput,
        artifacts.map(({ path }) => path),
      );
      if (!renewLease()) return;
      await mkdir(join(root, "outputs"), { recursive: true, mode: 0o770 });
      await rename(candidateOutput, output);
      published = true;
      await syncPublishedAncestors(output, config.storageRoot);
    } catch (error) {
      if (!isArtifactStorageFull(error)) throw error;
      if (published) await rm(output, { recursive: true, force: true });
      published = false;
      // The database can stay writable when the artifact filesystem is full.
      // Record the fenced terminal state even when no diagnostics can be saved.
      artifacts = [];
      diagnosticsUnavailable = true;
    }
    committed = database.transaction(() => {
      if (renderInterrupted(database, jobId)) return false;
      const timestamp = nowIso();
      if (database.worker.runtimeState(jobId)?.cancel_requested_at != null) {
        database.worker.markCanceled(
          jobId,
          config.workerId,
          job.lease_generation,
          timestamp,
        );
        return false;
      }
      const total = artifacts.reduce((sum, artifact) => sum + artifact.size, 0);
      if (
        database.worker.finishFailure(
          jobId,
          status,
          errorCode,
          safeMessage,
          timestamp,
          total,
          config.workerId,
          job.lease_generation,
        ) !== 1
      )
        return false;
      for (const artifact of artifacts)
        database.artifacts.insert({
          id: newId("artifact"),
          job_id: jobId,
          type: artifact.type,
          relative_path: artifact.path,
          storage_generation: job.lease_generation,
          size: artifact.size,
          sha256: artifact.sha256,
          created_at: timestamp,
        });
      database.audit({
        actorType: "system",
        actorId: config.workerId,
        action: "render.failed",
        targetType: "job",
        targetId: jobId,
        result: status,
        metadata: {
          message: safeMessage,
          ...(diagnosticsUnavailable
            ? { diagnosticsUnavailable: "insufficient_storage" }
            : {}),
        },
      });
      return true;
    });
  } finally {
    if (published && !committed)
      await rm(output, { recursive: true, force: true });
    await rm(failureRoot, { recursive: true, force: true });
  }
}
