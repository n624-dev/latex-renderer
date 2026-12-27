import { openAsBlob } from "node:fs";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  type ResourceLimits,
} from "@latex-renderer/shared";
import {
  addSourceFile,
  additionPath,
  missingFiles,
  UploadDiagnostic,
  type MissingFile,
  type SourceZipOrigin,
} from "@latex-renderer/shared/source-preflight";

export type MissingReference = Omit<MissingFile, "archive">;
type Addition = { path: string; local: string } | undefined;
export type ReviewFiles = (
  items: MissingReference[],
) => Addition | Promise<Addition>;

// Only the private staging ZIP is writable here. A TeX reference never
// determines a local path to read.
export async function reviewArchive(
  zip: string,
  entrypoint: string,
  limits: Readonly<ResourceLimits> = DEFAULT_RESOURCE_LIMITS,
  review: ReviewFiles,
  signal?: AbortSignal,
  origin: SourceZipOrigin = "user",
) {
  const current = () => !signal?.aborted;
  const original = await readFile(zip, { signal });
  let bytes: Uint8Array = original;
  let files = 0;
  for (;;) {
    const items = await missingFiles(
      [{ bytes, entrypoint, label: entrypoint }],
      limits,
      current,
    );
    signal?.throwIfAborted();
    const choice = await review(
      items.map(({ path, source, line, extensions, existing, canAdd }) => ({
        path,
        source,
        line,
        extensions,
        canAdd,
        ...(existing === undefined ? {} : { existing }),
      })),
    );
    signal?.throwIfAborted();
    if (!choice) break;
    const item = items.find((item) => item.path === choice.path);
    const name = basename(choice.local);
    const path =
      item && item.canAdd && !item.existing
        ? additionPath(item, { name })
        : undefined;
    try {
      if (!path || !(await lstat(choice.local)).isFile())
        throw UploadDiagnostic.create("zipPackFile");
      const file = new File([await openAsBlob(choice.local)], name);
      const result = await addSourceFile(
        bytes,
        { file, path },
        limits,
        current,
        origin,
      );
      signal?.throwIfAborted();
      if (!result) throw UploadDiagnostic.create("zipPackFile");
      bytes = result.archive;
      files = result.names.length;
    } catch {
      signal?.throwIfAborted();
      throw new AppError(
        "SOURCE_ADDITION_FAILED",
        "File could not be added",
        400,
      );
    }
  }
  if (bytes === original) return;
  await writeFile(zip, bytes, { signal });
  return { size: bytes.byteLength, files };
}
