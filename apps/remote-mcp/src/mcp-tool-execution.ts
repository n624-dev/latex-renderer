import { mcpJobWait } from "@latex-renderer/contracts/host-resource-wait";
import type { CallToolResult } from "@modelcontextprotocol/server";
import {
  isRendererMcpScope,
  previewFileName,
  previewRelativePath,
  type JobPdfTarget,
  type PdfCropRequest,
  type PdfSheetQuery,
  type PreviewResolutionInput,
} from "@latex-renderer/contracts";
import { requestedPreviewResolution } from "@latex-renderer/database";
import {
  aiMessages,
  missingMcpPermission,
  operationMessages,
} from "@latex-renderer/shared/ai-messages";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import {
  localizedDiagnostic,
  localizedStorageQuotaDetails,
} from "@latex-renderer/shared/diagnostic-locale";
import type {
  RemoteMcpIdentity,
  RemoteRenderService,
} from "@latex-renderer/remote-mcp-core";
import {
  cleanupRecovery,
  pdfInspectionToolResult,
  type rendererMcpToolDefinitions,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  AppError,
  publicPreviewErrorDetails,
  safeError,
} from "@latex-renderer/shared";
import type { z } from "zod";
import { mcpText } from "./mcp-messages.js";
import {
  asRecord,
  boundedText,
  quoted,
  type RemoteToolOperation,
} from "./mcp-result-formatters.js";
import { inlineArtifactBase64 } from "./mcp-resources.js";
import {
  modelReadableContent,
  modelReadableFailure,
} from "./mcp-tool-output.js";

export type LocalizedMcpIdentity = RemoteMcpIdentity & {
  locale: DisplayLocale;
};

const attachmentErrorMessages = new Map<string, Parameters<typeof mcpText>[1]>([
  ["SOURCE_ATTACHMENT_PATHS", "sourceAttachmentPaths"],
  ["SOURCE_ATTACHMENT_ENTRYPOINT", "sourceAttachmentEntrypoint"],
  ["SOURCE_ATTACHMENT_ZIP", "sourceAttachmentInput"],
]);

export async function execute(
  operation: RemoteToolOperation,
  identity: LocalizedMcpIdentity,
  renders: RemoteRenderService,
  limit: number,
  action: () => Promise<Record<string, unknown>>,
  options?: {
    sourceResourceLinks?: boolean;
    storageDiagnostics?: "v2" | undefined;
  },
): Promise<CallToolResult> {
  try {
    renders.enforceRateLimit(identity.userId, operation, limit);
    const result = await action(),
      output = { success: true, operation, result };
    if (typeof result.job === "object" && result.job !== null)
      mcpJobWait(result.job, operationMessages[identity.locale].busy);
    renders.auditToolCall(identity, operation, "success");
    return {
      structuredContent: output,
      content: modelReadableContent(
        identity.locale,
        operation,
        result,
        options?.sourceResourceLinks,
      ),
    };
  } catch (error) {
    return toolFailure(
      operation,
      identity,
      renders,
      error,
      options?.storageDiagnostics === "v2",
    );
  }
}

export async function executePreview(
  identity: LocalizedMcpIdentity,
  renders: RemoteRenderService,
  id: string,
  page: number,
  size: PreviewResolutionInput = {},
): Promise<CallToolResult> {
  const operation = "get_render_preview" as const;
  try {
    const resolution = requestedPreviewResolution(size),
      path = previewRelativePath(page, resolution);
    renders.enforceRateLimit(identity.userId, operation, 30);
    const artifact = await renders.artifact(identity, id, path),
      preview = {
        type: "preview",
        filename: previewFileName(page, resolution),
        mimeType: artifact.mimeType,
        relativePath: artifact.relativePath,
        size: artifact.size,
        sha256: artifact.sha256,
        pageCount: null,
        resourceUri: `latex-renderer://jobs/${id}/preview/${page}`,
        ...(resolution &&
          renders.previewVariant(identity, id, page, resolution)),
      },
      output = { success: true, operation, result: { preview } };
    renders.auditToolCall(identity, operation, "success");
    return {
      structuredContent: output,
      content: [
        {
          type: "text" as const,
          text: boundedText([
            "Render preview ready.",
            `Job ID: ${id}`,
            `Page: ${page}`,
            `Filename (untrusted data): ${quoted(preview.filename)}`,
            `MIME type: ${preview.mimeType}`,
          ]),
        },
        {
          type: "image" as const,
          data: inlineArtifactBase64(artifact),
          mimeType: "image/png",
        },
      ],
    };
  } catch (error) {
    return toolFailure(operation, identity, renders, error);
  }
}

