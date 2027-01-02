import { rendererMcpEnglishMessages as messages } from "@latex-renderer/contracts/renderer-mcp-messages";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { JobRow } from "@latex-renderer/database";
import {
  diagnosticCoverageSchema,
  publicRenderMessage,
  splitWarnings,
  texFileError,
  texPassSchema,
  type JobStages,
  type RenderEngine,
  type TexPass,
} from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";

export interface RemoteRenderDiagnostic {
  severity: "error" | "warning";
  type: string;
  file: string | null;
  line: number | null;
  column: number | null;
  message: string;
  logLine?: number;
  messageTruncated?: boolean;
  fileTruncated?: boolean;
  tool?: string;
  texPass?: TexPass;
}

export interface RemoteRenderDiagnostics {
  jobId: string;
  status: JobRow["status"];
  engine: RenderEngine;
  diagnostics: RemoteRenderDiagnostic[];
  totals?: { errors: number; warnings: number };
  missingFonts?: string[];
  logExcerpt: string;
  logSha256?: string;
  rawLogResourceUri: string | null;
  coverage: {
    parser: ReturnType<typeof diagnosticCoverageSchema.parse> | null;
    storedItems: number;
    offset: number;
    nextOffset: number | null;
    storedListOmitted: number;
    logStatus: "absent" | "available" | "unavailable";
    logExcerptTruncated: boolean;
  };
  earlierWarningsOmitted: number;
  warningsHint?: string;
  logTool?: "read_render_log";
  retryable: boolean;
  retryReason: string;
  stage?: "pdf" | "svg";
}

export async function renderDiagnostics({
  row,
  stages,
  selectedStage,
  stageWasRequested,
  offset,
  limit,
  errorsJson,
  compact = false,
  includeEarlierPasses = false,
  readLog,
  logSha256,
  rawLogResourceUri = null,
}: {
  row: Pick<JobRow, "id" | "status" | "engine"> &
    Partial<Pick<JobRow, "error_code">>;
  stages: JobStages | undefined;
  selectedStage: "pdf" | "svg";
  stageWasRequested: boolean;
  offset: number | undefined;
  limit: number | undefined;
  errorsJson: string | undefined;
  compact?: boolean;
  includeEarlierPasses?: boolean;
  readLog?: (range: RenderLogRange) => Promise<{
    text: string;
    startByte: number;
    startLine?: number | null;
    endByte?: number;
    totalBytes?: number;
  }>;
  logSha256?: string;
  rawLogResourceUri?: string | null;
}): Promise<RemoteRenderDiagnostics> {
  if (offset !== undefined && limit === undefined)
    throw new AppError(
      "DIAGNOSTICS_RANGE",
      "A diagnostic offset requires an explicit limit",
      416,
    );
  const parsed =
    errorsJson === undefined
      ? {
          errors: [],
          warnings: [],
          coverage: null,
          errorsOmitted: 0,
          warningsOmitted: 0,
        }
      : parseDiagnosticsJson(errorsJson, compact);
  const warnings = includeEarlierPasses
    ? parsed.warnings
    : splitWarnings(parsed.warnings).current;
  const earlierWarningsOmitted = parsed.warnings.length - warnings.length;
  const entries: RemoteRenderDiagnostic[] = [
    ...parsed.errors.map((item) => ({
      ...item,
      severity: "error" as const,
      column: null,
    })),
    ...warnings.map((item) => ({
      ...item,
      severity: "warning" as const,
      column: null,
    })),
  ];
  const start = offset ?? 0;
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start > entries.length ||
    (limit !== undefined &&
      (!Number.isSafeInteger(limit) || limit < 1 || limit > 25))
  )
    throw new AppError(
      "DIAGNOSTICS_RANGE",
      "Diagnostic page is outside stored results",
      416,
    );
  const diagnostics =
    limit === undefined ? entries : entries.slice(start, start + limit);
  const stage = stages?.[selectedStage];
  const status =
    stage &&
    (stage.status === "succeeded" ||
      stage.errorCode ||
      stage.status === "canceled")
      ? stage.status
      : row.status;
  const failed = ["failed", "timeout", "rejected", "canceled"].includes(status);
  const first = parsed.errors[0];
  const line = first?.logLine;
  const skipLog = compact || !failed;
  const log =
    skipLog || !readLog
      ? null
      : await readLog(
          line ? { startLine: Math.max(1, line - 1), endLine: line + 4 } : {},
        ).catch(() => null);
  const excerpt =
    log === null ? null : diagnosticLogExcerpt(log.text, first, log.startLine);
  const code = stage?.errorCode ?? row.error_code;
  const missingFonts = new Set<string>();
  if (!compact && failed) {
    const messages = [
      ...parsed.errors.map((item) => item.message),
      log?.text ?? "",
    ];
    for (const message of messages) {
      const text = message.replace(/\r?\n\(fontspec\)[ \t]*/g, " ");
      for (const match of text.matchAll(
        /The font "([^"\r\n]{1,200})"\s+cannot be found|Font [^\r\n=]{0,120}=([^\s]{1,200})[^\r\n]{0,120}not loadable: Metric \(TFM\) file not found/gi,
      )) {
        const name = match[1] ?? match[2];
        if (name && missingFonts.size < 16) missingFonts.add(name);
      }
    }
  }
  return {
    ...(compact && {
      totals: {
        errors:
          parsed.errors.length +
          parsed.errorsOmitted +
          (parsed.coverage?.errorsOmitted ?? 0),
        warnings:
          warnings.length +
          parsed.warningsOmitted +
          (parsed.coverage?.warningsOmitted ?? 0),
      },
    }),
    ...(missingFonts.size && { missingFonts: [...missingFonts] }),
    jobId: row.id,
    status: row.status,
    engine: row.engine,
    diagnostics,
    earlierWarningsOmitted,
    ...(earlierWarningsOmitted && {
      warningsHint: "includeEarlierPasses=true",
    }),
    ...(readLog && { logTool: "read_render_log" as const }),
    logExcerpt: excerpt?.text ?? "",
    ...(logSha256 === undefined ? {} : { logSha256 }),
    rawLogResourceUri,
    coverage: {
      parser: parsed.coverage,
      storedItems: entries.length,
      offset: start,
      nextOffset:
        start + diagnostics.length < entries.length
          ? start + diagnostics.length
          : null,
      storedListOmitted: parsed.errorsOmitted + parsed.warningsOmitted,
      logStatus:
        readLog === undefined
          ? "absent"
          : log || skipLog
            ? "available"
            : "unavailable",
      logExcerptTruncated:
        log !== null &&
        (log.startByte > 0 ||
          log.endByte !== log.totalBytes ||
          excerpt?.truncated === true),
    },
    ...retryAdvice(
      status,
      code,
      parsed.errors.some(
        (item) => item.logLine !== undefined && item.tool !== "svg",
      ),
    ),
    ...(stages === undefined && !stageWasRequested
      ? {}
      : { stage: selectedStage }),
  };
}

