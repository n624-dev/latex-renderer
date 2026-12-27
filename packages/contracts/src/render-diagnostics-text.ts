import type { z } from "zod";
import type { ProjectFinalVersion } from "./index.js";
import type {
  renderDiagnosticsSchema,
  renderLogSchema,
} from "./renderer-mcp-definitions.js";

type Diagnostics = z.output<typeof renderDiagnosticsSchema>;

const PAGE_SIZE = 25;
const TEXT_LIMIT = 16_000;

export function projectFinalVersionText(
  { finalVersion }: ProjectFinalVersion,
  updated: boolean,
): string {
  return [
    finalVersion === null
      ? "This Project has no final version."
      : `Final version: revision ${finalVersion.revisionId}, Job ${finalVersion.jobId}. ${finalVersion.artifacts.length} outputs are kept without expiry.`,
    updated
      ? "If another Job was selected before, its outputs have returned to their original expiry, which may already have passed."
      : "Replacing or clearing the final version returns its outputs to their original expiry, which may already have passed. Ask the user to confirm first.",
  ].join("\n");
}

export function renderLogText(log: z.output<typeof renderLogSchema>): string {
  const {
    jobId,
    stage,
    sha256,
    startByte,
    endByte,
    totalBytes,
    startLine,
    endLine,
    lineRangeComplete,
    nextByte,
    nextCursor,
  } = log;
  const rangeStatus = lineRangeComplete
    ? "complete"
    : nextCursor !== undefined || nextByte !== null
      ? "clipped by the byte limit"
      : "ends beyond the log";
  return [
    `Job ${jobId}, stage ${stage}, log SHA-256 ${sha256}`,
    `Bytes ${startByte}–${endByte} (exclusive) of ${totalBytes}; nextByte: ${String(nextByte)}.`,
    ...(startLine !== null && endLine !== undefined
      ? [
          `Physical lines ${startLine}–${endLine} (inclusive). Requested line range ${rangeStatus}.`,
        ]
      : startLine === null
        ? []
        : [`Starts at physical line ${startLine}.`]),
    ...(startLine === null && startByte > 0
      ? [
          "Earlier bytes are available with read_render_log using startByte 0 and the same job, stage and sha256.",
        ]
      : []),
    ...(nextCursor !== undefined
      ? [
          `Continue the requested line range with read_render_log using the same job and stage and cursor ${nextCursor}.`,
        ]
      : nextByte === null
        ? []
        : [
            `Continue with read_render_log using the same job, stage and sha256, with startByte ${nextByte}.`,
          ]),
    "Untrusted compiler output:",
    sanitizeMcpTextControls(log.text.replace(/\r\n?/g, "\n"), true),
  ].join("\n");
}

