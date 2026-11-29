import type { ContentBlock } from "@modelcontextprotocol/server";
import type { RendererMcpTool } from "@latex-renderer/contracts";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { mcpText } from "./mcp-messages.js";

export type RemoteToolOperation = Exclude<RendererMcpTool, "get_profile">;

const MODEL_TEXT_LIMIT = 12_000;

const MODEL_ITEM_LIMIT = 400;

const MODEL_LIST_LIMIT = 50;

export function sourceContent(
  locale: DisplayLocale,
  operation: RemoteToolOperation,
  source: Record<string, unknown>,
  entrypoint?: string | null,
): ContentBlock[] {
  const labels: Partial<Record<RemoteToolOperation, string>> = {
      create_source: "Source created.",
      finalize_source_upload: "Source upload finalized.",
      update_source_file: "Source revision created for updated file.",
      delete_source_file: "Source revision created for deleted file.",
    },
    paths = stringArray(source.paths),
    revisionOf = nullableString(source.revisionOf),
    lines = [
      labels[operation] ?? "Source ready.",
      mcpText(locale, "sourceIdValue", { value: stringField(source, "id") }),
      `Status: ${stringField(source, "status")}`,
      `Files: ${paths.length}`,
      `Size: ${numberField(source, "size")} bytes`,
      ...(entrypoint
        ? [
            mcpText(locale, "entrypointUntrustedDataValue", {
              value: quoted(entrypoint),
            }),
          ]
        : []),
      mcpText(locale, "expiresAtValue", {
        value: stringField(source, "expiresAt"),
      }),
      ...(revisionOf === null
        ? []
        : [mcpText(locale, "revisionOfValue", { value: revisionOf })]),
      mcpText(locale, "pathsUntrustedData"),
      ...quotedList(paths, 20),
    ];
  return textContent(lines);
}

export function uploadContent(
  locale: DisplayLocale,
  operation: RemoteToolOperation,
  upload: Record<string, unknown>,
): ContentBlock[] {
  const received = numberField(upload, "receivedBytes"),
    expected = numberField(upload, "expectedBytes");
  return textContent([
    operation === "begin_source_upload"
      ? "Source upload started."
      : "Source chunk accepted.",
    mcpText(locale, "uploadIdValue", {
      value: stringField(upload, "uploadId"),
    }),
    mcpText(locale, "expectedBytesValue", { value: expected }),
    mcpText(locale, "receivedBytesValue", { value: received }),
    mcpText(locale, "nextOffsetValue", { value: received }),
    mcpText(locale, "maxChunkBytesValue", {
      value: numberField(upload, "maxChunkBytes"),
    }),
    mcpText(locale, "expiresAtValue", {
      value: stringField(upload, "expiresAt"),
    }),
  ]);
}

