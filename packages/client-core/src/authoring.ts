import { lstat, open, writeFile } from "node:fs/promises";
import { rendererApiAuthoringTools } from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  sha256Hex,
  type ResourceLimits,
} from "@latex-renderer/shared";
import { projectDocumentConditionsSchema } from "@latex-renderer/contracts";

const fileLimit = 1024 * 1024;

function invalidInput() {
  return new AppError(
    "INVALID_AUTHORING_INPUT",
    "Invalid file or arguments",
    400,
  );
}

async function localFile(file: string) {
  const info = await lstat(file);
  if (!info.isFile() || info.size > fileLimit) throw invalidInput();
  const handle = await open(file, "r");
  try {
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw invalidInput();
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export async function draftChanges(pairs: string[]) {
  // The server accepts at most 100 changed files in one request.
  if (!pairs.length || pairs.length % 2 || pairs.length > 200)
    throw invalidInput();
  const files = [];
  let size = 0;
  for (let i = 0; i < pairs.length; i += 2) {
    const path = pairs[i];
    const file = pairs[i + 1];
    if (!path || !file) throw invalidInput();
    const bytes = await localFile(file);
    size += bytes.length;
    if (size > 4 * fileLimit) throw invalidInput();
    files.push({ path, base64: bytes.toString("base64") });
  }
  return files;
}

export async function readRequirements(file: string, kind: "edit" | "check") {
  const bytes = await localFile(file);
  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalidInput();
  }
  if (kind === "edit") {
    const entries = projectDocumentConditionsSchema.safeParse(input);
    if (!entries.success) throw invalidInput();
    return { entries: entries.data };
  }
  const check =
    rendererApiAuthoringTools().check_document_requirements.inputSchema.safeParse(
      input,
    );
  if (!check.success) throw invalidInput();
  return check.data;
}

interface DraftReader {
  runAuthoringOperation(
    operation: "get_project_draft_file",
    input: Record<string, unknown>,
    options: { signal: AbortSignal },
  ): Promise<unknown>;
  sourceLimits?(options: {
    signal: AbortSignal;
  }): Promise<ResourceLimits | undefined>;
}

export async function downloadDraftFile(
  client: DraftReader,
  input: { projectId: string; version: number; path: string },
  output: string,
  signal: AbortSignal,
) {
  const schema =
    rendererApiAuthoringTools().get_project_draft_file.outputSchema.shape.result.unwrap();
  const invalid = () =>
    new AppError("INVALID_DRAFT_FILE", "Invalid draft file", 502);
  // Reading a Draft does not need the permission that the limits request needs.
  const limits = await client
    .sourceLimits?.({ signal })
    .catch((error: unknown) => {
      if (error instanceof AppError && error.status === 403) return undefined;
      throw error;
    });
  const { maxExtractedBytes } = limits ?? DEFAULT_RESOURCE_LIMITS;
  let text = "";
  let bytes = 0;
  let digest: string | undefined;
  let total: number | undefined;
  for (;;) {
    const offset = text.length;
    const page = schema.safeParse(
      await client.runAuthoringOperation(
        "get_project_draft_file",
        { ...input, offset },
        { signal },
      ),
    );
    if (!page.success) throw invalid();
    const data = page.data;
    digest ??= data.sha256;
    total ??= data.totalUnits;
    // Pages use UTF-16 offsets and end on code point boundaries.
    bytes += Buffer.byteLength(data.text, "utf8");
    text += data.text;
    if (
      data.projectId !== input.projectId ||
      data.version !== input.version ||
      data.path !== input.path ||
      data.offset !== offset ||
      data.sha256 !== digest ||
      data.totalUnits !== total ||
      total > maxExtractedBytes ||
      bytes > maxExtractedBytes ||
      text.length > total
    )
      throw invalid();
    if (data.nextOffset === null) break;
    if (data.nextOffset !== text.length || text.length <= offset)
      throw invalid();
  }
  if (text.length !== total || sha256Hex(text) !== digest) throw invalid();
  signal.throwIfAborted();
  // Never truncate an edited copy, even when the destination appeared mid-read.
  try {
    await writeFile(output, text, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new AppError("OUTPUT_CONFLICT", "File already exists", 409);
    throw error;
  }
  return { ...input, output, sha256: digest };
}
