import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
  statfs,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  ARTIFACT_DOWNLOAD_LEASE_MS,
  DRAFT_WORK_CACHE_VERSION,
  protectArtifactDownloadLeases,
  type DraftWorkCacheIdentity,
  type RendererDatabase,
  type WorkerJobRow,
} from "@latex-renderer/database";
import { newId, nowIso } from "@latex-renderer/shared";
import { rendererRuntimeDigest, type WorkerConfig } from "./config.js";

const directory = ".draft-work";
const sourceScanLimit = 256 * 1024;
const receiptName = ".input-checks";
const receiptBytes = 1;

export async function identifyDraftWorkCache(
  database: RendererDatabase,
  config: WorkerConfig,
  job: WorkerJobRow,
  input: string,
): Promise<DraftWorkCacheIdentity | undefined> {
  const runtime = rendererRuntimeDigest(config.image);
  if (
    !config.draftWorkCacheBytes ||
    !runtime ||
    !/\.tex$/i.test(job.entrypoint)
  )
    return;
  const draft = database.drafts.renderInput(job.id);
  const owner = database.jobs.get(job.id)?.user_id;
  if (
    !draft?.files.length ||
    !owner ||
    draft.files.some((file) => file.owner_user_id !== owner)
  )
    return;
  try {
    const handle = await open(
      join(input, job.entrypoint),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > sourceScanLimit) return;
      const source = await handle.readFile("utf8");
      const begin = /^[ \t]*\\begin\{document\}/m.exec(source);
      if (!begin) return;
      const hash = createHash("sha256");
      hash.update(
        JSON.stringify([
          DRAFT_WORK_CACHE_VERSION,
          owner,
          draft.projectId,
          runtime,
          job.engine,
          job.entrypoint,
          job.outputs_json,
          // The compiler checks image and PDF metadata by extension. The
          // editable entrypoint is TeX, and all other bytes are verified
          // against their immutable archive during source preparation.
          draft.files.map((file) =>
            file.path === job.entrypoint
              ? [file.path]
              : [file.path, file.source_path, file.sha256],
          ),
        ]),
      );
      hash.update(source.slice(0, begin.index));
      // Invalidate changes to explicit dependency directives in the body.
      for (const line of source.slice(begin.index).split("\n")) {
        if (
          /\\(?:include(?:only|graphics)?|input|bibliography(?:style)?|addbibresource|nocite|usepackage|newcommand|renewcommand|def)(?![A-Za-z])/.test(
            line,
          )
        )
          hash.update("\0").update(line);
      }
      return {
        userId: owner,
        projectId: draft.projectId,
        version: draft.version,
        key: hash.digest("hex"),
      };
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

async function receiptAt(path: string, privateDirectory: boolean) {
  if ((await realpath(path)) !== path) return;
  const file = join(path, receiptName);
  const info = await lstat(file).catch((error: unknown) => {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
    return undefined;
  });
  if (!info?.isFile() || info.nlink !== 1 || info.size !== receiptBytes) return;
  if (privateDirectory && (await readdir(path)).length !== 1) return;
  return file;
}

async function copyReceipt(file: string, destination: string) {
  await mkdir(destination, { mode: 0o770 });
  await copyFile(file, join(destination, receiptName), constants.COPYFILE_EXCL);
}

export async function loadDraftWorkCache(
  database: RendererDatabase,
  config: WorkerConfig,
  identity: DraftWorkCacheIdentity,
): Promise<
  "loaded" | "seed_unavailable" | "seed_invalid" | "seed_load_failed"
> {
  const id = newId("lease");
  let release = () => {};
  const lease = { lost: false };
  try {
    const candidate = database.transaction(() => {
      const row = database.drafts.availableWorkCache(
        identity,
        config.artifactRetentionHours ?? 24,
      );
      if (
        !row ||
        !/^job_[a-f0-9]{32}$/.test(row.jobId) ||
        !Number.isSafeInteger(row.generation) ||
        row.generation < 1
      )
        return;
      const now = nowIso();
      database.artifacts.createLease({
        id,
        jobId: row.jobId,
        artifactId: row.artifactId,
        createdAt: now,
        expiresAt: new Date(
          Date.parse(now) + ARTIFACT_DOWNLOAD_LEASE_MS,
        ).toISOString(),
      });
      return row;
    });
    if (!candidate) return "seed_unavailable";
    release = protectArtifactDownloadLeases(database.artifacts, [id], () => {
      lease.lost = true;
    });
    const root = await realpath(config.storageRoot);
    const path = join(
      root,
      "jobs",
      candidate.jobId,
      "outputs",
      String(candidate.generation),
      directory,
    );
    const receipt = await receiptAt(path, true);
    if (!receipt || candidate.bytes !== receiptBytes) return "seed_invalid";
    if (lease.lost) throw new Error("Draft working-state cache lease was lost");
    config.diagnostic?.({
      event: "renderer_worker.draft_work_cache_loaded",
      bytes: receiptBytes,
    });
    return "loaded";
  } catch {
    return "seed_load_failed";
  } finally {
    release();
  }
}

export async function storeDraftWorkCache(
  database: RendererDatabase,
  config: WorkerConfig,
  identity: DraftWorkCacheIdentity,
  job: WorkerJobRow,
  staging: string,
  publication: string,
): Promise<boolean> {
  const destination = join(publication, directory);
  let reserved = false;
  try {
    const receipt = await receiptAt(await realpath(staging), false);
    if (!receipt) return false;
    const space = await statfs(dirname(destination), { bigint: true });
    if (
      space.bavail * space.bsize <
      BigInt((config.minFreeStorageBytes ?? 0) + receiptBytes)
    )
      return false;
    const bytes = config.draftWorkCacheBytes ?? 0;
    reserved = database.transaction(() => {
      if (
        config.maxUserStorageBytes !== undefined &&
        database.jobs.storageUsageForUser(identity.userId) >
          config.maxUserStorageBytes - receiptBytes
      )
        return false;
      return database.drafts.reserveWorkCache(
        {
          ...identity,
          jobId: job.id,
          generation: job.lease_generation,
          bytes: receiptBytes,
        },
        {
          bytes,
          userBytes: Math.floor(bytes / 2),
          projectBytes: Math.floor(bytes / 8),
          entries: 128,
          userEntries: 32,
          projectEntries: 4,
        },
      );
    });
    if (!reserved) return false;
    await copyReceipt(receipt, destination);
    config.diagnostic?.({
      event: "renderer_worker.draft_work_cache_stored",
      bytes: receiptBytes,
    });
    return true;
  } catch {
    if (reserved) {
      // Discard the quota reservation only after removing its physical files.
      try {
        await rm(destination, { recursive: true, force: true });
        database.drafts.releaseWorkCache(job.id, job.lease_generation);
      } catch {
        // An incomplete optional seed is a cache miss. Preserve its accounting
        // until the existing Job recovery or cleanup removes the files.
        return true;
      }
    }
    return false;
  }
}
