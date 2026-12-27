import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { previewPageSizesSchema } from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import type { ValidatedArtifact } from "./artifact-validator.js";

/** Produced by sandboxed pdfinfo, never inferred from the input or PNG count.
 * Older Runtimes omit the file and keep their existing eager preview contract. */
export async function previewMetadata(
  directory: string,
  artifacts: readonly ValidatedArtifact[],
  allowDeferred = false,
) {
  let handle;
  try {
    handle = await open(
      join(directory, ".preview-info.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > 8192)
      throw new AppError(
        "PREVIEW_METADATA_INVALID",
        "Preview metadata is unsafe",
      );
    const data: unknown = JSON.parse(await handle.readFile("utf8"));
    if (typeof data !== "object" || data === null)
      throw new AppError(
        "PREVIEW_METADATA_INVALID",
        "Preview metadata is invalid",
      );
    const value = data as Record<string, unknown>;
    const eager =
      value.schemaVersion === 1 &&
      artifacts.some(
        (a) => a.path === "previews/page-1.png" && a.type === "preview",
      );
    const deferred =
      allowDeferred &&
      value.schemaVersion === 2 &&
      value.firstPage === "on-demand" &&
      artifacts.some((a) => a.path === "result.pdf" && a.type === "pdf") &&
      !artifacts.some((a) => a.type === "preview");
    if (
      !(eager || deferred) ||
      value.dpi !== 150 ||
      !Number.isSafeInteger(value.pages) ||
      Number(value.pages) < 1 ||
      Number(value.pages) > 100
    )
      throw new AppError(
        "PREVIEW_METADATA_INVALID",
        "Preview metadata is invalid",
      );
    const sizes = previewPageSizesSchema.safeParse(value.pageSizes);
    return {
      page_count: Number(value.pages),
      ...(sizes.success &&
        sizes.data.length === value.pages && {
          page_sizes_json: JSON.stringify(sizes.data),
        }),
    };
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return undefined;
    throw error;
  } finally {
    await handle?.close();
  }
}
