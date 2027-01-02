import {
  isBusyNotice,
  operationMessages,
} from "@latex-renderer/shared/ai-messages";
import { lstat, realpath } from "node:fs/promises";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { randomUUID } from "node:crypto";
import { RendererClient } from "@latex-renderer/api-client";
import {
  acceptedJobRecovery,
  createSourceRenderJob,
  downloadJobArtifacts,
  downloadJobBundle,
  ensureSecureDirectory,
  getJob,
  readAcceptedJob,
  renderFailureRecovery,
  quotaDiagnostic,
  submitProjectRevisionRender,
  renderProject,
  withSourceDownloadDestination,
  requestJobAction,
  uploadProjectSource,
  maximumClientOperationTimeoutMs,
  withClientOperationDeadline,
  type ArtifactPaths,
} from "@latex-renderer/client-core";
import {
  maxLocalPreviewDownloadPages,
  retentionSchema,
  jobStatuses,
  type ProjectBrowseInput,
  projectBrowseResultSchema,
  projectDetailSchema,
  projectRevisionJobsPageSchema,
  projectIdSchema,
  projectRevisionIdSchema,
  attachProjectRevisionResponseSchema,
  renderEngineSchema,
  fontIdsSchema,
  renderOutputsSchema,
  renderRecoverySchema,
  jobStagesSchema,
  previewRecoverySchema,
  previewLimitsSchema,
  previewResolutionFields,
  localFontPreparationDiagnostic,
  storageQuotaDiagnosticSchema,
  sourceDownloadTargetSchema,
  projectDisplayNameSchema,
  hasNulCharacter,
  type JobArtifact,
  type JobResponse,
  type PreviewResolutionInput,
  type RenderOutput,
  type RenderEngine,
} from "@latex-renderer/contracts";
import { clientConnections } from "@latex-renderer/setup-core";
import {
  compactJob,
  compactJobSchema,
  constrainInput,
  type RendererApiAuthoringTool,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  AppError,
  isConnectionFailure,
  isKnownConnectionCause,
  nextStatusCheck,
  publicPreviewErrorDetails,
  safeError,
  reportedConnectionCause,
  retryAfterOf,
} from "@latex-renderer/shared";
import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import { z } from "zod";

export { renderRecoveryMessage } from "@latex-renderer/client-core";

