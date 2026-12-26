import type { Stats } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { parsePreviewVariantPath } from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import {
  assertOutputDirectory,
  assertOutputFile,
  optionalOutputStat,
} from "./output-safety.js";

export async function readPreviousManifest(root: string) {
  const manifestPath = join(root, "job.json"),
    manifestInfo = await optionalStat(manifestPath);
  if (manifestInfo === undefined) return;
  assertRegularFile(manifestInfo);
  if (manifestInfo.size > 4 * 1024 * 1024)
    throw new AppError(
      "INVALID_ARTIFACT_MANIFEST",
      "Previous job metadata is too large",
      400,
    );
  let previous: unknown;
  try {
    previous = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
    throw new AppError(
      "INVALID_ARTIFACT_MANIFEST",
      "Previous job metadata is invalid",
      400,
    );
  }
  if (typeof previous !== "object" || previous === null)
    throw new AppError(
      "INVALID_ARTIFACT_MANIFEST",
      "Previous job metadata is invalid",
      400,
    );
  return previous as {
    id?: unknown;
    artifacts?: unknown;
    previews?: unknown;
    previewVariants?: unknown;
    retainedPaths?: unknown;
  };
}

/** Delete only generated paths recorded by the previous job, not user files. */
export async function pruneGeneratedArtifacts(
  root: string,
  keep: ReadonlySet<string>,
  jobId?: string,
): Promise<string[]> {
  const record = await readPreviousManifest(root);
  if (!record) return [];
  const candidates = new Set<string>();
  if (Array.isArray(record.retainedPaths))
    for (const path of record.retainedPaths as unknown[])
      if (typeof path === "string" && generatedPath(path)) candidates.add(path);
  for (const items of [
    record.artifacts,
    record.previews,
    record.previewVariants,
  ]) {
    if (!Array.isArray(items)) continue;
    for (const item of items as unknown[]) {
      if (typeof item !== "object" || item === null) continue;
      const path = (item as { relativePath?: unknown }).relativePath;
      if (typeof path !== "string" || !generatedPath(path)) continue;
      candidates.add(path);
      // Older servers advertise padded names; newer clients save a canonical
      // local name, so recognize both representations in the previous manifest.
      const preview = /^previews\/page-(0*[1-9][0-9]*)\.png$/.exec(path);
      if (preview !== null)
        candidates.add(`previews/page-${Number(preview[1])}.png`);
    }
  }
  const retained: string[] = [];
  for (const name of candidates) {
    if (keep.has(name)) continue;
    let current = root,
      exists = true;
    for (const component of name.split("/").slice(0, -1)) {
      current = join(current, component);
      const info = await optionalStat(current);
      if (info === undefined) {
        exists = false;
        break;
      }
      assertOutputDirectory(info);
    }
    if (!exists) continue;
    const path = join(root, name),
      info = await optionalStat(path);
    if (info === undefined) continue;
    assertRegularFile(info);
    if (jobId !== undefined && record.id === jobId) retained.push(name);
    else await unlink(path);
  }
  return retained;
}

function generatedPath(path: string): boolean {
  return (
    [
      "result.pdf",
      "compile.log",
      "errors.json",
      "svg/manifest.json",
      "svg/compile.log",
      "svg/errors.json",
      "svg/dependencies.json",
    ].includes(path) ||
    /^previews\/page-[0-9]+\.png$/.test(path) ||
    parsePreviewVariantPath(path) !== undefined ||
    /^svg\/objects\/(?:math|tikz)-[0-9]{6}\.svg$/.test(path)
  );
}

function assertRegularFile(info: Stats): void {
  assertOutputFile(info);
}

async function optionalStat(path: string) {
  return optionalOutputStat(path);
}
