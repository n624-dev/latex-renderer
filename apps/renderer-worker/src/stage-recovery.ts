import { lstat, opendir, readFile, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { RendererDatabase, StaleLeaseRow } from "@latex-renderer/database";
import { nowIso } from "@latex-renderer/shared";
import type { WorkerConfig } from "./config.js";

export function referencedOutputGenerations(
  db: RendererDatabase,
  jobId: string,
) {
  const result = new Set(db.artifacts.referencedGenerations(jobId));
  const checkpoint = db.outputStages.checkpoint(jobId);
  if (checkpoint?.pdf_generation != null) result.add(checkpoint.pdf_generation);
  if (checkpoint?.svg_generation != null) result.add(checkpoint.svg_generation);
  return result;
}

/** Called only after the recovery lease fences the old Worker AND every daemon
 * container for that Job has been proven stopped. No published reference or
 * transfer lease may be discarded, including a PDF retained across SVG failure. */
export async function pruneRecoveredStageAttempt(
  db: RendererDatabase,
  config: Pick<WorkerConfig, "storageRoot">,
  job: Pick<StaleLeaseRow, "id" | "lease_generation">,
  recoveryOwner: string,
  recoveryGeneration: number,
): Promise<void> {
  const checkpoint = db.outputStages.checkpoint(job.id);
  if (process.platform !== "linux") return;
  if (!/^job_[a-f0-9]{32}$/.test(job.id))
    throw new Error("Unsafe recovered Job ID");
  const pdfGeneration = checkpoint
      ? job.lease_generation * 2
      : job.lease_generation,
    generations = checkpoint
      ? [job.lease_generation, pdfGeneration, pdfGeneration + 1]
      : [pdfGeneration];
  if (pdfGeneration <= 0 || !generations.every(Number.isSafeInteger))
    throw new Error("Unsafe recovered stage generation");
  const stillOwned = () => {
    const row = db.worker.runtimeState(job.id);
    return (
      row?.lease_owner === recoveryOwner &&
      row.lease_generation === recoveryGeneration &&
      ["validating", "running", "canceled"].includes(row.status)
    );
  };
  const references = db.transaction(() => {
    if (!stillOwned() || db.artifacts.hasActiveTransfers(job.id, nowIso()))
      return undefined;
    return referencedOutputGenerations(db, job.id);
  });
  if (!references) return;
  const storage = resolve(config.storageRoot),
    root = join(storage, "jobs", job.id);
  let rootStat;
  try {
    rootStat = await lstat(root);
  } catch (error) {
    if (code(error) === "ENOENT") return;
    throw error;
  }
  if (
    (await realpath(storage)) !== storage ||
    (await realpath(root)) !== root ||
    !rootStat.isDirectory() ||
    rootStat.dev !== (await lstat(storage)).dev
  )
    throw new Error("Unsafe recovered Job directory");
  const mounts = (await readFile("/proc/self/mountinfo", "utf8"))
    .split("\n")
    .map((line) => line.split(" ")[4])
    .filter((p): p is string => p !== undefined)
    .map((p) =>
      p.replace(/\\([0-7]{3})/g, (_, octal: string) =>
        String.fromCharCode(Number.parseInt(octal, 8)),
      ),
    );
  if (mounts.some((p) => p === root || p.startsWith(root + "/")))
    throw new Error("Unexpected mount in recovered Job");
  const targets = [
    join(root, "attempts", String(job.lease_generation)),
    join(root, "attempts", `${job.lease_generation}-failure`),
    ...generations
      .filter((g) => !references.has(g))
      .map((g) => join(root, "outputs", String(g))),
  ];
  for (const path of targets) {
    let stat;
    try {
      stat = await lstat(path);
    } catch (error) {
      if (code(error) === "ENOENT") continue;
      throw error;
    }
    if (
      !stat.isDirectory() ||
      stat.dev !== rootStat.dev ||
      (await realpath(path)) !== path
    )
      throw new Error("Unsafe recovered stage directory");
    // Inspect without following symlinks. The stopped sandbox cannot race
    // this validation, and current limits can be lower than the old tree.
    const pending = [path];
    while (pending.length) {
      const directory = pending.pop();
      if (directory === undefined) break;
      for await (const entry of await opendir(directory)) {
        const child = join(directory, entry.name),
          info = await lstat(child);
        if (info.dev !== rootStat.dev)
          throw new Error("Unexpected device in recovered stage");
        if (info.isDirectory()) pending.push(child);
      }
    }
    if (!stillOwned()) return;
    await rm(path, { recursive: true, force: true });
  }
  // A crash between reserving the receipt and committing the PDF leaves
  // accounting behind even after the attempt and output have been removed.
  if (!checkpoint && !references.has(job.lease_generation) && stillOwned())
    db.drafts.releaseWorkCache(job.id, job.lease_generation);
}

function code(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
}
