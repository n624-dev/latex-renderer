import { z } from "zod";
import { parsePreviewVariantPath } from "./preview-resolution.js";
import {
  rendererMcpScopes,
  sourceDownloadTargetSchema,
} from "./renderer-mcp.js";

export const rendererRelayVersion = 1;
export const rendererRelayOperationPath = "/mcp/relay/operation";
export const rendererRelayAcceptBeforeHeader = "Renderer-Relay-Accept-Before";
export const rendererRelayAcceptBudgetHeader =
  "Renderer-Relay-Accept-Budget-Ms";
export const rendererRelayMaintenanceHeader = "Renderer-Relay-Maintenance";
export const rendererRelayPublicIdentityPath = "/mcp/relay/identity";
export const rendererRelayRevokePath = "/mcp/relay/revoke";
export const rendererRelayAgentPaths = {
  control: "/agent/connect/control",
  files: "/agent/connect/files",
} as const;
export const rendererRelayAgentOperationPath = "/mcp/relay/local-operation";
export const rendererRelayAgentRevokePath = "/mcp/relay/local-revoke";
export const rendererRelayDownloadPath = "/mcp/relay/download";
export const rendererRelayAgentDownloadPath = "/mcp/relay/local-download";
export const rendererRelayDownloadTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("artifact"),
      jobId: z.string().regex(/^job_[a-f0-9]{32}$/),
      path: z.string().refine((path) => {
        if (
          path === "result.pdf" ||
          parsePreviewVariantPath(path) !== undefined
        )
          return true;
        const match = /^previews\/page-([0-9]{1,3})\.png$/.exec(path);
        const page = Number(match?.[1]);
        return page >= 1 && page <= 100;
      }),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  z
    .object({
      kind: z.literal("source"),
      projectId: z.string().regex(/^project_[a-f0-9]{32}$/),
      revisionId: z.string().regex(/^revision_[a-f0-9]{32}$/),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  z.strictObject({
    kind: z.literal("production"),
    jobId: z.string().regex(/^job_[a-f0-9]{32}$/),
    pdfSha256: z.string().regex(/^[a-f0-9]{64}$/),
    filename: z.enum(["production-manifest.json", "quality-report.json"]),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({
    kind: z.literal("job_archive"),
    jobId: z.string().regex(/^job_[a-f0-9]{32}$/),
    size: z.number().int().positive(),
    manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({
    kind: z.literal("one_off_source"),
    ...sourceDownloadTargetSchema.shape,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
]);
export const rendererRelayDownloadRequestSchema = z
  .object({
    version: z.literal(rendererRelayVersion),
    instanceId: z.string().regex(/^instance_[a-f0-9]{32}$/),
    grant: z.string().min(1).max(256),
    target: rendererRelayDownloadTargetSchema,
    offset: z.number().int().nonnegative(),
    limit: z
      .number()
      .int()
      .min(0)
      .max(512 * 1024),
    /** Chunks of one HTTP transfer share an ID, which holds one Source lease. */
    transfer: z
      .strictObject({ id: z.uuid(), close: z.literal(true).optional() })
      .optional(),
  })
  .strict()
  .refine(
    ({ target, transfer }) =>
      (target.kind === "one_off_source" || target.kind === "job_archive") ===
      (transfer !== undefined),
    "Only one-off downloads use a transfer ID",
  );
export const rendererRelayDownloadChunkSchema = z
  .object({
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    size: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    mimeType: z.enum([
      "application/pdf",
      "application/zip",
      "application/json",
      "application/octet-stream",
      "image/png",
    ]),
    data: z.string().max(699_052),
  })
  .strict();
export type RendererRelayDownloadTarget = z.infer<
  typeof rendererRelayDownloadTargetSchema
>;
export type RendererRelayDownloadRequest = z.infer<
  typeof rendererRelayDownloadRequestSchema
>;
export type RendererRelayDownloadChunk = z.infer<
  typeof rendererRelayDownloadChunkSchema
>;
export const rendererRelayAgentIdSchema = z
  .string()
  .regex(/^transport_[a-f0-9]{32}$/);
export const attachmentRelayVersion = 1;
export const attachmentChunkBytes = 128 * 1024;
// Reserve space for the RPC id, JSON envelope and maximum decimal offset.
export const attachmentFrameBytes =
  Math.ceil(attachmentChunkBytes / 3) * 4 + 128;
export const attachmentRelayHeader = "Renderer-Attachment-Relay";
export const attachmentReadSchema = z.strictObject({
  handle: z.uuid(),
  offset: z.int().nonnegative(),
  maxBytes: z.int().nonnegative(),
});
export const attachmentReplySchema = z.union([
  z.strictObject({
    offset: z.int().nonnegative(),
    data: z
      .string()
      .min(1)
      .max(Math.ceil(attachmentChunkBytes / 3) * 4),
  }),
  z.strictObject({
    size: z.int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({
    error: z.enum([
      "ATTACHMENT_ORIGIN_INVALID",
      "ATTACHMENT_EXPIRED",
      "ATTACHMENT_UNAVAILABLE",
      "SOURCE_ARCHIVE_SIZE",
      "PDF_UPLOAD_SIZE",
    ]),
  }),
]);

export function isAttachmentCall(operation: RendererRelayOperation) {
  return (
    operation.method === "tools/call" &&
    (operation.name === "import_source_attachment" ||
      operation.name === "request_attached_pdf_inspection") &&
    ("file" in operation.arguments || "files" in operation.arguments)
  );
}

export const rendererRelaySocketProofSchema = z
  .object({
    version: z.literal(rendererRelayVersion),
    instanceId: z.string().regex(/^instance_[a-f0-9]{32}$/),
    transportId: rendererRelayAgentIdSchema,
    generation: z
      .string()
      .regex(/^[A-Za-z0-9_-]{32}$/)
      .nullable(),
    productionDownloads: z.literal(true).optional(),
    attachmentRelay: z.literal(attachmentRelayVersion).optional(),
    sourceDownloads: z.literal(true).optional(),
    jobArchives: z.literal(true).optional(),
    signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  })
  .strict();
export type RendererRelaySocketProof = z.infer<
  typeof rendererRelaySocketProofSchema
>;
export function rendererRelaySocketMessage(
  origin: string,
  channel: "control" | "files",
  nonce: string,
  proof: Omit<RendererRelaySocketProof, "signature">,
): string {
  return JSON.stringify([
    "latex-renderer-agent-channel",
    proof.version,
    origin,
    channel,
    nonce,
    proof.instanceId,
    proof.transportId,
    proof.generation,
    ...(proof.productionDownloads ? [proof.productionDownloads] : []),
    ...(proof.attachmentRelay
      ? ["attachmentRelay", proof.attachmentRelay]
      : []),
    ...(proof.jobArchives ? ["jobArchives", proof.jobArchives] : []),
    ...(proof.sourceDownloads
      ? ["sourceDownloads", proof.sourceDownloads]
      : []),
  ]);
}
export const rendererRelayScopeSchema = z.enum(rendererMcpScopes);
export const rendererRelayScopesSchema = z
  .array(rendererRelayScopeSchema)
  .min(1)
  .max(rendererMcpScopes.length);
export const rendererRelayOperationSchema = z.discriminatedUnion("method", [
  z
    .object({
      method: z.literal("tools/call"),
      name: z.string().max(128),
      arguments: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z
    .object({ method: z.literal("resources/read"), uri: z.string().max(2048) })
    .strict(),
]);
export const rendererRelayRequestSchema = z
  .object({
    version: z.literal(rendererRelayVersion),
    instanceId: z.string().regex(/^instance_[a-f0-9]{32}$/),
    grant: z.string().min(1).max(256),
    scopes: rendererRelayScopesSchema,
    operation: rendererRelayOperationSchema,
  })
  .strict();
export type RendererRelayOperation = z.infer<
  typeof rendererRelayOperationSchema
>;
export type RendererRelayRequest = z.infer<typeof rendererRelayRequestSchema>;
export const rendererRelayEnrollmentPaths = {
  begin: "/agent/enrollments",
  complete: "/agent/enrollments/complete",
} as const;

export const rendererRelayPublicKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/);
export const rendererRelayIdentitySchema = z
  .object({
    id: z.string().regex(/^instance_[a-f0-9]{32}$/),
    publicKey: rendererRelayPublicKeySchema,
  })
  .strict();

export const rendererRelayIdentityProofSchema = z
  .object({
    version: z.literal(rendererRelayVersion),
    instance: rendererRelayIdentitySchema,
    profile: z.string().min(1).max(256),
    grant: z.string().min(1).max(256),
    signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  })
  .strict();

export function rendererRelayIdentityMessage(
  origin: string,
  nonce: string,
  proof: Omit<z.infer<typeof rendererRelayIdentityProofSchema>, "signature">,
): string {
  return JSON.stringify([
    "latex-renderer-https-identity",
    proof.version,
    origin,
    nonce,
    proof.instance.id,
    proof.instance.publicKey,
    proof.profile,
    proof.grant,
  ]);
}

export const rendererRelayAgentEnrollmentSchema = z
  .object({
    version: z.literal(rendererRelayVersion),
    instance: rendererRelayIdentitySchema,
    agentPublicKey: rendererRelayPublicKeySchema,
    nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    instanceSignature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
    agentSignature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  })
  .strict();

export type RendererRelayAgentEnrollment = z.infer<
  typeof rendererRelayAgentEnrollmentSchema
>;

export function rendererRelayEnrollmentMessage(
  enrollment: Pick<
    RendererRelayAgentEnrollment,
    "instance" | "agentPublicKey" | "nonce"
  >,
  gatewayOrigin: string,
  purpose: "instance" | "agent",
): string {
  return JSON.stringify([
    "latex-renderer-agent-enrollment",
    rendererRelayVersion,
    gatewayOrigin,
    purpose,
    enrollment.instance.id,
    enrollment.instance.publicKey,
    enrollment.agentPublicKey,
    enrollment.nonce,
  ]);
}