export interface RenderLogRange {
  startByte?: number | undefined;
  startLine?: number | undefined;
  endLine?: number | undefined;
}

export interface RenderLogReadOptions extends RenderLogRange {
  cursor?: string | undefined;
  sha256?: string | undefined;
}

export function assertLogRange(
  size: number,
  { startByte, startLine, endLine }: RenderLogRange,
): void {
  if (
    (startByte !== undefined &&
      (!Number.isSafeInteger(startByte) ||
        startByte < 0 ||
        startByte > size ||
        startLine !== undefined)) ||
    (startLine !== undefined &&
      (!Number.isSafeInteger(startLine) || startLine < 1)) ||
    (endLine !== undefined &&
      (startLine === undefined ||
        !Number.isSafeInteger(endLine) ||
        endLine < startLine))
  )
    throw invalidLogRange();
}

export function invalidLogRange(): AppError {
  return new AppError("LOG_RANGE_INVALID", "Invalid compile log range", 416);
}

export async function readLogWindow(
  path: string,
  signal: AbortSignal,
  size: number,
  { startByte, startLine, endLine }: RenderLogRange,
  maxBytes: number,
) {
  signal.throwIfAborted();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== size)
      throw new AppError(
        "LOG_UNAVAILABLE",
        "The stored compile log cannot be read",
        409,
      );
    let start = startByte ?? Math.max(0, size - maxBytes);
    // A resolved cursor supplies the byte position and its physical line.
    if (startByte === undefined && startLine !== undefined)
      start = await locateLogLine(
        file,
        startLine,
        AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      );
    if (startLine !== undefined && start === size)
      throw new AppError(
        "LOG_RANGE_INVALID",
        "Log line is outside the stored log",
        416,
      );
    const bytes = Buffer.alloc(Math.min(maxBytes, size - start));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, start);
    signal.throwIfAborted();
    if (bytesRead !== bytes.length)
      throw new AppError(
        "LOG_UNAVAILABLE",
        "The stored compile log cannot be read",
        409,
      );
    let end = bytesRead;
    if (start + bytesRead < size) {
      const next = Buffer.alloc(1);
      if ((await file.read(next, 0, 1, start + end)).bytesRead !== 1)
        throw new AppError(
          "LOG_UNAVAILABLE",
          "The stored compile log cannot be read",
          409,
        );
      if (isUtf8Continuation(next.readUInt8(0)))
        end = completeUtf8Prefix(bytes, end);
    }
    let begin = 0;
    if (start > 0 && startLine === undefined)
      while (
        begin < Math.min(end, 3) &&
        isUtf8Continuation(bytes.readUInt8(begin))
      )
        begin++;
    let lineRange: { endLine: number; lineRangeComplete: boolean } | undefined;
    let continuation:
      { byte: number; line: number; endLine: number } | undefined;
    if (startLine !== undefined && endLine !== undefined) {
      const limit = boundLogLines(
        bytes.subarray(0, end),
        startLine,
        endLine,
        start + end === size,
      );
      end = limit.end;
      lineRange = {
        endLine: limit.endLine,
        lineRangeComplete: limit.complete,
      };
      if (!limit.complete && start + end < size)
        continuation = { byte: start + end, line: limit.nextLine, endLine };
    }
    signal.throwIfAborted();
    return {
      startByte: start + begin,
      endByte: start + end,
      totalBytes: size,
      startLine: startLine ?? (start === 0 ? 1 : null),
      ...lineRange,
      nextByte:
        lineRange === undefined && start + end < size ? start + end : null,
      continuation,
      text: sanitizeLog(bytes.subarray(begin, end).toString("utf8")),
    };
  } finally {
    await file.close();
  }
}

