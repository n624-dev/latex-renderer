import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type {
  JobResponse,
  SourceDownloadTarget,
} from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import { optionalOutputStat } from "./output-safety.js";
import { withSourceDownloadDestination } from "./source-download-destination.js";

interface SourceDownloadTransport {
  downloadSource(
    target: SourceDownloadTarget,
    save: (write: (output: Writable) => Promise<void>) => Promise<void>,
    options: { signal: AbortSignal; expectedSha256?: string },
  ): Promise<{ size: number; sha256: string }>;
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
  const requested = resolve(outputDirectory);
  const names = [basename(requested)];
  let parent = dirname(requested);
  while ((await optionalOutputStat(parent)) === undefined) {
    names.unshift(basename(parent));
    parent = dirname(parent);
  }
  const root = await realpath(parent);
  return withSourceDownloadDestination(
    source,
    root,
    join(root, ...names),
    options.signal,
    async ({ path, save }) => {
      const { size, sha256 } = await client.downloadSource(source, save, options);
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
  if (!sourceId)
    throw new AppError("SOURCE_NOT_FOUND", noJobSource, 404);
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

async function hashFile(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash, { signal });
  return hash.digest("hex");
}

const noJobSource =
  "This Job's Source is not available as a one-off download. For a saved revision, use projects source.";
