import {
  ProtocolError,
  ProtocolErrorCode,
  ResourceTemplate,
  type McpServer,
} from "@modelcontextprotocol/server";
import {
  REMOTE_MCP_MAX_INLINE_ARTIFACT_BYTES,
  type RemoteRenderService,
} from "@latex-renderer/remote-mcp-core";
import {
  parsePreviewVariantPath,
  rendererMcpResourceUris,
  sourceDownloadTargetSchema,
  staleExportDescriptor,
} from "@latex-renderer/contracts";
import type { rendererMcpResourceDefinitions } from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  AppError,
  publicPreviewErrorDetails,
  safeError,
  sha256Hex,
} from "@latex-renderer/shared";
import {
  localizedDiagnostic,
  localizedStorageQuotaDetails,
} from "@latex-renderer/shared/diagnostic-locale";
import { operationMessages } from "@latex-renderer/shared/ai-messages";
import { getAuthoringGuide } from "./authoring-guide.js";
import { sanitizeControls } from "./mcp-result-formatters.js";
import type { LocalizedMcpIdentity } from "./mcp-tool-execution.js";

export function registerGuideResource(
  server: McpServer,
  resourceDefinitions: ReturnType<typeof rendererMcpResourceDefinitions>,
): void {
  server.registerResource(
    "remote-mcp-guide",
    rendererMcpResourceUris["remote-mcp-guide"],
    resourceDefinitions["remote-mcp-guide"],
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: (await getAuthoringGuide("remote")).body,
        },
      ],
    }),
  );
}

const MAX_INLINE_RESOURCE_BASE64_BYTES = Math.ceil(
  4 * Math.ceil(REMOTE_MCP_MAX_INLINE_ARTIFACT_BYTES / 3),
);

function resourceError(
  identity: LocalizedMcpIdentity,
  english: string,
  field?: string,
) {
  if (identity.locale === "en") return english;
  const message = localizedDiagnostic(
    "This resource is invalid or unavailable.",
    identity.locale,
  );
  return field ? field + " — " + message : message;
}

export function registerSourceResources(
  server: McpServer,
  renders: RemoteRenderService,
  identity: LocalizedMcpIdentity,
  definitions: ReturnType<typeof rendererMcpResourceDefinitions>,
): void {
  for (const name of ["source-archive", "source-file"] as const) {
    server.registerResource(
      name,
      new ResourceTemplate(rendererMcpResourceUris[name], { list: undefined }),
      definitions["source-download"],
      async (uri, variables, { mcpReq: { signal } }) => {
        const paths = uri.searchParams.getAll("path");
        const target = sourceDownloadTargetSchema.safeParse({
          sourceId: resourceVariable(variables.sourceId),
          path: paths[0],
        });
        const sha256 = resourceVariable(variables.sha256);
        if (
          !target.success ||
          !/^[a-f0-9]{64}$/.test(sha256) ||
          paths.length !== (name === "source-file" ? 1 : 0) ||
          uri.hash ||
          uri.username ||
          uri.password ||
          uri.port
        )
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            resourceError(identity, "Invalid Source resource URI", "uri"),
          );
        const operation = "read_source_resource";
        try {
          renders.enforceRateLimit(identity.userId, operation, 60);
          const result = binaryResource(
            uri,
            await renders.sourceResource(identity, target.data, sha256, signal),
          );
          renders.auditToolCall(identity, operation, "success", {
            sourceId: target.data.sourceId,
          });
          return result;
        } catch (error) {
          const { code, status } = safeError(error);
          renders.auditToolCall(identity, operation, "failure", {
            sourceId: target.data.sourceId,
            code,
            status,
          });
          throw new ProtocolError(
            status < 500
              ? ProtocolErrorCode.InvalidParams
              : ProtocolErrorCode.InternalError,
            code === "ARTIFACT_TOO_LARGE"
              ? identity.locale === "en"
                ? "Use the protected Source download link"
                : localizedDiagnostic(
                    "Use the protected download link.",
                    identity.locale,
                  )
              : resourceError(
                  identity,
                  "Source resource unavailable",
                  "sourceId",
                ),
            { code },
          );
        }
      },
    );
  }
}