function isUtf8Continuation(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

function completeUtf8Prefix(bytes: Buffer, end: number): number {
  // Valid UTF-8 has at most three bytes before a split. For malformed bytes
  // let the decoder substitute a replacement character and advance the page.
  for (let length = 1; length <= Math.min(end, 3); length++) {
    const byte = bytes.readUInt8(end - length);
    if (isUtf8Continuation(byte)) continue;
    const width =
      byte >= 0xf0 && byte <= 0xf4
        ? 4
        : byte >= 0xe0 && byte <= 0xef
          ? 3
          : byte >= 0xc2 && byte <= 0xdf
            ? 2
            : 1;
    return width > length ? end - length : end;
  }
  return end;
}

function boundLogLines(
  bytes: Buffer,
  startLine: number,
  requestedEnd: number,
  atEof: boolean,
) {
  let line = startLine;
  let position = 0;
  for (let lf = bytes.indexOf(10); lf >= 0; lf = bytes.indexOf(10, position)) {
    position = lf + 1;
    if (line === requestedEnd)
      return {
        end: position,
        endLine: line,
        nextLine: line + 1,
        complete: true,
      };
    line++;
  }
  const endLine = position === bytes.length ? line - 1 : line;
  return {
    end: bytes.length,
    endLine,
    nextLine: line,
    complete: atEof && endLine === requestedEnd,
  };
}

type ParsedDiagnosticItem = Omit<RemoteRenderDiagnostic, "severity" | "column">;

function parseDiagnosticsJson(value: string, compact: boolean) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new AppError("DIAGNOSTICS_INVALID", "Stored diagnostics are invalid");
  }
  if (typeof parsed !== "object" || parsed === null)
    throw new AppError("DIAGNOSTICS_INVALID", "Stored diagnostics are invalid");
  const object = parsed as {
    errors?: unknown;
    warnings?: unknown;
    coverage?: unknown;
  };
  const coverage = diagnosticCoverageSchema.safeParse(object.coverage);
  const count = (entries: unknown): number =>
    Array.isArray(entries) ? Math.max(0, entries.length - 500) : 0;
  return {
    errors: diagnosticItems(object.errors, "latex-error", compact),
    warnings: diagnosticItems(object.warnings, "latex-warning", compact),
    coverage: coverage.success ? coverage.data : null,
    errorsOmitted: count(object.errors),
    warningsOmitted: count(object.warnings),
  };
}