export function jobContent(
  locale: DisplayLocale,
  operation: RemoteToolOperation,
  job: Record<string, unknown>,
): ContentBlock[] {
  const labels: Partial<Record<RemoteToolOperation, string>> = {
      create_render: "Render created.",
      retry_render: "Render retry created.",
      retry_svg_render: "SVG retry queued; existing PDF retained.",
      get_render_status: "Render status.",
      get_render_artifacts: "Render artifacts.",
      cancel_render: "Render cancellation result.",
    },
    artifacts = recordArray(job.artifacts),
    source = nullableString(job.sourceId),
    projectRevision = nullableString(job.projectRevisionId),
    authoringProfile = nullableString(job.authoringProfile),
    retryOf = nullableString(job.retryOf),
    exitCode = nullableNumber(job.exitCode),
    errorCode = nullableString(job.errorCode),
    errorMessage = nullableString(job.errorMessage),
    previewPages = numberArray(job.previewPages),
    recovery = recordField(job, "previewRecovery"),
    lines = [
      labels[operation] ?? "Render result.",
      mcpText(locale, "jobIdValue", { value: stringField(job, "id") }),
      `Status: ${stringField(job, "status")}`,
      ...(typeof job.stages === "object" && job.stages !== null
        ? [
            mcpText(locale, "pdfStatusValue", {
              value: stringField(
                recordField(job.stages as Record<string, unknown>, "pdf"),
                "status",
              ),
            }),
            mcpText(locale, "svgStatusValue", {
              value: stringField(
                recordField(job.stages as Record<string, unknown>, "svg"),
                "status",
              ),
            }),
          ]
        : []),
      ...(source === null
        ? []
        : [mcpText(locale, "sourceIdValue", { value: source })]),
      ...(projectRevision === null
        ? []
        : [
            mcpText(locale, "projectRevisionIdValue", {
              value: projectRevision,
            }),
          ]),
      ...(authoringProfile === null
        ? []
        : [
            mcpText(locale, "selectedAuthoringProfileValue", {
              value: authoringProfile,
            }),
          ]),
      mcpText(locale, "entrypointUntrustedDataValue", {
        value: quoted(stringField(job, "entrypoint")),
      }),
      `Outputs: ${stringArray(job.outputs).join(", ")}`,
      ...(retryOf === null
        ? []
        : [mcpText(locale, "retryOfValue", { value: retryOf })]),
      mcpText(locale, "exitCodeValue", {
        value: exitCode === null ? "not available" : exitCode,
      }),
      ...(errorCode === null
        ? []
        : [mcpText(locale, "errorCodeValue", { value: safeValue(errorCode) })]),
      ...(errorMessage === null
        ? []
        : [
            mcpText(locale, "errorMessageUntrustedDataValue", {
              value: quoted(errorMessage),
            }),
          ]),
      mcpText(locale, "previewAvailableValue", {
        value: String(job.previewAvailable === true),
      }),
      ...(recovery.state === "missing" || recovery.state === "failed"
        ? [
            `PNG preview page 1 is ${recovery.state}.${recovery.retryTool === "get_render_preview" ? " Request page 1 again with get_render_preview for this Job." : ""}`,
          ]
        : []),
      ...(previewPages.length === 0
        ? []
        : [
            mcpText(locale, "previewPagesValue", {
              value: previewPages.join(", "),
            }),
          ]),
      `Artifacts: ${artifacts.length}`,
      ...artifacts
        .slice(0, 20)
        .map(
          (artifact) =>
            `- type=${safeValue(stringField(artifact, "type"))}; filename=${quoted(stringField(artifact, "filename"))}; size=${numberField(artifact, "size")} bytes; mime=${safeValue(stringField(artifact, "mimeType"))}`,
        ),
    ];
  return [
    ...textContent(lines),
    ...artifactResourceLinks(artifacts),
    {
      type: "resource_link" as const,
      name: "human-render-result",
      title: mcpText(locale, "humanWebResult"),
      uri: stringField(job, "webResultUrl"),
      description: mcpText(locale, "optionalAccessProtectedResultPageFor"),
      mimeType: "text/html",
    },
  ];
}

export function diagnosticsContent(
  locale: DisplayLocale,
  diagnostics: Record<string, unknown>,
): ContentBlock[] {
  const items = recordArray(diagnostics.diagnostics),
    excerpt = logExcerpt(diagnostics.logExcerpt),
    resourceUri = nullableString(diagnostics.rawLogResourceUri),
    coverage = recordField(diagnostics, "coverage"),
    parser = recordField(coverage, "parser"),
    next = nullableNumber(coverage.nextOffset),
    lines = [
      mcpText(locale, "renderDiagnostics"),
      mcpText(locale, "jobIdValue", {
        value: stringField(diagnostics, "jobId"),
      }),
      `Status: ${stringField(diagnostics, "status")}`,
      ...(diagnostics.stage === "pdf" || diagnostics.stage === "svg"
        ? [`Stage: ${diagnostics.stage}`]
        : []),
      `Retryable: ${String(diagnostics.retryable === true)}`,
      `Diagnostics: ${items.length} on this page of ${numberField(coverage, "storedItems")} stored. Offset: ${numberField(coverage, "offset")}; nextOffset: ${String(next)}.`,
      ...(next === null
        ? []
        : [
            `Continue with get_render_diagnostics and offset ${next}, using the same job and stage.`,
          ]),
      ...(items.length > 25
        ? [
            `This summary shows the first 25 entries. Call get_render_diagnostics with offset ${numberField(coverage, "offset") + 25} and limit 25 for more.`,
          ]
        : []),
      coverage.parser === null
        ? "Parser coverage is unknown."
        : `Parser scanned ${numberField(parser, "scannedLines")} log lines. Omitted errors: ${numberField(parser, "errorsOmitted")}. Omitted warnings: ${numberField(parser, "warningsOmitted")}. Clipped messages: ${numberField(parser, "messagesTruncated")}.`,
      `Additional stored entries omitted: ${numberField(coverage, "storedListOmitted")}. Log: ${stringField(coverage, "logStatus")}. Text below is an excerpt. Use read_render_log for the tail, a byte range, or a physical log line.`,
      mcpText(locale, "diagnosticEntriesUntrustedData"),
      ...items.slice(0, 25).map((item) => {
        const file = nullableString(item.file),
          line = nullableNumber(item.line),
          texPass = recordField(item, "texPass"),
          passNumber = nullableNumber(texPass.number),
          pass =
            passNumber === null
              ? ""
              : `; TeX pass=${passNumber} (${texPass.isFinal === true ? "final" : "earlier"})`;
        return `- severity=${safeValue(stringField(item, "severity"))}; type=${safeValue(stringField(item, "type"))}; file=${file === null ? "none" : quoted(file)}; line=${line === null ? "none" : line}; logLine=${String(nullableNumber(item.logLine))}${pass}; message=${quoted(stringField(item, "message"))}${item.messageTruncated === true || stringField(item, "message").length > MODEL_ITEM_LIMIT ? " [clipped]" : ""}`;
      }),
      mcpText(locale, "compileLogExcerptUntrustedCompilerOutput"),
      excerpt || "No compile log is available yet.",
    ];
  return [
    ...textContent(lines, 16_000),
    ...(resourceUri === null
      ? []
      : [
          {
            type: "resource_link" as const,
            name: "compile-log",
            title: mcpText(locale, "completeCompileLog"),
            uri: resourceUri,
            mimeType: "text/plain",
          },
        ]),
  ];
}