export function registerJobResources(
  server: McpServer,
  renders: RemoteRenderService,
  identity: LocalizedMcpIdentity,
  definitions: ReturnType<typeof rendererMcpResourceDefinitions>,
): void {
  server.registerResource(
    "job-archive",
    new ResourceTemplate(rendererMcpResourceUris["job-archive"], {
      list: undefined,
    }),
    { mimeType: "application/zip" },
    async (uri, variables, { mcpReq: { signal } }) => {
      const id = resourceJobId(identity, variables.jobId);
      const digest = resourceVariable(variables.sha256);
      if (!/^[a-f0-9]{64}$/.test(digest) || uri.search || uri.hash)
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          resourceError(identity, "Invalid Job archive", "jobId"),
        );
      const operation = "read_job_archive";
      try {
        renders.enforceRateLimit(identity.userId, operation, 60);
        const result = binaryResource(
          uri,
          await renders.jobArchiveResource(identity, id, digest, signal),
        );
        renders.auditToolCall(identity, operation, "success", {
          jobId: id,
        });
        return result;
      } catch (error) {
        const { code, status } = safeError(error);
        renders.auditToolCall(identity, operation, "failure", {
          jobId: id,
          code,
          status,
        });
        throw new ProtocolError(
          status < 500
            ? ProtocolErrorCode.InvalidParams
            : ProtocolErrorCode.InternalError,
          code,
          { code },
        );
      }
    },
  );
  server.registerResource(
    "rendered-pdf",
    new ResourceTemplate(rendererMcpResourceUris["rendered-pdf"], {
      list: undefined,
    }),
    definitions["rendered-pdf"],
    async (uri, variables) =>
      binaryResource(
        uri,
        await readResourceArtifact(
          renders,
          identity,
          resourceJobId(identity, variables.jobId),
          "result.pdf",
        ),
      ),
  );
  for (const name of ["render-manifest", "saved-revision-manifest"] as const) {
    server.registerResource(
      name,
      new ResourceTemplate(rendererMcpResourceUris[name], { list: undefined }),
      definitions["render-manifest"],
      async (uri, variables) => {
        const id = resourceJobId(identity, variables.jobId);
        const sha256 = resourceVariable(variables.pdfSha256);
        if (!/^[a-f0-9]{64}$/.test(sha256))
          throw new AppError(
            "PDF_CHECKSUM_INVALID",
            resourceError(identity, "The PDF digest is invalid", "pdfSha256"),
            400,
          );
        renders.enforceRateLimit(
          identity.userId,
          "read_render_manifest_resource",
          60,
        );
        const manifestSha256 =
          name === "saved-revision-manifest"
            ? resourceVariable(variables.manifestSha256)
            : undefined;
        if (
          manifestSha256 !== undefined &&
          !/^[a-f0-9]{64}$/.test(manifestSha256)
        )
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            resourceError(
              identity,
              "The manifest digest is invalid",
              "manifestSha256",
            ),
          );
        // Return the bytes that the export bundle stores and its digest covers.
        const manifest = await renders.renderManifest(identity, id, {
          includeFonts: false,
        });
        const text = JSON.stringify(manifest);
        if (
          manifestSha256 !== undefined &&
          (manifest.pdfSha256 !== sha256 || sha256Hex(text) !== manifestSha256)
        )
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            identity.locale === "en"
              ? staleExportDescriptor.message
              : localizedDiagnostic(
                  "The files changed or expired. Request a new link with {tool}.",
                  identity.locale,
                ).replace("{tool}", "get_project_revision_downloads"),
            { code: staleExportDescriptor.code },
          );
        if (manifest.pdfSha256 !== sha256)
          throw new AppError(
            "PDF_CHECKSUM_MISMATCH",
            resourceError(
              identity,
              "The requested PDF is unavailable or has changed",
              "pdfSha256",
            ),
            409,
          );
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text,
            },
          ],
        };
      },
    );
  }
  server.registerResource(
    "compile-log",
    new ResourceTemplate(rendererMcpResourceUris["compile-log"], {
      list: undefined,
    }),
    definitions["compile-log"],
    async (uri, variables) => {
      const artifact = await readResourceArtifact(
        renders,
        identity,
        resourceJobId(identity, variables.jobId),
        "compile.log",
      );
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: sanitizeControls(
              artifact.bytes.toString("utf8").replace(/\r\n?/g, "\n"),
              true,
            ),
          },
        ],
      };
    },
  );
  server.registerResource(
    "render-preview",
    new ResourceTemplate(rendererMcpResourceUris["render-preview"], {
      list: undefined,
    }),
    definitions["render-preview"],
    async (uri, variables) => {
      const page = Number(resourceVariable(variables.page));
      if (!Number.isInteger(page) || page < 1 || page > 100)
        throw new AppError(
          "INVALID_PREVIEW",
          resourceError(identity, "Preview page is invalid", "page"),
          400,
        );
      return binaryResource(
        uri,
        await readResourceArtifact(
          renders,
          identity,
          resourceJobId(identity, variables.jobId),
          `previews/page-${page}.png`,
        ),
      );
    },
  );
  server.registerResource(
    "render-metadata-artifact",
    new ResourceTemplate(rendererMcpResourceUris["render-metadata-artifact"], {
      list: undefined,
    }),
    definitions["render-metadata-artifact"],
    async (uri, variables) => {
      const name = decodeURIComponent(resourceVariable(variables.name));
      const json =
          name === "errors.json" ||
          name === "dependencies.json" ||
          name === "svg/errors.json" ||
          name === "svg/dependencies.json" ||
          name === "svg/manifest.json",
        log = name === "svg/compile.log",
        svg = /^svg\/objects\/(?:math|tikz)-[0-9]{6}\.svg$/.test(name);
      const preview = parsePreviewVariantPath(name) !== undefined;
      if (!json && !svg && !log && !preview)
        throw new AppError(
          "ARTIFACT_NOT_FOUND",
          resourceError(identity, "Artifact does not exist", "name"),
          404,
        );
      const artifact = await readResourceArtifact(
        renders,
        identity,
        resourceJobId(identity, variables.jobId),
        name,
      );
      if (svg || preview) return binaryResource(uri, artifact);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: artifact.mimeType,
            text: log
              ? sanitizeControls(
                  artifact.bytes.toString("utf8").replace(/\r\n?/g, "\n"),
                  true,
                )
              : artifact.bytes.toString("utf8"),
          },
        ],
      };
    },
  );
}