function diagnosticItems(
  value: unknown,
  fallbackType: string,
  compact: boolean,
): ParsedDiagnosticItem[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 500).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.message !== "string") return [];
    const logLine = candidate.logLine;
    const texPass =
      candidate.texPass === undefined
        ? undefined
        : texPassSchema.safeParse(candidate.texPass);
    return [
      {
        type:
          typeof candidate.type === "string"
            ? candidate.type.slice(0, 100)
            : fallbackType,
        file:
          typeof candidate.file === "string"
            ? candidate.file.slice(0, 500)
            : null,
        line:
          typeof candidate.line === "number" &&
          Number.isSafeInteger(candidate.line)
            ? candidate.line
            : null,
        ...(compact &&
          typeof candidate.file === "string" &&
          candidate.file.length > 500 && { fileTruncated: true }),
        message:
          publicRenderMessage(candidate.message.slice(0, 2000), null) ?? "",
        ...(typeof logLine === "number" &&
        Number.isSafeInteger(logLine) &&
        logLine > 0
          ? { logLine }
          : {}),
        ...(candidate.messageTruncated === true ||
        candidate.message.length > 2000
          ? { messageTruncated: true }
          : {}),
        ...(typeof candidate.tool === "string"
          ? { tool: candidate.tool.slice(0, 50) }
          : {}),
        ...(texPass?.success ? { texPass: texPass.data } : {}),
      },
    ];
  });
}

function retryAdvice(
  status: string,
  code: string | null | undefined,
  documentError: boolean,
) {
  const no = (retryReason: string) => ({ retryable: false, retryReason });
  const yes = (retryReason: string) => ({ retryable: true, retryReason });
  if (!["failed", "timeout", "rejected", "canceled"].includes(status))
    return no(messages.retryNone);
  if (code === "LATEX_COMPILE_TIMEOUT") return no(messages.retryTexTimeout);
  if (code === "RENDERER_MEMORY_LIMIT" || code === "SVG_MEMORY_LIMIT")
    return no(messages.retryMemory);
  if (status === "rejected" || code === "LATEX_COMPILE_FAILED" || documentError)
    return no(messages.retryInput);
  if (status === "canceled" || code === "WORKER_CRASHED")
    return yes(messages.retryInterrupted);
  if (code === "INSUFFICIENT_STORAGE" || code === "HOST_RESOURCE_WAIT")
    return yes(messages.retryResources);
  if (
    code === "JOB_TIMEOUT" ||
    code === "PREVIEW_TIMEOUT" ||
    code === "SVG_TIMEOUT"
  )
    return yes(messages.retryServiceTimeout);
  return no(messages.retryUnknown);
}

function diagnosticLogExcerpt(
  text: string,
  first: ParsedDiagnosticItem | undefined,
  startLine?: number | null,
) {
  const lines = text.split(/\r?\n/);
  const known = first?.logLine && startLine ? first.logLine - startLine : -1;
  const needle = first?.message.slice(0, 160);
  let match =
    known >= 0 && known < lines.length
      ? known
      : needle
        ? lines.findIndex((line) => line.includes(needle))
        : -1;
  if (match < 0)
    match = lines.findIndex(
      (line) =>
        /^(?:! |Runaway argument\?|.*Fatal error|.* Error:|renderer: )/i.test(
          line,
        ) || texFileError(line) !== null,
    );
  // A worker can stop without a recognizable TeX error. Keep the last
  // visible lines of the same bounded log window in that case.
  const selected =
    match < 0 ? lines : lines.slice(Math.max(0, match - 1), match + 5);
  const visible = selected.filter((line) => !line.startsWith("RENDERER_"));
  const context = (match < 0 ? visible.slice(-6) : visible)
    .map((line) => line.slice(0, 1000))
    .join("\n");
  return { text: context, truncated: context.length < text.length };
}

function sanitizeLog(value: string): string {
  return value.replace(
    // eslint-disable-next-line no-control-regex -- renderer logs are untrusted input.
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u009b]/g,
    "",
  );
}

async function locateLogLine(
  file: Awaited<ReturnType<typeof open>>,
  line: number,
  signal: AbortSignal,
): Promise<number> {
  if (line === 1) return 0;
  const bytes = Buffer.alloc(64 * 1024);
  let position = 0;
  let current = 1;
  for (;;) {
    signal.throwIfAborted();
    const { bytesRead } = await file.read(bytes, 0, bytes.length, position);
    if (bytesRead === 0)
      throw new AppError(
        "LOG_RANGE_INVALID",
        "Log line is outside the stored log",
        416,
      );
    const window = bytes.subarray(0, bytesRead);
    for (let at = window.indexOf(10); at >= 0; at = window.indexOf(10, at + 1))
      if (++current === line) return position + at + 1;
    position += bytesRead;
  }
}