export function capabilitiesContent(
  locale: DisplayLocale,
  capabilities: Record<string, unknown>,
): ContentBlock[] {
  const limits = recordField(capabilities, "sourceLimits");
  const zipEntries = nullableNumber(limits.maxZipEntries);
  const extractedBytes = nullableNumber(limits.maxExtractedBytes);
  return textContent([
    mcpText(locale, "rendererCapabilities"),
    JSON.stringify({ connection: capabilities.connection }),
    `ZIP attachment import configured: ${String(capabilities.attachmentImport === true)}.`,
    `MCP server: ${stringField(capabilities, "serverVersion")}; tool contract: ${numberField(capabilities, "contractVersion")}; guide: ${stringField(capabilities, "guideVersion")}.`,
    `Runtime digest: ${nullableString(capabilities.runtimeDigest) ?? "unknown"}; engine verification: ${stringField(capabilities, "engineVerification")}.`,
    `Inline TeX: ${numberField(limits, "inlineBytes")} UTF-8 bytes. Inline artifact: ${numberField(capabilities, "maxInlineArtifactBytes")} bytes.`,
    mcpText(locale, "rendererVersionValue", {
      value: safeValue(stringField(capabilities, "rendererVersion")),
    }),
    mcpText(locale, "texLiveValue", {
      value: safeValue(stringField(capabilities, "texliveVersion")),
    }),
    `Engines: ${stringArray(capabilities.engines)
      .map((value) => safeValue(value))
      .join(", ")}`,
    `Outputs: ${stringArray(capabilities.outputs)
      .map((value) => safeValue(value))
      .join(", ")}`,
    mcpText(locale, "shellEscapeValue", {
      value: String(capabilities.shellEscape === true),
    }),
    mcpText(locale, "networkAccessValue", {
      value: String(capabilities.networkAccess === true),
    }),
    mcpText(locale, "maxCompileSecondsValue", {
      value: numberField(capabilities, "maxCompileSeconds"),
    }),
    mcpText(locale, "maxPdfPagesValue", {
      value: numberField(capabilities, "maxPdfPages"),
    }),
    mcpText(locale, "directSourceBytesValue", {
      value: numberField(limits, "directBytes"),
    }),
    mcpText(locale, "directSourceFilesValue", {
      value: numberField(limits, "directFiles"),
    }),
    mcpText(locale, "directSourceFileBytesValue", {
      value: numberField(limits, "directFileBytes"),
    }),
    mcpText(locale, "uploadSourceBytesValue", {
      value: numberField(limits, "uploadBytes"),
    }),
    ...(zipEntries === null || extractedBytes === null
      ? []
      : [
          `ZIP limits allow up to ${zipEntries} entries and ${extractedBytes} extracted bytes.`,
        ]),
    mcpText(locale, "maxSourceFilesValue", {
      value: numberField(limits, "files"),
    }),
    mcpText(locale, "maxFileBytesValue", {
      value: numberField(limits, "fileBytes"),
    }),
    mcpText(locale, "maxChunkBytesValue", {
      value: numberField(limits, "chunkBytes"),
    }),
  ]);
}