export const MCP_TOOL_NAMES = [
  "upload_source",
  "create_render_job",
  "render_project",
  "get_render_status",
  "download_render_artifacts",
  "download_source",
  "get_project_revision_downloads",
  "cancel_render",
  "delete_render",
  "list_projects",
  "get_project",
  "get_project_revision_jobs",
  "create_project",
  "rename_project",
  "delete_project",
  "attach_project_revision",
  "render_project_revision",
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export const mcpJobIdSchema = renderRecoverySchema.shape.jobId.unwrap();
export const renderIdempotencyKeySchema =
  renderRecoverySchema.shape.idempotencyKey.describe(
    "The same key and inputs replay a lost reply for 24 hours from submission. A new Job needs a new key.",
  );
export const renderProjectInputSchema = z
  .object({
    directory: z.string().min(1),
    entrypoint: z.string().min(1).default("main.tex"),
    outputs: renderOutputsSchema.optional(),
    engine: renderEngineSchema.optional(),
    fontIds: fontIdsSchema.optional(),
    idempotencyKey: renderIdempotencyKeySchema,
  })
  .strict();
export const uploadSourceInputSchema = z
  .object({ path: z.string().min(1) })
  .strict();
export const createRenderJobInputSchema = z
  .object({
    sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
    entrypoint: z.string().min(1).default("main.tex"),
    outputs: renderOutputsSchema.optional(),
    engine: renderEngineSchema.optional(),
    fontIds: fontIdsSchema.optional(),
    idempotencyKey: renderIdempotencyKeySchema,
  })
  .strict();
export const jobInputSchema = z.object({ jobId: mcpJobIdSchema }).strict();
const omitted = z.never().optional();
export const downloadArtifactsInputSchema = constrainInput(
  z.strictObject({
    jobId: mcpJobIdSchema,
    outputDirectory: z.string().min(1).default(".render"),
    bundle: z.literal(true).optional(),
    previewPages: z
      .array(z.number().int().min(1).max(100))
      .max(maxLocalPreviewDownloadPages)
      .optional(),
    ...previewResolutionFields,
  }),
  z.union([
    z.object({ bundle: omitted }),
    z.object({
      previewPages: omitted,
      dpi: omitted,
      longEdgePx: omitted,
      widthPx: omitted,
      heightPx: omitted,
    }),
  ]),
  "Use bundle=true without previewPages, dpi, longEdgePx, widthPx or heightPx",
);
export const downloadRevisionSourceInputSchema = z.strictObject({
  projectId: projectIdSchema,
  revisionId: projectRevisionIdSchema,
  outputDirectory: z.string().min(1).default(".render"),
});
export const downloadSourceInputSchema = sourceDownloadTargetSchema.extend({
  outputDirectory: z.string().min(1).default(".render"),
});
export const projectIdInputSchema = z
  .object({ projectId: projectIdSchema })
  .strict();
export const projectPageInputSchema = z
  .object({
    cursor: z.string().max(1024).optional(),
    pageSize: z.number().int().min(1).max(50).optional(),
  })
  .strict();
export const attachProjectRevisionInputSchema = z
  .object({
    projectId: projectIdSchema,
    sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
    entrypoint: z.string().min(1).max(240).default("main.tex"),
    displayName: projectDisplayNameSchema,
    originalFilename: z
      .string()
      .trim()
      .min(1)
      .max(240)
      .refine((value) => !hasNulCharacter(value)),
    outputs: renderOutputsSchema,
    engine: renderEngineSchema.optional(),
    fontIds: fontIdsSchema.optional(),
  })
  .strict();
const errorSchema = z
  .object({
    code: z.string(),
    message: z.string(),
    status: z.number().int(),
    details: storageQuotaDiagnosticSchema.optional(),
    previewErrorCode: z.string().optional(),
    retryable: z.boolean().optional(),
    retryAfterSeconds: z.number().int().positive().optional(),
    ...renderRecoverySchema.shape,
  })
  .strict();
const artifactSchema = z
  .object({
    type: z.string(),
    relativePath: z.string(),
    size: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    createdAt: z.string(),
  })
  .strict();
const jobSchema = z
  .object({
    observedAt: z.iso.datetime().optional(),
    id: mcpJobIdSchema,
    status: z.enum(jobStatuses),
    sourceSize: z.number().int().nonnegative(),
    sourceSha256: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    errorCode: z.string().nullable(),
    errorMessage: z.string().nullable(),
    retention: retentionSchema.optional(),
    retentionExpiresAt: z.string().nullable(),
    artifacts: z.array(artifactSchema),
    previews: z.array(artifactSchema),
    previewLimits: previewLimitsSchema.optional(),
    previewPageCount: z.number().int().nonnegative().optional(),
    previewRecovery: previewRecoverySchema
      .extend({ retryTool: z.literal("download_render_artifacts").nullable() })
      .optional(),
    sourceId: z.string().nullable().optional(),
    entrypoint: z.string().optional(),
    engine: renderEngineSchema.optional(),
    fontIds: fontIdsSchema.optional(),
    runtimeDigest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .nullable()
      .optional(),
    previousRuntimeDigest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    stages: jobStagesSchema.optional(),
  })
  .strict();
const localArtifactsSchema = z
  .object({
    pdf: z.string().optional(),
    errors: z.string().optional(),
    log: z.string().optional(),
    job: z.string(),
    previews: z.array(z.string()),
    svg: z.array(z.string()).optional(),
    svgDiagnostics: z.array(z.string()).optional(),
  })
  .strict();
const sourceSchema = z
  .object({
    sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
    uploadRequired: z.boolean(),
    size: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    files: z.number().int().nonnegative(),
  })
  .strict();
function projectOutput<Name extends string, Result extends z.ZodType>(
  operation: Name,
  result: Result,
) {
  return z
    .object({
      success: z.boolean(),
      operation: z.literal(operation),
      result: result.optional(),
      error: errorSchema.optional(),
    })
    .strict();
}
export const listProjectsOutputSchema = projectOutput(
  "list_projects",
  projectBrowseResultSchema,
);
export const getProjectOutputSchema = projectOutput(
  "get_project",
  z.object({ project: projectDetailSchema }).strict(),
);
export const getProjectRevisionJobsOutputSchema = projectOutput(
  "get_project_revision_jobs",
  z.object({ page: projectRevisionJobsPageSchema }).strict(),
);
export const createProjectOutputSchema = projectOutput(
  "create_project",
  z.object({ project: z.object({ id: projectIdSchema }).strict() }).strict(),
);
export const renameProjectOutputSchema = projectOutput(
  "rename_project",
  z
    .object({
      project: z
        .object({ id: projectIdSchema, displayName: z.string() })
        .strict(),
    })
    .strict(),
);
export const deleteProjectOutputSchema = projectOutput(
  "delete_project",
  z
    .object({
      project: z
        .object({ id: projectIdSchema, deleted: z.literal(true) })
        .strict(),
    })
    .strict(),
);
export const attachProjectRevisionOutputSchema = projectOutput(
  "attach_project_revision",
  z.object({ revision: attachProjectRevisionResponseSchema }).strict(),
);
export const renderProjectRevisionOutputSchema = projectOutput(
  "render_project_revision",
  z
    .object({
      projectId: projectIdSchema,
      revisionId: projectRevisionIdSchema,
      job: jobSchema,
    })
    .strict(),
);
export const downloadRevisionSourceOutputSchema = projectOutput(
  "get_project_revision_downloads",
  z.strictObject({
    projectId: projectIdSchema,
    revisionId: projectRevisionIdSchema,
    outputDirectory: z.string(),
    sourceZip: z.strictObject({
      path: z.string(),
      filename: z.string(),
      mimeType: z.literal("application/zip"),
      size: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  }),
);
export const downloadSourceOutputSchema = projectOutput(
  "download_source",
  z.strictObject({
    sourceId: sourceDownloadTargetSchema.shape.sourceId,
    outputDirectory: z.string(),
    untrustedNamesAndPaths: z.literal(true),
    deliveryModes: z.tuple([z.literal("local_file")]),
    file: downloadRevisionSourceOutputSchema.shape.result
      .unwrap()
      .shape.sourceZip.extend({
        mimeType: z.enum(["application/zip", "application/octet-stream"]),
      }),
  }),
);

export const uploadSourceOutputSchema = z
  .object({
    success: z.boolean(),
    operation: z.literal("upload_source"),
    result: z.object({ source: sourceSchema }).strict().optional(),
    error: errorSchema.optional(),
  })
  .strict();
export const createRenderJobOutputSchema = z
  .object({
    success: z.boolean(),
    operation: z.literal("create_render_job"),
    result: z.object({ job: jobSchema }).strict().optional(),
    error: errorSchema.optional(),
  })
  .strict();

export const renderProjectOutputSchema = z
  .object({
    success: z.boolean(),
    operation: z.literal("render_project"),
    result: z
      .object({
        job: jobSchema,
        source: sourceSchema,
        outputDirectory: z.string(),
        artifacts: localArtifactsSchema,
      })
      .strict()
      .optional(),
    error: errorSchema.optional(),
  })
  .strict();
export const getRenderStatusOutputSchema = z
  .object({
    success: z.boolean(),
    operation: z.literal("get_render_status"),
    result: z
      .strictObject({
        job: z.union([jobSchema, compactJobSchema]),
        nextCheckSeconds: z.int().positive().optional(),
      })
      .optional(),
    error: errorSchema.optional(),
  })
  .strict();
export const downloadArtifactsOutputSchema = z
  .object({
    success: z.boolean(),
    operation: z.literal("download_render_artifacts"),
    result: z
      .strictObject({
        job: jobSchema,
        outputDirectory: z.string(),
        artifacts: localArtifactsSchema.optional(),
        bundle: downloadRevisionSourceOutputSchema.shape.result
          .unwrap()
          .shape.sourceZip.optional(),
      })
      .refine(
        ({ artifacts, bundle }) =>
          (artifacts === undefined) !== (bundle === undefined),
      )
      .optional(),
    error: errorSchema.optional(),
  })
  .strict();
const actionResultSchema = z
  .object({
    jobId: mcpJobIdSchema,
    action: z.enum(["cancel", "delete"]),
    requested: z.literal(true),
  })
  .strict();
export const cancelRenderOutputSchema = z
  .object({
    success: z.boolean(),
    operation: z.literal("cancel_render"),
    result: actionResultSchema.optional(),
    error: errorSchema.optional(),
  })
  .strict();
export const deleteRenderOutputSchema = z
  .object({
    success: z.boolean(),
    operation: z.literal("delete_render"),
    result: actionResultSchema.optional(),
    error: errorSchema.optional(),
  })
  .strict();

export type RenderProjectOutput = z.infer<typeof renderProjectOutputSchema>;
export type UploadSourceOutput = z.infer<typeof uploadSourceOutputSchema>;
export type CreateRenderJobOutput = z.infer<typeof createRenderJobOutputSchema>;
export type GetRenderStatusOutput = z.infer<typeof getRenderStatusOutputSchema>;
export type DownloadArtifactsOutput = z.infer<
  typeof downloadArtifactsOutputSchema
>;
export type DownloadRevisionSourceOutput = z.infer<
  typeof downloadRevisionSourceOutputSchema
>;
export type CancelRenderOutput = z.infer<typeof cancelRenderOutputSchema>;
export type DeleteRenderOutput = z.infer<typeof deleteRenderOutputSchema>;
export type ListProjectsOutput = z.infer<typeof listProjectsOutputSchema>;
export type GetProjectOutput = z.infer<typeof getProjectOutputSchema>;
export type GetProjectRevisionJobsOutput = z.infer<
  typeof getProjectRevisionJobsOutputSchema
>;
export type CreateProjectOutput = z.infer<typeof createProjectOutputSchema>;
export type RenameProjectOutput = z.infer<typeof renameProjectOutputSchema>;
export type DeleteProjectOutput = z.infer<typeof deleteProjectOutputSchema>;
export type AttachProjectRevisionOutput = z.infer<
  typeof attachProjectRevisionOutputSchema
>;
export type RenderProjectRevisionOutput = z.infer<
  typeof renderProjectRevisionOutputSchema
>;
export type McpToolOutput =
  | UploadSourceOutput
  | CreateRenderJobOutput
  | RenderProjectOutput
  | GetRenderStatusOutput
  | DownloadArtifactsOutput
  | z.infer<typeof downloadSourceOutputSchema>
  | DownloadRevisionSourceOutput
  | CancelRenderOutput
  | DeleteRenderOutput
  | ListProjectsOutput
  | GetProjectOutput
  | GetProjectRevisionJobsOutput
  | CreateProjectOutput
  | RenameProjectOutput
  | DeleteProjectOutput
  | AttachProjectRevisionOutput
  | RenderProjectRevisionOutput;

export interface McpOperations {
  uploadSource(path: string, signal?: AbortSignal): Promise<UploadSourceOutput>;
  createRenderJob(
    sourceId: string,
    entrypoint: string,
    outputs?: RenderOutput[],
    engine?: RenderEngine,
    signal?: AbortSignal,
    idempotencyKey?: string,
    fontIds?: string[],
  ): Promise<CreateRenderJobOutput>;
  renderProject(
    directory: string,
    entrypoint: string,
    outputs?: RenderOutput[],
    engine?: RenderEngine,
    signal?: AbortSignal,
    idempotencyKey?: string,
    fontIds?: string[],
  ): Promise<RenderProjectOutput>;
  getRenderStatus(
    jobId: string,
    signal?: AbortSignal,
    options?: {
      waitSeconds?: number | undefined;
      compact?: boolean | undefined;
    },
  ): Promise<GetRenderStatusOutput>;
  downloadRenderArtifacts(
    jobId: string,
    outputDirectory: string,
    previewPages?: number[],
    signal?: AbortSignal,
    previewResolution?: PreviewResolutionInput,
    bundle?: boolean,
  ): Promise<DownloadArtifactsOutput>;
  downloadSource(
    input: z.infer<typeof downloadSourceInputSchema>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof downloadSourceOutputSchema>>;
  cancelRender(jobId: string): Promise<CancelRenderOutput>;
  deleteRender(jobId: string): Promise<DeleteRenderOutput>;
  listProjects(
    options: ProjectBrowseInput,
    signal?: AbortSignal,
  ): Promise<ListProjectsOutput>;
  getProject(
    projectId: string,
    options: { cursor?: string | undefined; pageSize?: number | undefined },
  ): Promise<GetProjectOutput>;
  listJobs(
    options: Parameters<RendererClient["listJobs"]>[0],
  ): Promise<GetProjectRevisionJobsOutput>;
  getProjectRevisionJobs(
    projectId: string,
    revisionId: string,
    options: { cursor?: string | undefined; pageSize?: number | undefined },
  ): Promise<GetProjectRevisionJobsOutput>;
  listProjectRevisionFiles?: RendererClient["listProjectRevisionFiles"];
  downloadProjectRevisionSource(
    input: z.infer<typeof downloadRevisionSourceInputSchema>,
    signal?: AbortSignal,
  ): Promise<DownloadRevisionSourceOutput>;
  getProjectRevisionFile?: RendererClient["getProjectRevisionFile"];
  runAuthoringOperation?: RendererClient["runAuthoringOperation"];
  createProject(
    displayName: string,
    idempotencyKey?: string,
  ): Promise<CreateProjectOutput>;
  renameProject(
    projectId: string,
    displayName: string,
  ): Promise<RenameProjectOutput>;
  deleteProject(projectId: string): Promise<DeleteProjectOutput>;
  attachProjectRevision(
    input: z.infer<typeof attachProjectRevisionInputSchema>,
  ): Promise<AttachProjectRevisionOutput>;
  renderProjectRevision(
    projectId: string,
    revisionId: string,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<RenderProjectRevisionOutput>;
}

export interface McpOperationsOptions {
  readonly baseUrl?: string;
  readonly renderTimeoutMs?: number;
  readonly allowedRoots?: readonly string[];
  readonly clientFactory?: () => Promise<RendererClient>;
  /** Wait between status-read retries; defaults to a timer. */
  readonly statusRetrySleep?: (milliseconds: number) => Promise<void>;
}

export function createMcpOperations(
  options: McpOperationsOptions = {},
): McpOperations {
  const roots = lazyAllowedRoots(options.allowedRoots);
  const allowedRoots = async (path: string) =>
    (await roots(path)).map(({ canonical }) => canonical);
  const renderTimeoutMs =
    options.renderTimeoutMs === undefined
      ? undefined
      : validateRenderTimeout(options.renderTimeoutMs);
  const client =
    options.clientFactory ??
    (async () => {
      const { origin, apiKey } = await clientConnections().resolve(
        undefined,
        options.baseUrl,
      );
      return new RendererClient(origin, apiKey, {
        displayLocale: terminalDisplayLocale(process.env),
      });
    });
  return {
    uploadSource: (path, requestSignal) =>
      withClientOperationDeadline(
        async (signal) => {
          const localPath = await resolveAllowedMcpPath(
            path,
            await allowedRoots(path),
            true,
          );
          return {
            success: true,
            operation: "upload_source",
            result: {
              source: await uploadProjectSource(await client(), localPath, {
                signal,
              }),
            },
          };
        },
        { signal: requestSignal },
      ),
    createRenderJob: (
      sourceId,
      entrypoint,
      outputs,
      engine,
      requestSignal,
      idempotencyKey,
      fontIds,
    ) =>
      withClientOperationDeadline(
        async (signal) => ({
          success: true,
          operation: "create_render_job",
          result: {
            job: summarizeJob(
              await createSourceRenderJob(
                await client(),
                sourceId,
                entrypoint,
                {
                  ...(outputs === undefined ? {} : { outputs }),
                  engine,
                  fontIds,
                  signal,
                  idempotencyKey,
                  sleep: options.statusRetrySleep,
                },
              ),
            ),
          },
        }),
        { signal: requestSignal, timeoutMs: renderTimeoutMs },
      ),
    renderProject: (
      directory,
      entrypoint,
      outputs,
      engine,
      requestSignal,
      idempotencyKey,
      fontIds,
    ) =>
      withClientOperationDeadline(
        async (signal, remainingMs) => {
          const localDirectory = await resolveAllowedMcpPath(
            directory,
            await allowedRoots(directory),
            true,
          );
          let recovery:
            { jobId: string; lastStatus: string | null } | undefined;
          const rendered = await renderProject(await client(), localDirectory, {
            entrypoint,
            idempotencyKey,
            signal,
            remainingMs,
            ...(outputs === undefined ? {} : { outputs }),
            engine,
            fontIds,
            onEvent: (event) => {
              if (event.type === "job.queued")
                recovery = { jobId: event.jobId, lastStatus: null };
              if (event.type === "job.status")
                recovery = { jobId: event.jobId, lastStatus: event.status };
            },
          }).catch((error: unknown) => {
            if (acceptedJobRecovery(error) !== undefined) throw error;
            if (recovery === undefined) throw error;
            const normalized = safeError(error);
            throw new AppError(
              normalized.code,
              normalized.message,
              normalized.status,
              recovery,
            );
          });
          const result = {
            job: summarizeJob(rendered.job),
            source: rendered.source,
            outputDirectory: rendered.outputDirectory,
            artifacts: summarizeLocalArtifacts(rendered.artifacts),
          };
          if (rendered.job.status === "succeeded")
            return { success: true, operation: "render_project", result };
          return {
            success: false,
            operation: "render_project",
            result,
            error: {
              code: rendered.job.errorCode ?? "RENDER_FAILED",
              message: rendered.job.errorMessage ?? "Render did not succeed",
              status: 422,
            },
          };
        },
        { signal: requestSignal, timeoutMs: renderTimeoutMs },
      ),
    getRenderStatus: (jobId, requestSignal, statusOptions) =>
      withClientOperationDeadline(
        async (signal) => {
          const job = summarizeJob(
            await getJob(
              await client(),
              jobId,
              signal,
              statusOptions?.waitSeconds,
            ),
          );
          return {
            success: true,
            operation: "get_render_status",
            result: {
              job: statusOptions?.compact ? compactJob(job) : job,
              ...nextStatusCheck(job.status),
            },
          };
        },
        { signal: requestSignal },
      ),
    downloadRenderArtifacts: (
      jobId,
      outputDirectory,
      previewPages,
      requestSignal,
      previewResolution,
      bundle,
    ) =>
      withClientOperationDeadline<DownloadArtifactsOutput>(
        async (signal, remainingMs) => {
          if (bundle) {
            const { root, output } = sourceDownloadOutput(
              outputDirectory,
              await roots(outputDirectory),
            );
            const downloaded = await downloadJobBundle(
              await client(),
              jobId,
              output,
              {
                signal,
                remainingMs,
                ...(previewPages !== undefined && { previewPages }),
                ...(previewResolution && { previewResolution }),
              },
              root,
            );
            return {
              success: true,
              operation: "download_render_artifacts",
              result: { ...downloaded, job: summarizeJob(downloaded.job) },
            };
          }
          const localOutput = await resolveAllowedMcpPath(
            outputDirectory,
            await allowedRoots(outputDirectory),
            false,
          );
          const downloaded = await downloadJobArtifacts(
            await client(),
            jobId,
            localOutput,
            {
              ...(previewPages === undefined ? {} : { previewPages }),
              ...(previewResolution && { previewResolution }),
              signal,
              remainingMs,
            },
          );
          return {
            success: true,
            operation: "download_render_artifacts",
            result: {
              job: summarizeJob(downloaded.job),
              outputDirectory: downloaded.outputDirectory,
              artifacts: summarizeLocalArtifacts(downloaded.artifacts),
            },
          };
        },
        { signal: requestSignal, timeoutMs: renderTimeoutMs },
      ),
    cancelRender: async (jobId) => ({
      success: true,
      operation: "cancel_render",
      result: await requestJobAction(await client(), jobId, "cancel"),
    }),
    deleteRender: async (jobId) => ({
      success: true,
      operation: "delete_render",
      result: await requestJobAction(await client(), jobId, "delete"),
    }),
    listProjects: (query, requestSignal) =>
      withClientOperationDeadline(
        async (signal) => {
          const {
            jobId,
            sourceId,
            sources,
            offset,
            cursor,
            pageSize,
            ...filters
          } = query;
          const api = await client();
          const envelope = {
            success: true,
            operation: "list_projects",
          } as const;
          if (!jobId && !sourceId && !sources)
            return {
              ...envelope,
              result: {
                page: await api.listProjects({ cursor, pageSize, signal }),
              },
            };
          if (sources)
            return {
              ...envelope,
              result: {
                sources: await api.listSources({
                  ...filters,
                  cursor,
                  pageSize,
                  signal,
                }),
              },
            };
          const job = jobId ? await getJob(api, jobId, signal) : undefined;
          const id = job?.sourceId ?? sourceId;
          if (!id)
            throw new AppError(
              "SOURCE_NOT_FOUND",
              "Source does not exist",
              404,
            );
          const source = await api.getSourcePage(id, offset, { signal });
          if (source.id !== id || (job && source.sha256 !== job.sourceSha256))
            throw new AppError(
              "SOURCE_ARCHIVE_UNAVAILABLE",
              "Source archive is unavailable",
              410,
            );
          return { ...envelope, result: { source } };
        },
        { signal: requestSignal },
      ),
    getProject: async (projectId, query) => ({
      success: true,
      operation: "get_project",
      result: { project: await (await client()).getProject(projectId, query) },
    }),
    listJobs: async (query) => ({
      success: true,
      operation: "get_project_revision_jobs",
      result: { page: await (await client()).listJobs(query) },
    }),
    getProjectRevisionJobs: async (projectId, revisionId, query) => ({
      success: true,
      operation: "get_project_revision_jobs",
      result: {
        page: await (
          await client()
        ).listProjectRevisionJobs(projectId, revisionId, query),
      },
    }),
    listProjectRevisionFiles: (projectId, revisionId, options) =>
      withClientOperationDeadline(
        async (signal) =>
          (await client()).listProjectRevisionFiles(projectId, revisionId, {
            ...options,
            signal,
          }),
        { signal: options?.signal },
      ),
    downloadSource: ({ outputDirectory, ...source }, requestSignal) =>
      withClientOperationDeadline(
        async (signal) => {
          const { root, output } = sourceDownloadOutput(
            outputDirectory,
            await roots(outputDirectory),
          );
          return withSourceDownloadDestination(
            source,
            root,
            output,
            signal,
            async ({ path, filename, save }) => {
              const metadata = await (
                await client()
              ).downloadSource(source, save, { signal });
              return {
                success: true,
                operation: "download_source",
                result: {
                  sourceId: source.sourceId,
                  outputDirectory: output,
                  untrustedNamesAndPaths: true,
                  deliveryModes: ["local_file"],
                  file: { path, filename, ...metadata },
                },
              };
            },
          );
        },
        { signal: requestSignal },
      ),
    downloadProjectRevisionSource: (
      { projectId, revisionId, outputDirectory },
      requestSignal,
    ) =>
      withClientOperationDeadline(
        async (signal) => {
          const output = await resolveAllowedMcpPath(
            outputDirectory,
            await allowedRoots(outputDirectory),
            false,
          );
          const filename = `${projectRevisionIdSchema.parse(revisionId)}.zip`;
          const path = join(output, filename);
          await ensureSecureDirectory(output);
          const metadata = await (
            await client()
          ).downloadProjectRevisionSource(projectId, revisionId, path, {
            signal,
          });
          return {
            success: true,
            operation: "get_project_revision_downloads",
            result: {
              projectId,
              revisionId,
              outputDirectory: output,
              sourceZip: {
                ...metadata,
                path,
                filename,
                mimeType: "application/zip",
              },
            },
          };
        },
        { signal: requestSignal },
      ),
    getProjectRevisionFile: (projectId, revisionId, path, options) =>
      withClientOperationDeadline(
        async (signal) =>
          (await client()).getProjectRevisionFile(projectId, revisionId, path, {
            ...options,
            signal,
          }),
        { signal: options?.signal },
      ),
    runAuthoringOperation: (operation, input, options) =>
      withClientOperationDeadline(
        async (signal) =>
          (await client()).runAuthoringOperation(operation, input, { signal }),
        { signal: options?.signal },
      ),
    createProject: async (displayName, idempotencyKey) => ({
      success: true,
      operation: "create_project",
      result: {
        project: await (
          await client()
        ).createProject(displayName, idempotencyKey),
      },
    }),
    renameProject: async (projectId, displayName) => ({
      success: true,
      operation: "rename_project",
      result: {
        project: await (await client()).renameProject(projectId, displayName),
      },
    }),
    deleteProject: async (projectId) => {
      await (await client()).deleteProject(projectId);
      return {
        success: true,
        operation: "delete_project",
        result: { project: { id: projectId, deleted: true } },
      };
    },
    attachProjectRevision: async (input) => ({
      success: true,
      operation: "attach_project_revision",
      result: { revision: await (await client()).attachProjectRevision(input) },
    }),
    renderProjectRevision: (
      projectId,
      revisionId,
      idempotencyKey,
      requestSignal,
    ) =>
      withClientOperationDeadline(
        async (signal) => {
          const api = await client();
          const replay = {
            projectId,
            revisionId,
            idempotencyKey: idempotencyKey ?? randomUUID(),
          };
          const ticket = await submitProjectRevisionRender(
            api,
            projectId,
            revisionId,
            { idempotencyKey: replay.idempotencyKey, signal },
          );
          const job = await readAcceptedJob(api, ticket, signal, replay, {
            sleep: options.statusRetrySleep,
          });
          return {
            success: true,
            operation: "render_project_revision",
            result: { projectId, revisionId, job: summarizeJob(job) },
          };
        },
        { signal: requestSignal, timeoutMs: renderTimeoutMs },
      ),
  };
}

export function mcpFailure<
  T extends
    | McpToolName
    | RendererApiAuthoringTool
    | "list_project_revision_files"
    | "get_project_revision_file",
>(
  operation: T,
  error: unknown,
  diagnostic?: (message: string) => string,
): {
  success: false;
  operation: T;
  error: z.infer<typeof errorSchema>;
} {
  const normalized = safeError(error);
  const font = localFontPreparationDiagnostic(
    normalized.code,
    normalized.status,
    error instanceof AppError ? error.details : undefined,
    diagnostic,
  );
  const quota = quotaDiagnostic(error);
  const recovery = renderFailureRecovery(error);
  const connectionCause = reportedConnectionCause(error);
  // Translate the sentence before adding a cause. A direct AppError can
  // contain arbitrary text in details.cause, even for a connection failure.
  let message = redactSecrets(normalized.message);
  if (normalized.code === "PREVIEW_PENDING") {
    // Only the exact public notice counts as evidence. Older servers can
    // supply arbitrary prose, including private diagnostic details.
    if (isBusyNotice(message)) message = operationMessages.en.busy;
    else if (message !== "Preview metadata is not available")
      message = "Preview is not ready; retry shortly";
  }
  if (font) {
    message = font.message;
  } else if (
    normalized.code === "INSUFFICIENT_SCOPE" ||
    normalized.code === "FORBIDDEN"
  ) {
    const fallback = "The operation failed.";
    message = diagnostic?.(fallback) ?? fallback;
  } else if (diagnostic) {
    const translated = diagnostic(message);
    message =
      translated === message ? diagnostic("The operation failed.") : translated;
  }
  // The folder name stays outside the translated sentence.
  if (
    error instanceof AppError &&
    error.code === "ALLOWED_ROOT_UNAVAILABLE" &&
    typeof error.details?.allowedRoot === "string"
  )
    message += ` ${redactSecrets(error.details.allowedRoot)}`;
  if (isKnownConnectionCause(connectionCause)) {
    if (!diagnostic) message += ` Cause: ${connectionCause}.`;
    else if (
      isConnectionFailure(error) ||
      normalized.code === "RENDER_ADMISSION_UNCERTAIN" ||
      recovery?.admissionUncertain
    )
      message += ` (${connectionCause})`;
  }
  return {
    success: false,
    operation,
    error: {
      ...normalized,
      message,
      ...recovery,
      ...previewFailureRecovery(error),
      ...(quota && {
        details: {
          ...quota,
          storageGuidance: redactSecrets(quota.storageGuidance),
          ...(quota.storageUsage === undefined
            ? {}
            : {
                storageUsage: redactSecrets(quota.storageUsage),
              }),
        },
      }),
    },
  };
}

/** Preview state for the caller: why it failed and when a repeat can help. */
function previewFailureRecovery(error: unknown) {
  if (!(error instanceof AppError) || !error.code.startsWith("PREVIEW_"))
    return undefined;
  const seconds = Number(retryAfterOf(error));
  return {
    ...publicPreviewErrorDetails(error),
    ...(Number.isSafeInteger(seconds) && seconds > 0
      ? { retryAfterSeconds: seconds }
      : {}),
  };
}

function summarizeJob(job: JobResponse): z.infer<typeof jobSchema> {
  const recovery = job.previewRecovery;
  return {
    id: job.id,
    status: job.status,
    observedAt: job.observedAt,
    sourceSize: job.sourceSize,
    sourceSha256: job.sourceSha256,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    errorCode: job.errorCode,
    errorMessage:
      job.errorMessage === null ? null : redactSecrets(job.errorMessage),
    ...(job.retention && { retention: job.retention }),
    retentionExpiresAt: job.retentionExpiresAt,
    artifacts: job.artifacts.map(summarizeArtifact),
    previews: job.previews.map(summarizeArtifact),
    ...(job.previewLimits && { previewLimits: job.previewLimits }),
    ...(job.previewPageCount === undefined
      ? {}
      : { previewPageCount: job.previewPageCount }),
    ...(recovery && {
      previewRecovery: {
        ...previewRecoverySchema.parse(recovery),
        retryTool: recovery.retryable ? "download_render_artifacts" : null,
      },
    }),
    ...(job.sourceId === undefined ? {} : { sourceId: job.sourceId }),
    ...(job.entrypoint === undefined ? {} : { entrypoint: job.entrypoint }),
    ...(job.fontIds && { fontIds: job.fontIds }),
    ...(job.engine === undefined ? {} : { engine: job.engine }),
    ...(job.runtimeDigest === undefined
      ? {}
      : { runtimeDigest: job.runtimeDigest }),
    ...(job.previousRuntimeDigest === undefined
      ? {}
      : { previousRuntimeDigest: job.previousRuntimeDigest }),
    ...(job.stages === undefined
      ? {}
      : {
          stages: {
            pdf: {
              ...job.stages.pdf,
              errorMessage:
                job.stages.pdf.errorMessage === null
                  ? null
                  : redactSecrets(job.stages.pdf.errorMessage),
            },
            svg: {
              ...job.stages.svg,
              errorMessage:
                job.stages.svg.errorMessage === null
                  ? null
                  : redactSecrets(job.stages.svg.errorMessage),
            },
          },
        }),
  };
}

function summarizeArtifact(
  artifact: JobArtifact,
): z.infer<typeof artifactSchema> {
  return {
    type: artifact.type,
    relativePath: artifact.relativePath,
    size: artifact.size,
    sha256: artifact.sha256,
    createdAt: artifact.createdAt,
  };
}

function summarizeLocalArtifacts(
  artifacts: ArtifactPaths,
): z.infer<typeof localArtifactsSchema> {
  return {
    ...(artifacts.pdf === undefined ? {} : { pdf: artifacts.pdf }),
    ...(artifacts.errors === undefined ? {} : { errors: artifacts.errors }),
    ...(artifacts.log === undefined ? {} : { log: artifacts.log }),
    job: artifacts.job,
    previews: artifacts.previews,
    ...(artifacts.svg.length === 0 ? {} : { svg: artifacts.svg }),
    ...(artifacts.svgDiagnostics === undefined
      ? {}
      : { svgDiagnostics: artifacts.svgDiagnostics }),
  };
}

interface AllowedRoot {
  configured: string;
  canonical: string;
}

function configuredRoots(configured: readonly string[] | undefined): string[] {
  const roots =
    configured ??
    (process.env.LATEX_RENDER_ALLOWED_ROOTS ?? "")
      .split(delimiter)
      .map((value) => value.trim())
      .filter((value) => value !== "");
  return (roots.length === 0 ? [process.cwd()] : roots).map((root) =>
    resolve(root),
  );
}

const allowedRootUnavailableMessage =
  "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:";

// Each root keeps its first real path. A root that cannot be opened yet is
// checked again on the next call and blocks only the paths inside it.
function lazyAllowedRoots(
  configured: readonly string[] | undefined,
): (path: string) => Promise<readonly AllowedRoot[]> {
  let roots: string[] | undefined;
  const opened = new Map<string, AllowedRoot>();
  return async (path) => {
    roots ??= configuredRoots(configured);
    await Promise.all(
      roots.map(async (root) => {
        if (opened.has(root)) return;
        const canonical = await realpath(root).catch(() => undefined);
        if (canonical !== undefined && !opened.has(root))
          opened.set(root, { configured: root, canonical });
      }),
    );
    const available = [...opened.values()];
    const requested = resolve(path);
    const missing = roots.find(
      (root) => !opened.has(root) && containsPath(root, requested),
    );
    if (
      missing !== undefined &&
      !available.some(
        ({ configured, canonical }) =>
          containsPath(configured, requested) ||
          containsPath(canonical, requested),
      )
    )
      throw new AppError(
        "ALLOWED_ROOT_UNAVAILABLE",
        allowedRootUnavailableMessage,
        404,
        { allowedRoot: missing },
      );
    return available;
  };
}

function sourceDownloadOutput(value: string, roots: readonly AllowedRoot[]) {
  const requested = resolve(value);
  const match = roots
    .flatMap(({ configured, canonical }) =>
      [configured, canonical]
        .filter((alias) => containsPath(alias, requested))
        .map((alias) => ({ alias, canonical })),
    )
    .sort((a, b) => b.alias.length - a.alias.length)[0];
  if (match === undefined)
    throw new AppError(
      "OUTSIDE_ALLOWED_ROOT",
      "Local MCP path is outside LATEX_RENDER_ALLOWED_ROOTS",
      403,
    );
  return {
    root: match.canonical,
    output: resolve(match.canonical, relative(match.alias, requested)),
  };
}

export async function resolveAllowedMcpPath(
  value: string,
  roots: Promise<readonly string[]> | readonly string[],
  mustExist: boolean,
): Promise<string> {
  const requested = resolve(value);
  let checked: string;
  if (mustExist || (await lstat(requested).catch(notFoundOnly)) !== undefined) {
    checked = await realpath(requested);
  } else {
    const ancestor = await nearestExistingAncestor(dirname(requested));
    const realAncestor = await realpath(ancestor);
    checked = resolve(realAncestor, relative(ancestor, requested));
  }
  const allowed = await roots;
  if (!allowed.some((root) => containsPath(root, checked)))
    throw new AppError(
      "OUTSIDE_ALLOWED_ROOT",
      "Local MCP path is outside LATEX_RENDER_ALLOWED_ROOTS",
      403,
    );
  return checked;
}

async function nearestExistingAncestor(value: string): Promise<string> {
  let current = value;
  for (;;) {
    if ((await lstat(current).catch(notFoundOnly)) !== undefined)
      return current;
    const parent = dirname(current);
    if (parent === current)
      throw new AppError(
        "INVALID_LOCAL_PATH",
        "Local path has no existing ancestor",
        400,
      );
    current = parent;
  }
}

function containsPath(root: string, target: string): boolean {
  const suffix = relative(root, target);
  return (
    suffix === "" ||
    (!suffix.split(/[\\/]/).includes("..") && !isAbsolute(suffix))
  );
}

function notFoundOnly(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
  throw error;
}

export function assertValidMcpOutput(output: McpToolOutput): McpToolOutput {
  const schema = {
    upload_source: uploadSourceOutputSchema,
    create_render_job: createRenderJobOutputSchema,
    render_project: renderProjectOutputSchema,
    get_render_status: getRenderStatusOutputSchema,
    download_render_artifacts: downloadArtifactsOutputSchema,
    download_source: downloadSourceOutputSchema,
    get_project_revision_downloads: downloadRevisionSourceOutputSchema,
    cancel_render: cancelRenderOutputSchema,
    delete_render: deleteRenderOutputSchema,
    list_projects: listProjectsOutputSchema,
    get_project: getProjectOutputSchema,
    get_project_revision_jobs: getProjectRevisionJobsOutputSchema,
    create_project: createProjectOutputSchema,
    rename_project: renameProjectOutputSchema,
    delete_project: deleteProjectOutputSchema,
    attach_project_revision: attachProjectRevisionOutputSchema,
    render_project_revision: renderProjectRevisionOutputSchema,
  }[output.operation];
  return schema.parse(output);
}

export function validateRenderTimeout(value: number): number {
  // The render timeout becomes the client operation deadline, which shares
  // the Node timer limit.
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > maximumClientOperationTimeoutMs
  )
    throw new AppError(
      "INVALID_MCP_TIMEOUT",
      `MCP render timeout must be a positive integer of at most ${maximumClientOperationTimeoutMs} ms`,
      400,
    );
  return value;
}

function redactSecrets(value: string): string {
  return value.replace(/lrk_[a-f0-9]{32}_[A-Za-z0-9_-]{43}/g, "[redacted]");
}
