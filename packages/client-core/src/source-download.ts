import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, linkSync } from "node:fs";
import { copyFile, realpath, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type {
  JobResponse,
  SourceDownloadTarget,
} from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import { ensureSecureDirectory, optionalOutputStat } from "./output-safety.js";
import {
  outputConflict,
  withSourceDownloadDestination,
} from "./source-download-destination.js";

interface SourceDownloadTransport {
  downloadSource(
    target: SourceDownloadTarget,
    save: (write: (output: Writable) => Promise<void>) => Promise<void>,
    options: { signal: AbortSignal; expectedSha256?: string },
  ): Promise<{ size: number; sha256: string }>;
}

export async function downloadDirectory(outputDirectory: string) {
  const requested = resolve(outputDirectory);
  const names = [basename(requested)];
  let parent = dirname(requested);
  while ((await optionalOutputStat(parent)) === undefined) {
    names.unshift(basename(parent));
    parent = dirname(parent);
  }
  const root = await realpath(parent);
  return { root, output: join(root, ...names) };
}

/** Save a Source below a directory chosen by the user. Existing files are kept. */
export async function saveSourceDownload(
  client: SourceDownloadTransport,
  source: SourceDownloadTarget,
  outputDirectory: string,
  options: { signal: AbortSignal; expectedSha256?: string },
) {
  // The nearest existing parent may be reached through a link. The output
  // directory itself and everything below it may not.
  const { root, output } = await downloadDirectory(outputDirectory);
  return withSourceDownloadDestination(
    source,
    root,
    output,
    options.signal,
    async ({ path, save }) => {
      const { size, sha256 } = await client.downloadSource(
        source,
        save,
        options,
      );
      return { sourceId: source.sourceId, path, size, sha256 };
    },
  );
}

/** Save the original ZIP of the Source which a Job used. */
export async function saveJobSource(
  client: SourceDownloadTransport,
  job: Pick<JobResponse, "sourceId" | "sourceSha256" | "sourceSize">,
  outputDirectory: string,
  signal: AbortSignal,
) {
  const { sourceId, sourceSha256: sha256, sourceSize: size } = job;
  if (!sourceId) throw new AppError("SOURCE_NOT_FOUND", noJobSource, 404);
  const path = join(resolve(outputDirectory), `${sourceId}.zip`);
  const existing = await optionalOutputStat(path);
  // A repeated download finds the ZIP that the first one saved.
  if (
    existing?.isFile() &&
    existing.size === size &&
    (await hashFile(path, signal)) === sha256
  )
    return { sourceId, path, size, sha256 };
  try {
    return await saveSourceDownload(client, { sourceId }, outputDirectory, {
      signal,
      expectedSha256: sha256,
    });
  } catch (error) {
    if (error instanceof AppError && error.code === "SOURCE_NOT_FOUND")
      throw new AppError(error.code, noJobSource, error.status);
    throw error;
  }
}

/** Save the ZIP of a saved revision. A different file of that name is kept. */
export async function saveRevisionSource(
  client: {
    downloadProjectRevisionSource(
      projectId: string,
      revisionId: string,
      destination: string,
      options: { signal: AbortSignal },
    ): Promise<{ size: number; sha256: string }>;
  },
  projectId: string,
  revisionId: string,
  outputDirectory: string,
  signal: AbortSignal,
) {
  const output = resolve(outputDirectory);
  const path = join(output, `${revisionId}.zip`);
  const staged = join(output, `.${revisionId}-${randomUUID()}.zip`);
  await ensureSecureDirectory(output);
  try {
    const saved = await client.downloadProjectRevisionSource(
      projectId,
      revisionId,
      staged,
      { signal },
    );
    // Publish the complete file exclusively, with no asynchronous gap
    // between the cancellation check and the link.
    signal.throwIfAborted();
    try {
      try {
        linkSync(staged, path);
      } catch (error) {
        // Some file systems, such as exFAT, have no hard links.
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
        // A cancellation from here on is too late. Deleting the finished copy
        // could remove a file that someone else has put there since.
        await copyFile(staged, path, constants.COPYFILE_EXCL);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = await optionalOutputStat(path);
      if (
        !existing?.isFile() ||
        (await hashFile(path, signal)) !== saved.sha256
      )
        throw outputConflict();
    }
    return { path, ...saved };
  } finally {
    await rm(staged, { force: true });
  }
}

async function hashFile(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash, { signal });
  return hash.digest("hex");
}

const noJobSource =
  "This Job's Source is not available as a one-off download. For a saved revision, use projects source.";
