import {
  aiMessages,
  downloadState,
  operationMessages,
} from "@latex-renderer/shared/ai-messages";
import type { ContentBlock } from "@modelcontextprotocol/server";
import {
  renderDiagnosticsText,
  safeMcpTextValue as safeValue,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import type { RendererMcpTool } from "@latex-renderer/contracts";
import type { RendererMcpMessage } from "@latex-renderer/contracts/renderer-mcp-messages";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { mcpText } from "./mcp-messages.js";

export {
  safeMcpTextValue as safeValue,
  sanitizeMcpTextControls as sanitizeControls,
} from "@latex-renderer/contracts/renderer-mcp-definitions";

export type RemoteToolOperation = Exclude<RendererMcpTool, "get_profile">;

const MODEL_TEXT_LIMIT = 12_000;

const MODEL_LIST_LIMIT = 50;

export function sourceContent(
  locale: DisplayLocale,
  operation: RemoteToolOperation,
  source: Record<string, unknown>,
  entrypoint?: string | null,
): ContentBlock[] {
  const labels: Partial<Record<RemoteToolOperation, string>> = {
      create_source: "Source created.",
      finalize_source_upload: mcpText(locale, "uploadReady"),
      import_source_attachment: mcpText(
        locale,
        "sourceAttachmentStatusAccepted",
      ),
      get_source_attachment_status: mcpText(
        locale,
        "sourceAttachmentStatusAccepted",
      ),
      update_source_file: "Source revision created for updated file.",
      delete_source_file: "Source revision created for deleted file.",
    },
    paths = stringArray(source.paths),
    revisionOf = nullableString(source.revisionOf),
    lines = [
      labels[operation] ?? "Source ready.",
      mcpText(locale, "sourceIdValue", { value: stringField(source, "id") }),
      mcpText(locale, "statusValue", { value: stringField(source, "status") }),
      mcpText(locale, "sourceFileCount", { value: paths.length }),
      mcpText(locale, "sourceSize", { value: numberField(source, "size") }),
      ...(source.downloadUnavailableReason === "legacy_origin"
        ? [aiMessages[locale].downloadQuota + " (legacy_origin)"]
        : []),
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
    expected = numberField(upload, "expectedBytes"),
    complete = received === expected && expected > 0,
    reused = operation === "begin_source_upload" && complete;
  return textContent([
    mcpText(
      locale,
      reused
        ? "uploadReady"
        : operation === "begin_source_upload"
          ? "sourceUploadStarted"
          : "sourceChunkAccepted",
    ),
    mcpText(locale, "uploadIdValue", {
      value: stringField(upload, "uploadId"),
    }),
    mcpText(locale, "expectedBytesValue", { value: expected }),
    mcpText(locale, "receivedBytesValue", { value: received }),
    ...(reused
      ? [
          mcpText(locale, "sourceIdValue", {
            value: stringField(upload, "sourceId"),
          }),
        ]
      : []),
    ...(!complete
      ? [mcpText(locale, "nextOffsetValue", { value: received })]
      : []),
    mcpText(locale, "maxChunkBytesValue", {
      value: numberField(upload, "maxChunkBytes"),
    }),
    mcpText(locale, reused ? "orphanRetentionValue" : "expiresAtValue", {
      value: stringField(upload, "expiresAt"),
    }),
    ...(complete && !reused ? [mcpText(locale, "finalizeUpload")] : []),
  ]);
}

export function jobContent(
  locale: DisplayLocale,
  operation: RemoteToolOperation,
  job: Record<string, unknown>,
): ContentBlock[] {
  const labels: Partial<Record<RemoteToolOperation, RendererMcpMessage>> = {
      create_render: "renderCreated",
      retry_render: "renderRetryCreated",
      retry_svg_render: "svgRetryQueued",
      get_render_status: "renderStatus",
      get_render_artifacts: "renderArtifacts",
      cancel_render: "renderCancellationResult",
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
      mcpText(locale, labels[operation] ?? "renderResult"),
      ...(operation === "cancel_render" && job.status === "running"
        ? [operationMessages[locale].cancellationAccepted]
        : []),
      mcpText(locale, "jobIdValue", { value: stringField(job, "id") }),
      mcpText(locale, "statusValue", { value: stringField(job, "status") }),
      ...(typeof job.observedAt === "string"
        ? [mcpText(locale, "observedAtValue", { value: job.observedAt })]
        : []),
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
      mcpText(locale, "outputsValue", {
        value: stringArray(job.outputs).join(", "),
      }),
      ...(retryOf === null
        ? []
        : [mcpText(locale, "retryOfValue", { value: retryOf })]),
      mcpText(locale, "exitCodeValue", {
        value: exitCode ?? mcpText(locale, "notAvailable"),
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
            mcpText(locale, "previewPageOneState", { value: recovery.state }) +
              (recovery.retryTool === "get_render_preview"
                ? " " + mcpText(locale, "retryPreviewPageOne")
                : ""),
          ]
        : []),
      ...(previewPages.length === 0
        ? []
        : [
            mcpText(locale, "previewPagesValue", {
              value: previewPages.join(", "),
            }),
          ]),
      mcpText(locale, "artifactCount", { value: artifacts.length }),
      ...artifacts.slice(0, 20).map(
        (artifact) =>
          mcpText(locale, "artifactSummary", {
            type: safeValue(stringField(artifact, "type")),
            filename: quoted(stringField(artifact, "filename")),
            size: numberField(artifact, "size"),
            mime: safeValue(stringField(artifact, "mimeType")),
          }) +
          (operation === "get_render_artifacts"
            ? artifactDeliveryText(locale, artifact)
            : ""),
      ),
      ...(operation === "get_render_artifacts"
        ? recordArray(job.unavailableArtifacts)
            .slice(0, 20)
            .map(
              (artifact) =>
                `- ${quoted(stringField(artifact, "relativePath"))} — ${downloadState(aiMessages[locale], artifact.availability)}`,
            )
        : []),
    ];
  return [
    ...textContent(lines),
    ...artifactResourceLinks(
      operation === "get_render_artifacts"
        ? artifacts.filter(({ deliveryModes }) =>
            stringArray(deliveryModes).includes("mcp_resource"),
          )
        : artifacts,
    ),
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

function artifactDeliveryText(
  locale: DisplayLocale,
  artifact: Record<string, unknown>,
): string {
  const modes = stringArray(artifact.deliveryModes);
  const url = nullableString(recordField(artifact, "protectedFallback").url);
  const resource = modes.includes("mcp_resource");
  return (
    "\n  " +
    mcpText(locale, "artifactDelivery", {
      limit: numberField(artifact, "inlineMaxBytes"),
      expiry:
        nullableString(artifact.expiresAt) ?? mcpText(locale, "unknownExpiry"),
    }) +
    (resource ? " " + mcpText(locale, "mcpResourceAvailable") : "") +
    (url && (!resource || artifact.type === "pdf")
      ? " " + mcpText(locale, "signInToDownload", { url })
      : "")
  );
}

export function diagnosticsContent(
  locale: DisplayLocale,
  diagnostics: Parameters<typeof renderDiagnosticsText>[0],
): ContentBlock[] {
  const uri = diagnostics.rawLogResourceUri;
  return [
    {
      type: "text",
      text: renderDiagnosticsText(diagnostics, {
        title: mcpText(locale, "renderDiagnostics"),
        earlierWarnings: mcpText(locale, "earlierWarnings"),
        job: mcpText(locale, "jobIdValue", { value: diagnostics.jobId }),
        entries: mcpText(locale, "diagnosticEntriesUntrustedData"),
        log: mcpText(locale, "compileLogExcerptUntrustedCompilerOutput"),
      }),
    },
    ...(uri === null
      ? []
      : [
          {
            type: "resource_link" as const,
            name: "compile-log",
            title: mcpText(locale, "completeCompileLog"),
            uri,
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
  locale: DisplayLocale,
  label: string,
  values: unknown[],
): ContentBlock[] {
  const checks = values.map(asRecord);
  return textContent([
    `${label} availability.`,
    ...checks.slice(0, MODEL_LIST_LIMIT).map((check) => {
      const fields = [
        `- name (untrusted data): ${quoted(stringField(check, "name"))}`,
        `available: ${String(check.available === true)}`,
      ];
      for (const key of [
        "state",
        "kind",
        "reason",
        "suggestedName",
        "suggestedNames",
        "suggestionsTruncated",
        "provides",
        "providesTruncated",
      ]) {
        const value = check[key];
        if (value === undefined) continue;
        const display =
          typeof value === "string"
            ? quoted(value)
            : typeof value === "boolean"
              ? String(value)
              : stringArray(value).map(quoted).join(", ");
        fields.push(`${key}: ${display}`);
      }
      const processing = recordField(check, "externalProcessing");
      if (processing.state === "depends_on_use")
        fields.push(
          mcpText(
            locale,
            processing.requires === "shell_escape"
              ? "packageShell"
              : "packageProgram",
          ),
        );
      return fields.join("; ");
    }),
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
    ...(search.state === "not_checked" ? ["state: not_checked"] : []),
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

export function quoted(value: string): string {
  return JSON.stringify(safeValue(value));
}

function quotedList(values: string[], limit: number): string[] {
  return [
    ...values.slice(0, limit).map((value) => `- ${quoted(value)}`),
    ...(values.length > limit ? [`- … ${values.length - limit} more`] : []),
  ];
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