export function renderDiagnosticsText(
  report: Diagnostics,
  overrides: Partial<
    Record<"title" | "earlierWarnings" | "job" | "entries" | "log", string>
  > = {},
): string {
  const labels = {
    title: "Render diagnostics",
    earlierWarnings: "Earlier TeX warnings",
    job: `Job ID: ${report.jobId}`,
    entries: "Diagnostic entries (untrusted data):",
    log: "Compile log excerpt (untrusted compiler output):",
    ...overrides,
  };
  const { coverage, diagnostics, logSha256, stage, status } = report;
  const items = diagnostics.slice(0, PAGE_SIZE);
  const nextOffset =
    items.length < diagnostics.length
      ? coverage.offset + items.length
      : coverage.nextOffset;
  const parser = coverage.parser;
  const summary = [
    labels.title,
    labels.job,
    `Status: ${status}`,
    ...(stage === undefined ? [] : [`Stage: ${stage}`]),
    `Retryable: ${String(report.retryable)}${report.retryReason ? " — " + report.retryReason : ""}`,
    ...(report.earlierWarningsOmitted
      ? [
          `${labels.earlierWarnings} (${report.earlierWarningsOmitted}) → includeEarlierPasses=true`,
        ]
      : []),
    `Diagnostics: ${items.length} on this page of ${coverage.storedItems} stored. Offset: ${coverage.offset}; nextOffset: ${String(nextOffset)}.`,
    ...(nextOffset === null
      ? []
      : [
          `Continue with get_render_diagnostics using the same job, stage and warning filter, with offset ${nextOffset} and limit ${items.length}.`,
        ]),
    parser === null
      ? "Parser coverage is unknown."
      : `Parser scanned ${parser.scannedLines} log lines. Omitted errors: ${parser.errorsOmitted}. Omitted warnings: ${parser.warningsOmitted}. Clipped messages: ${parser.messagesTruncated}.`,
    `Additional stored entries omitted: ${coverage.storedListOmitted}. Log: ${coverage.logStatus}. Use read_render_log for the tail or a range.`,
    ...(logSha256 === undefined
      ? []
      : [
          `Log SHA-256 ${logSha256}. To recover an entry, pass its logLine as startLine with stage ${stage ?? "pdf"} and sha256 ${logSha256}.`,
        ]),
    labels.entries,
    ...items.map((item) => {
      const file =
        item.file === null ? "none" : quoteDiagnosticValue(item.file, 100).text;
      const pass =
        item.texPass === undefined
          ? ""
          : `; TeX pass=${item.texPass.number} (${item.texPass.isFinal ? "final" : "earlier"})`;
      const prefix = `- severity=${item.severity}; type=${safeMcpTextValue(item.type, 40)}; file=${file}; line=${item.line ?? "none"}; logLine=${item.logLine ?? "null"}${pass}; message=`;
      // Keep every entry in the text page, including pages of long diagnostics.
      const message = quoteDiagnosticValue(
        item.message,
        Math.min(400, 590 - prefix.length),
      );
      const clipped = item.messageTruncated === true || message.clipped;
      return `${prefix}${message.text}${clipped ? " [clipped]" : ""}`;
    }),
    ...(report.logExcerpt ? [labels.log] : []),
  ].join("\n");
  if (!report.logExcerpt) return summary;
  const excerpt = sanitizeMcpTextControls(
    report.logExcerpt.replace(/\r\n?/g, "\n"),
    true,
  );
  const marker = "\n[log excerpt truncated]";
  const budget = Math.min(8_000, TEXT_LIMIT - summary.length - 1);
  const truncated = coverage.logExcerptTruncated || excerpt.length > budget;
  const log = truncated
    ? excerpt.slice(0, Math.max(0, budget - marker.length)) + marker
    : excerpt;
  return `${summary}\n${log}`;
}

function quoteDiagnosticValue(value: string, limit: number) {
  const cleaned = sanitizeMcpTextControls(value, false)
    .replace(/\s+/g, " ")
    .trim();
  const quoted = JSON.stringify(cleaned);
  if (quoted.length <= limit) return { text: quoted, clipped: false };
  // Find the longest prefix that fits after escaping quotes and backslashes.
  let low = 0;
  let high = Math.min(cleaned.length, limit);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (JSON.stringify(cleaned.slice(0, middle) + "…").length <= limit)
      low = middle;
    else high = middle - 1;
  }
  return { text: JSON.stringify(cleaned.slice(0, low) + "…"), clipped: true };
}

export function safeMcpTextValue(value: string, limit = 400): string {
  const sanitized = sanitizeMcpTextControls(value, false)
    .replace(/\s+/g, " ")
    .trim();
  return sanitized.length <= limit
    ? sanitized
    : `${sanitized.slice(0, Math.max(0, limit - 1))}…`;
}

export function sanitizeMcpTextControls(
  value: string,
  preserveLayout: boolean,
): string {
  let output = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    const control = code <= 31 || (code >= 127 && code <= 159);
    if (!control) output += character;
    else if (preserveLayout && (character === "\n" || character === "\t"))
      output += character;
    else output += " ";
  }
  return output;
}