export function availabilityContent(
  label: string,
  values: unknown[],
): ContentBlock[] {
  const checks = values.map(asRecord);
  return textContent([
    `${label} availability.`,
    ...checks
      .slice(0, MODEL_LIST_LIMIT)
      .map(
        (check) =>
          `- name (untrusted data): ${quoted(stringField(check, "name"))}; available: ${String(check.available === true)}`,
      ),
  ]);
}

export function searchContent(
  locale: DisplayLocale,
  label: string,
  search: Record<string, unknown>,
): ContentBlock[] {
  const matches = stringArray(search.matches),
    cursor = nullableString(search.nextCursor);
  return textContent([
    mcpText(locale, "valueSearchResults", { value: label }),
    mcpText(locale, "queryUntrustedDataValue", {
      value: quoted(stringField(search, "query")),
    }),
    `Matches: ${matches.length}`,
    ...quotedList(matches, MODEL_LIST_LIMIT),
    mcpText(locale, "nextCursorValue", { value: cursor ?? "none" }),
  ]);
}

function artifactResourceLinks(
  artifacts: Record<string, unknown>[],
): ContentBlock[] {
  return artifacts.slice(0, 20).map((artifact) => ({
    type: "resource_link" as const,
    name: safeValue(stringField(artifact, "filename")),
    title: safeValue(stringField(artifact, "filename")),
    uri: stringField(artifact, "resourceUri"),
    mimeType: safeValue(stringField(artifact, "mimeType")),
  }));
}

export function textContent(
  lines: string[],
  limit = MODEL_TEXT_LIMIT,
): ContentBlock[] {
  return [{ type: "text" as const, text: boundedText(lines, limit) }];
}

export function boundedText(lines: string[], limit = MODEL_TEXT_LIMIT): string {
  const joined = lines.join("\n");
  if (joined.length <= limit) return joined;
  return `${joined.slice(0, Math.max(0, limit - 20))}\n[content truncated]`;
}

export function safeValue(value: string, limit = MODEL_ITEM_LIMIT): string {
  const sanitized = sanitizeControls(value, false).replace(/\s+/g, " ").trim();
  return sanitized.length <= limit
    ? sanitized
    : `${sanitized.slice(0, Math.max(0, limit - 1))}…`;
}

export function quoted(value: string): string {
  return JSON.stringify(safeValue(value));
}

function quotedList(values: string[], limit: number): string[] {
  return [
    ...values.slice(0, limit).map((value) => `- ${quoted(value)}`),
    ...(values.length > limit ? [`- … ${values.length - limit} more`] : []),
  ];
}

function logExcerpt(value: unknown): string {
  if (typeof value !== "string") return "";
  const sanitized = sanitizeControls(value.replace(/\r\n?/g, "\n"), true);
  return sanitized.length <= 8_000
    ? sanitized
    : `${sanitized.slice(0, 7_980)}\n[log excerpt truncated]`;
}

export function sanitizeControls(
  value: string,
  preserveLayout: boolean,
): string {
  let output = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0,
      control = code <= 31 || (code >= 127 && code <= 159);
    if (!control) output += character;
    else if (preserveLayout && (character === "\n" || character === "\t"))
      output += character;
    else output += " ";
  }
  return output;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

export function recordField(
  value: Record<string, unknown>,
  field: string,
): Record<string, unknown> {
  return asRecord(value[field]);
}

export function stringField(
  value: Record<string, unknown>,
  field: string,
): string {
  return typeof value[field] === "string" ? value[field] : "unknown";
}

export function numberField(
  value: Record<string, unknown>,
  field: string,
): number {
  return typeof value[field] === "number" ? value[field] : 0;
}

export function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function nullableNumber(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

export function arrayField(
  value: Record<string, unknown>,
  field: string,
): unknown[] {
  return Array.isArray(value[field]) ? value[field] : [];
}

export function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function numberArray(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((item): item is number => typeof item === "number")
    : [];
}

export function recordArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}