async function readResourceArtifact(
  renders: RemoteRenderService,
  identity: LocalizedMcpIdentity,
  jobIdValue: string,
  relativePath: string,
) {
  const operation = "read_render_resource";
  try {
    renders.enforceRateLimit(identity.userId, operation, 60);
    const artifact = await renders.artifact(identity, jobIdValue, relativePath);
    assertInlineArtifact(artifact);
    renders.auditToolCall(identity, operation, "success", {
      jobId: jobIdValue,
      relativePath,
    });
    return artifact;
  } catch (error) {
    const safe = safeError(error);
    renders.auditToolCall(identity, operation, "failure", {
      jobId: jobIdValue,
      relativePath,
      code: safe.code,
      status: safe.status,
    });
    if (
      error instanceof AppError &&
      safe.code === "PREVIEW_PENDING" &&
      safe.message === operationMessages.en.busy
    )
      throw new ProtocolError(
        ProtocolErrorCode.InternalError,
        operationMessages[identity.locale].busy,
        {
          code: safe.code,
          retryAfterSeconds: error.details?.retryAfterSeconds,
        },
      );
    const quota = localizedStorageQuotaDetails(error, identity.locale);
    if (quota)
      throw new ProtocolError(
        ProtocolErrorCode.InternalError,
        [
          localizedDiagnostic(safe.message, identity.locale),
          quota.storageUsage,
          quota.storageGuidance,
        ]
          .filter(Boolean)
          .join("\n"),
        { code: safe.code, ...publicPreviewErrorDetails(error) },
      );
    if (identity.locale !== "en" && error instanceof AppError)
      throw new AppError(
        error.code,
        error.code === "ARTIFACT_TOO_LARGE"
          ? localizedDiagnostic(
              "Use the protected download link.",
              identity.locale,
            )
          : resourceError(identity, safe.message),
        error.status,
        error.details,
      );
    throw error;
  }
}

function binaryResource(
  uri: URL,
  artifact: { mimeType: string; size: number; bytes: Buffer },
) {
  return {
    contents: [
      {
        uri: uri.href,
        mimeType: artifact.mimeType,
        blob: inlineArtifactBase64(artifact),
      },
    ],
  };
}

function assertInlineArtifact(artifact: { size: number; bytes: Buffer }): void {
  if (
    !Number.isSafeInteger(artifact.size) ||
    artifact.size < 0 ||
    artifact.size > REMOTE_MCP_MAX_INLINE_ARTIFACT_BYTES
  )
    throw new AppError(
      "ARTIFACT_TOO_LARGE",
      "Artifact exceeds the MCP inline resource limit; use the protected Web result instead",
      413,
    );
  if (artifact.bytes.byteLength !== artifact.size)
    throw new AppError(
      "ARTIFACT_UNAVAILABLE",
      "Artifact bytes do not match the recorded size",
      503,
    );
}

export function inlineArtifactBase64(artifact: {
  size: number;
  bytes: Buffer;
}): string {
  assertInlineArtifact(artifact);
  const encoded = artifact.bytes.toString("base64");
  if (encoded.length > MAX_INLINE_RESOURCE_BASE64_BYTES)
    throw new AppError(
      "ARTIFACT_TOO_LARGE",
      "Encoded artifact exceeds the MCP inline resource limit; use the protected Web result instead",
      413,
    );
  return encoded;
}

function resourceVariable(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function resourceJobId(
  identity: LocalizedMcpIdentity,
  value: string | string[] | undefined,
): string {
  const id = resourceVariable(value);
  if (!/^job_[a-f0-9]{32}$/.test(id))
    throw new AppError(
      "INVALID_JOB_ID",
      resourceError(identity, "Job ID is invalid", "jobId"),
      400,
    );
  return id;
}