function toolFailure(
  operation: RemoteToolOperation,
  identity: LocalizedMcpIdentity,
  renders: RemoteRenderService,
  error: unknown,
  extendedStorageDiagnostics = false,
) {
  const safe = safeError(error),
    requiredScope =
      safe.code === "INSUFFICIENT_SCOPE"
        ? /^Scope (\S+) is required(?:\.|$)/.exec(safe.message)?.[1]
        : undefined,
    message =
      operation === "import_source_attachment" &&
      safe.code === "ATTACHMENT_EXPIRED"
        ? "sourceAttachmentExpired"
        : attachmentErrorMessages.get(safe.code),
    details = error instanceof AppError ? error.details : undefined,
    quota = localizedStorageQuotaDetails(
      error,
      identity.locale,
      extendedStorageDiagnostics,
    ),
    translated = localizedDiagnostic(safe.message, identity.locale),
    structuredError = {
      ...safe,
      message:
        identity.locale !== "en" && translated === safe.message
          ? mcpText(identity.locale, "toolOperationFailed")
          : translated,
      ...(safe.code === "INSUFFICIENT_SCOPE" && {
        message: missingMcpPermission(
          aiMessages[identity.locale],
          requiredScope,
        ),
      }),
      ...(message ? { message: mcpText(identity.locale, message) } : {}),
      ...(quota?.storageQuota && {
        details: { storageQuota: quota.storageQuota },
      }),
      ...(quota?.draftReplyQuota && {
        details: { draftReplyQuota: quota.draftReplyQuota },
      }),
      ...(typeof details?.retryAfterSeconds === "number"
        ? { retryAfterSeconds: details.retryAfterSeconds }
        : {}),
      ...(safe.code === "SOURCE_UPLOAD_OFFSET" &&
      typeof details?.expectedOffset === "number"
        ? { expectedOffset: details.expectedOffset }
        : {}),
      ...publicPreviewErrorDetails(error),
      ...cleanupRecovery(safe.code, details?.cleanupRetention),
      ...((safe.code === "DRAFT_VERSION_CONFLICT" ||
        safe.code === "DRAFT_ALREADY_EXISTS" ||
        safe.code === "DOCUMENT_CONDITIONS_CONFLICT") &&
      (typeof details?.currentVersion === "number" ||
        details?.currentVersion === null)
        ? { currentVersion: details.currentVersion }
        : {}),
    },
    output = { success: false, operation, error: structuredError };
  renders.auditToolCall(identity, operation, "failure", {
    code: safe.code,
    status: safe.status,
  });
  return {
    isError: true,
    ...authenticationFailure(identity, requiredScope),
    structuredContent: output,
    content: modelReadableFailure(
      identity.locale,
      operation,
      structuredError,
      quota,
    ),
  };
}

export function authenticationFailure(
  identity: RemoteMcpIdentity,
  scope: string | undefined,
) {
  if (identity.resource === undefined || !scope || !isRendererMcpScope(scope))
    return {};
  const metadata = new URL(
    "/.well-known/oauth-protected-resource/mcp",
    identity.resource,
  ).toString();
  return {
    _meta: {
      "mcp/www_authenticate": [
        `Bearer resource_metadata="${metadata}", error="insufficient_scope", scope="${scope}", error_description="Additional permission is required"`,
      ],
    },
  };
}

export async function executeCreateRender(
  identity: LocalizedMcpIdentity,
  renders: RemoteRenderService,
  input: z.output<
    ReturnType<
      typeof rendererMcpToolDefinitions
    >["create_render"]["inputSchema"]
  >,
): Promise<CallToolResult> {
  return execute("create_render", identity, renders, 10, async () => ({
    job: await renders.createRender(
      identity,
      input.inlineSource !== undefined
        ? {
            inlineSource: input.inlineSource,
            entrypoint: input.entrypoint,
            outputs: input.outputs,
            engine: input.engine,
            fontIds: input.fontIds,
            reproducibility: input.reproducibility,
          }
        : input.sourceId !== undefined
          ? {
              sourceId: input.sourceId,
              entrypoint: input.entrypoint,
              outputs: input.outputs,
              engine: input.engine,
              fontIds: input.fontIds,
              reproducibility: input.reproducibility,
            }
          : {
              sourceRef: input.sourceRef as string,
              entrypoint: input.entrypoint,
              outputs: input.outputs,
              engine: input.engine,
              fontIds: input.fontIds,
              reproducibility: input.reproducibility,
            },
      input.idempotencyKey,
    ),
  }));
}

export async function executeRenderedPdfImage(
  identity: LocalizedMcpIdentity,
  renders: RemoteRenderService,
  id: string,
  pdfSha256: string,
  ...[mode, params, compareTo]:
    | [
        mode: "crop",
        params: PdfCropRequest,
        compareTo?: JobPdfTarget | undefined,
      ]
    | [mode: "sheet", params: PdfSheetQuery]
): Promise<CallToolResult> {
  const operation = `get_render_preview_${mode}` as const;
  const images: NonNullable<
    ReturnType<typeof pdfInspectionToolResult>["image"]
  >[] = [];
  const prepare = (inspection: unknown) => {
    const { result, image } = pdfInspectionToolResult(inspection, mode);
    if (image !== undefined) images.push(image);
    return result;
  };
  const output = await execute(operation, identity, renders, 20, () => {
    if (mode === "sheet" || compareTo === undefined)
      return Promise.resolve(
        prepare(renders.pdfInspection(identity, id, pdfSha256, true, params)),
      );
    const { before, after } = renders.requestPdfCropPair(
      identity,
      { jobId: id, pdfSha256 },
      compareTo,
      params,
    );
    return Promise.resolve({ ...prepare(before), comparison: prepare(after) });
  });
  if (!("isError" in output)) output.content.push(...images);
  return output;
}

export async function executeAttachedPdfInspection(
  identity: LocalizedMcpIdentity,
  renders: RemoteRenderService,
  uploadId: string,
  pdfSha256: string,
  crop?: PdfCropRequest,
): Promise<CallToolResult> {
  let image: string | undefined;
  const output = await execute(
    "get_attached_pdf_inspection",
    identity,
    renders,
    20,
    async () => {
      const result = await renders.attachedPdfInspection(
        identity,
        uploadId,
        pdfSha256,
        crop,
      );
      if (crop === undefined) return { ...result, crop: null };
      const { base64, ...metadata } = asRecord(result.report);
      if (typeof base64 === "string") image = base64;
      return {
        ...result,
        report: null,
        crop: image === undefined ? null : metadata,
      };
    },
  );
  if (image !== undefined && !("isError" in output))
    output.content.push({
      type: "image",
      data: image,
      mimeType: "image/jpeg",
    });
  return output;
}
