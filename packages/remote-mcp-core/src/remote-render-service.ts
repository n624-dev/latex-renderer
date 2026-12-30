import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { buffer } from "node:stream/consumers";
import { staleJobArchiveDescriptor } from "@latex-renderer/contracts";
import {
  retentionFor,
  type RendererDatabase,
  type RenderRegistrationLimits,
  type RenderStorageLimits,
  type RevisionHistoryRequest,
} from "@latex-renderer/database";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  sha256Hex,
  type ResourceLimits,
} from "@latex-renderer/shared";
import type {
  DocumentProbe,
  JobPdfTarget,
  ManifestPage,
  PdfInspectionInput,
  PdfCropRequest,
  PreviewResolution,
  RendererRelayDownloadRequest,
  RendererRelayDownloadTarget,
  JobStatus,
  ProjectDocumentCondition,
  ProjectFinalVersionUpdate,
  ProjectRetentionUpdate,
  RenderEngine,
  RenderReproducibility,
  SourceDownloadTarget,
  ProjectBrowseInput,
} from "@latex-renderer/contracts";
import type { SavedRevisionDiffInput } from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  RendererEnvironment,
  RendererDocumentEnvironment,
  rendererCapabilities,
  type DocumentRequirement,
  type RenderLogReadOptions,
  type RenderJobSummary as RemoteJobSummary,
  inlineArtifactLimit,
  type EnvironmentSearch as RemoteEnvironmentSearch,
  type RendererCapabilities as RemoteRendererCapabilities,
  RendererDrafts,
  RendererSavedSources,
  type DraftChangeBatch,
  checkFonts,
  RendererFontStore,
  RendererSourceStore,
  openSourceDownload,
  readSourceDownload,
  listSourceDownloads,
} from "@latex-renderer/renderer-core";
import { requireScope, type RemoteMcpIdentity } from "./oauth.js";
import { RemoteArtifacts, type RemoteArtifactContent } from "./artifacts.js";
import {
  RemoteAttachments,
  type ReadStagedAttachment,
  type ReadRelayedAttachment,
  type SourceAttachmentInput,
} from "./attachments.js";
import { assertReadableJob } from "./job-access.js";
import { RemoteJobs, type RenderInput } from "./jobs.js";
import {
  auditToolCall,
  enforceRateLimit,
  projectActor,
} from "./operation-policy.js";
import { RemoteProjects } from "./projects.js";
import {
  RemoteSourceIngest,
  type RemoteSourceFileInput,
  type RemoteSourceSummary,
} from "./source-ingest.js";
import {
  RemoteSourceRevisions,
  type ProjectFileEditInput,
} from "./source-revisions.js";
import { SourceTransfers } from "./source-transfers.js";
import {
  RemoteSourceUploads,
  type RemoteSourceUpload,
} from "./source-upload.js";

export class RemoteRenderService {
  private readonly maxInlineArtifactBytes: number;
  private readonly environment: RendererEnvironment;
  private readonly documents: RendererDocumentEnvironment;
  private readonly sources: RemoteSourceIngest;
  private readonly uploads: RemoteSourceUploads;
  private readonly revisions: RemoteSourceRevisions;
  private readonly attachments: RemoteAttachments;
  private readonly projects: RemoteProjects;
  private readonly jobs: RemoteJobs;
  private readonly artifacts: RemoteArtifacts;
  private readonly sourceTransfers = new SourceTransfers();
  private readonly inspectFonts: (
    actor: ReturnType<typeof projectActor>,
    input: Parameters<typeof checkFonts>[3],
  ) => ReturnType<typeof checkFonts>;
  private readonly fonts: RendererFontStore;
  readonly draftFiles: RendererDrafts;

  constructor(
    private readonly database: RendererDatabase,
    private readonly storageRoot: string,
    rendererVersion: string,
    private readonly publicOrigin: string,
    maxQueueLength = 100,
    maxUserStorageBytes = 1024 * 1024 * 1024,
    environmentRoot = "/var/lib/latex-renderer/environment",
    private readonly resourceLimits: Readonly<ResourceLimits> = DEFAULT_RESOURCE_LIMITS,
    maxOutputBytes = 200 * 1024 * 1024,
    artifactRetentionHours = 24,
    storageAdmission: Omit<RenderStorageLimits, "storageRoot"> = {},
  ) {
    const registrationLimits: RenderRegistrationLimits = {
      ...storageAdmission,
      maxQueueLength,
      maxUserStorageBytes,
      maxOutputBytes,
      rendererVersion,
      storageRoot,
    };
    this.maxInlineArtifactBytes = inlineArtifactLimit(maxOutputBytes);
    this.fonts = new RendererFontStore(
      database,
      storageRoot,
      maxUserStorageBytes,
      storageAdmission.minFreeStorageBytes ?? 0,
    );
    const sourceStore = new RendererSourceStore(
      database,
      storageRoot,
      resourceLimits,
      maxUserStorageBytes,
    );
    this.inspectFonts = (actor, input) =>
      checkFonts(
        { database, environmentRoot, rendererVersion },
        sourceStore,
        actor,
        input,
      );
    const savedSources = new RendererSavedSources(database, sourceStore);
    this.draftFiles = new RendererDrafts(database, sourceStore);
    this.sources = new RemoteSourceIngest(
      database,
      storageRoot,
      sourceStore,
      resourceLimits,
    );
    this.uploads = new RemoteSourceUploads(
      database,
      storageRoot,
      sourceStore,
      resourceLimits,
      maxUserStorageBytes,
    );
    this.revisions = new RemoteSourceRevisions(
      database,
      storageRoot,
      sourceStore,
      resourceLimits,
    );
    this.attachments = new RemoteAttachments(
      database,
      storageRoot,
      sourceStore,
      resourceLimits,
      publicOrigin,
    );
    this.projects = new RemoteProjects(
      database,
      this.draftFiles,
      savedSources,
      maxUserStorageBytes,
      artifactRetentionHours,
      storageRoot,
    );
    this.jobs = new RemoteJobs(
      database,
      sourceStore,
      this.sources,
      registrationLimits,
      resourceLimits,
      artifactRetentionHours,
      publicOrigin,
    );
    this.environment = new RendererEnvironment(
      environmentRoot,
      rendererVersion,
      resourceLimits,
      this.maxInlineArtifactBytes,
    );
    this.artifacts = new RemoteArtifacts(
      database,
      storageRoot,
      sourceStore,
      savedSources,
      publicOrigin,
      artifactRetentionHours,
      this.maxInlineArtifactBytes,
      this.environment.requirements,
    );
    this.documents = new RendererDocumentEnvironment(
      database,
      environmentRoot,
      rendererVersion,
      this.environment,
      () => savedSources,
    );
  }

  get maxInlineResourceBytes(): number {
    return this.maxInlineArtifactBytes;
  }

  get maxSourceUploadBytes(): number {
    return this.resourceLimits.maxUploadBytes;
  }

  createSourceRef(userId: string, sourceId: string) {
    return this.sources.createSourceRef(userId, sourceId);
  }

  createSourceReference(
    identity: RemoteMcpIdentity,
    sourceId: string,
  ): { sourceRef: string; expiresAt: string } {
    return this.sources.createSourceReference(identity, sourceId);
  }

  createSource(
    identity: RemoteMcpIdentity,
    files: readonly RemoteSourceFileInput[],
  ): Promise<RemoteSourceSummary> {
    return this.sources.createSource(identity, files);
  }

  beginSourceUpload(
    identity: RemoteMcpIdentity,
    expectedBytes: number,
    sha256: string,
    nativeAttachment = false,
  ): Promise<RemoteSourceUpload> {
    return this.uploads.beginSourceUpload(
      identity,
      expectedBytes,
      sha256,
      nativeAttachment,
    );
  }

  beginNativeAttachmentBatch(
    identity: RemoteMcpIdentity,
    inputs: Parameters<RemoteSourceUploads["beginNativeAttachmentBatch"]>[1],
  ) {
    return this.uploads.beginNativeAttachmentBatch(identity, inputs);
  }

  sourceUploadStatus(identity: RemoteMcpIdentity, uploadId: string) {
    return this.uploads.sourceUploadStatus(identity, uploadId);
  }

  uploadSourceChunk(
    identity: RemoteMcpIdentity,
    uploadId: string,
    offset: number,
    base64: string,
  ): Promise<RemoteSourceUpload> {
    return this.uploads.uploadSourceChunk(identity, uploadId, offset, base64);
  }

  finalizeSourceUpload(
    identity: RemoteMcpIdentity,
    uploadId: string,
  ): Promise<RemoteSourceSummary> {
    return this.uploads.finalizeSourceUpload(identity, uploadId);
  }

  updateSourceFile(
    identity: RemoteMcpIdentity,
    sourceId: string,
    file: RemoteSourceFileInput,
  ): Promise<RemoteSourceSummary> {
    return this.revisions.updateSourceFile(identity, sourceId, file);
  }

  deleteSourceFile(
    identity: RemoteMcpIdentity,
    sourceId: string,
    filePath: string,
  ): Promise<RemoteSourceSummary> {
    return this.revisions.deleteSourceFile(identity, sourceId, filePath);
  }

  updateProjectFile(
    identity: RemoteMcpIdentity,
    input: ProjectFileEditInput & { file: RemoteSourceFileInput },
  ) {
    return this.revisions.updateProjectFile(identity, input);
  }

  deleteProjectFile(
    identity: RemoteMcpIdentity,
    input: ProjectFileEditInput & { path: string },
  ) {
    return this.revisions.deleteProjectFile(identity, input);
  }

  hasAttachmentImport(): boolean {
    return this.attachments.hasAttachmentImport();
  }

  canVerifyAttachmentOrigin(identity: RemoteMcpIdentity): boolean {
    return this.attachments.canVerifyAttachmentOrigin(identity);
  }

  verifyAttachmentOrigin(identity: RemoteMcpIdentity, downloadUrl: string) {
    return this.attachments.verifyAttachmentOrigin(identity, downloadUrl);
  }

  sourceAttachmentStatus(identity: RemoteMcpIdentity, idempotencyKey: string) {
    return this.attachments.sourceAttachmentStatus(identity, idempotencyKey);
  }

  importSourceAttachment(
    identity: RemoteMcpIdentity,
    input: SourceAttachmentInput,
    idempotencyKey: string,
    staged = false,
    relay?: ReadRelayedAttachment,
    signal?: AbortSignal,
  ) {
    return this.completeAttachments(
      identity,
      staged ? input.files : undefined,
      (readStaged) =>
        this.attachments.importSourceAttachment(
          identity,
          input,
          idempotencyKey,
          readStaged,
          relay,
          signal,
        ),
    );
  }

  private async completeAttachments<T>(
    identity: RemoteMcpIdentity,
    stagedFiles: readonly { file_id: string }[] | undefined,
    complete: (readStaged?: ReadStagedAttachment) => Promise<T>,
  ): Promise<T> {
    if (!stagedFiles) return complete();
    const discard = async () => {
      for (const uploadId of new Set(stagedFiles.map(({ file_id }) => file_id)))
        await this.uploads.discardStagedAttachment(identity, uploadId);
    };
    let result: T;
    try {
      result = await complete((uploadId, path, maxBytes, signal) =>
        this.uploads.copyStagedAttachment(
          identity,
          uploadId,
          path,
          maxBytes,
          signal,
        ),
      );
    } catch (error) {
      // The gateway keeps the same upload state for retryable failures.
      if (
        error instanceof AppError &&
        [400, 404, 410, 422].includes(error.status)
      )
        await discard();
      throw error;
    }
    await discard();
    return result;
  }

  requestAttachedPdfInspection(
    identity: RemoteMcpIdentity,
    attachment: { download_url?: string; file_id: string },
    idempotencyKey: string,
    staged = false,
    relay?: ReadRelayedAttachment,
    signal?: AbortSignal,
  ) {
    return this.completeAttachments(
      identity,
      staged ? [attachment] : undefined,
      (readStaged) =>
        this.attachments.requestAttachedPdfInspection(
          identity,
          attachment,
          idempotencyKey,
          readStaged,
          relay,
          signal,
        ),
    );
  }

  attachedPdfInspection(
    identity: RemoteMcpIdentity,
    uploadId: string,
    sha256: string,
    crop?: PdfCropRequest,
  ) {
    return this.attachments.attachedPdfInspection(
      identity,
      uploadId,
      sha256,
      crop,
    );
  }

  projectStorageUsage(
    identity: RemoteMcpIdentity,
    projectId: string,
    includeRetainedJobMetadataInTotals = false,
  ) {
    return this.projects.projectStorageUsage(
      identity,
      projectId,
      includeRetainedJobMetadataInTotals,
    );
  }

  protectSavedRevision(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    value: boolean,
  ) {
    return this.projects.protectSavedRevision(
      identity,
      projectId,
      revisionId,
      value,
    );
  }

  projectOutputRetention(
    identity: RemoteMcpIdentity,
    projectId: string,
    cursor?: string,
  ) {
    return this.projects.projectOutputRetention(identity, projectId, cursor);
  }

  updateProjectOutputRetention(
    identity: RemoteMcpIdentity,
    projectId: string,
    input: ProjectRetentionUpdate,
  ) {
    return this.projects.updateProjectOutputRetention(
      identity,
      projectId,
      input,
    );
  }

  projectFinalVersion(identity: RemoteMcpIdentity, projectId: string) {
    return this.projects.projectFinalVersion(identity, projectId);
  }

  updateProjectFinalVersion(
    identity: RemoteMcpIdentity,
    projectId: string,
    update: ProjectFinalVersionUpdate,
  ) {
    return this.projects.updateProjectFinalVersion(identity, projectId, update);
  }

  planRevisionCleanup(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionIds: string[],
  ) {
    return this.projects.planRevisionCleanup(identity, projectId, revisionIds);
  }

  applyRevisionCleanup(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionIds: string[],
    planHash: string,
  ) {
    return this.projects.applyRevisionCleanup(
      identity,
      projectId,
      revisionIds,
      planHash,
    );
  }

  revisionCleanupStatus(
    identity: RemoteMcpIdentity,
    projectId: string,
    planHash: string,
  ) {
    return this.projects.revisionCleanupStatus(identity, projectId, planHash);
  }

  projectDocumentState(
    identity: RemoteMcpIdentity,
    projectId: string,
    conditionsVersion?: number,
    history?: RevisionHistoryRequest,
  ) {
    return this.projects.projectDocumentState(
      identity,
      projectId,
      conditionsVersion,
      history,
    );
  }

  updateProjectDocumentConditions(
    identity: RemoteMcpIdentity,
    projectId: string,
    expectedVersion: number,
    entries: ProjectDocumentCondition[],
  ) {
    return this.projects.updateProjectDocumentConditions(
      identity,
      projectId,
      expectedVersion,
      entries,
    );
  }

  adoptProjectRevision(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string | null,
    expectedRevisionId: string | null,
  ) {
    return this.projects.adoptProjectRevision(
      identity,
      projectId,
      revisionId,
      expectedRevisionId,
    );
  }

  recordProjectPdfReview(
    identity: RemoteMcpIdentity,
    projectId: string,
    input: Parameters<RemoteProjects["recordProjectPdfReview"]>[2],
  ) {
    return this.projects.recordProjectPdfReview(identity, projectId, input);
  }

  projectPdfReviews(
    identity: RemoteMcpIdentity,
    projectId: string,
    offset?: number,
  ) {
    return this.projects.projectPdfReviews(identity, projectId, offset);
  }

  getSharedDraft(identity: RemoteMcpIdentity, projectId: string) {
    return this.getSharedDraftListing(identity, projectId, {}).draft;
  }

  getSharedDraftListing(
    identity: RemoteMcpIdentity,
    projectId: string,
    options: Parameters<RendererDrafts["getDraftListing"]>[2],
  ) {
    return this.projects.getSharedDraftListing(identity, projectId, options);
  }

  startSharedDraft(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId?: string,
    replaceVersion?: number,
  ) {
    return this.projects.startSharedDraft(
      identity,
      projectId,
      revisionId,
      replaceVersion,
    );
  }

  getSharedDraftText(
    identity: RemoteMcpIdentity,
    projectId: string,
    version: number,
    path: string,
    offset = 0,
  ) {
    return this.projects.getSharedDraftText(
      identity,
      projectId,
      version,
      path,
      offset,
    );
  }

  applyProjectChanges(identity: RemoteMcpIdentity, input: DraftChangeBatch) {
    return this.projects.applyProjectChanges(identity, input);
  }

  persistSharedDraft(
    identity: RemoteMcpIdentity,
    projectId: string,
    version: number,
    displayName: string,
    description?: string,
    conditionsVersion?: number | null,
    idempotencyKey?: string,
    fontIds?: readonly string[],
  ) {
    return this.projects.persistSharedDraft(
      identity,
      projectId,
      version,
      displayName,
      description,
      conditionsVersion,
      idempotencyKey,
      fontIds,
    );
  }

  async browseProjects(
    identity: RemoteMcpIdentity,
    query: ProjectBrowseInput,
    signal: AbortSignal,
  ) {
    const { cursor, pageSize, sources, jobId, sourceId, offset, ...filters } =
      query;
    if (!sources && !jobId && !sourceId)
      return { page: this.listProjects(identity, { cursor, limit: pageSize }) };
    const owner = this.sourceOwner(identity);
    if (sources)
      return {
        sources: listSourceDownloads(this.database, owner, {
          ...filters,
          cursor,
          limit: pageSize ?? 50,
        }),
      };
    const job = jobId
      ? assertReadableJob(this.database, owner.userId, jobId, {
          provisionPrincipal: false,
        })
      : undefined;
    const id = job?.source_id ?? sourceId;
    if (!id)
      throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
    const source = await readSourceDownload(
      this.database,
      this.storageRoot,
      id,
      owner,
      this.resourceLimits,
      signal,
      offset ?? 0,
      16 * 1024,
    );
    if (job && source.sha256 !== job.source_sha256)
      throw new AppError(
        "SOURCE_ARCHIVE_UNAVAILABLE",
        "Source archive is unavailable",
        410,
      );
    return { source };
  }

  private sourceOwner(identity: RemoteMcpIdentity) {
    requireScope(identity.scopes, "mcp:read");
    if (this.database.users.get(identity.userId)?.status !== "active")
      throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
    return identity;
  }

  listProjects(
    identity: RemoteMcpIdentity,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ) {
    return this.projects.listProjects(identity, options);
  }

  getProject(
    identity: RemoteMcpIdentity,
    projectId: string,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ) {
    return this.projects.getProject(identity, projectId, options);
  }

  listProjectRevisionFiles(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    offset = 0,
    limit = 25,
  ) {
    return this.projects.listProjectRevisionFiles(
      identity,
      projectId,
      revisionId,
      offset,
      limit,
    );
  }

  getProjectRevisionFile(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    path: string,
    offset = 0,
  ) {
    return this.projects.getProjectRevisionFile(
      identity,
      projectId,
      revisionId,
      path,
      offset,
    );
  }

  getProjectRevisionDiff(
    identity: RemoteMcpIdentity,
    input: SavedRevisionDiffInput,
  ) {
    return this.projects.getProjectRevisionDiff(identity, input);
  }

  listJobs(
    identity: RemoteMcpIdentity,
    options: {
      cursor?: string | undefined;
      limit?: number | undefined;
      status?: JobStatus | undefined;
    },
  ) {
    return this.projects.listJobs(identity, options);
  }

  projectRevisionJobs(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ) {
    return this.projects.projectRevisionJobs(
      identity,
      projectId,
      revisionId,
      options,
    );
  }

  createProject(
    identity: RemoteMcpIdentity,
    displayName: string,
    idempotencyKey?: string,
  ) {
    return this.projects.createProject(identity, displayName, idempotencyKey);
  }

  renameProject(
    identity: RemoteMcpIdentity,
    projectId: string,
    displayName: string,
  ) {
    return this.projects.renameProject(identity, projectId, displayName);
  }

  deleteProject(identity: RemoteMcpIdentity, projectId: string) {
    return this.projects.deleteProject(identity, projectId);
  }

  attachProjectRevision(
    identity: RemoteMcpIdentity,
    input: {
      projectId: string;
      sourceId: string;
      entrypoint: string;
      displayName: string;
      originalFilename: string;
      outputs: Array<"pdf" | "svg">;
      engine?: RenderEngine | undefined;
      fontIds?: readonly string[] | undefined;
    },
  ) {
    return this.projects.attachProjectRevision(identity, input);
  }

  renderProjectRevision(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    outputs?: Array<"pdf" | "svg">,
    idempotencyKey?: string,
    reproducibility?: RenderReproducibility,
  ) {
    return this.jobs.renderProjectRevision(
      identity,
      projectId,
      revisionId,
      outputs,
      idempotencyKey,
      reproducibility,
    );
  }

  createRender(
    identity: RemoteMcpIdentity,
    input: RenderInput,
    idempotencyKey?: string,
  ): Promise<RemoteJobSummary> {
    return this.jobs.createRender(identity, input, idempotencyKey);
  }

  retryRender(
    identity: RemoteMcpIdentity,
    jobId: string,
    idempotencyKey?: string,
  ): RemoteJobSummary {
    return this.jobs.retryRender(identity, jobId, idempotencyKey);
  }

  retrySvgRender(
    identity: RemoteMcpIdentity,
    jobId: string,
    idempotencyKey: string,
  ): RemoteJobSummary {
    return this.jobs.retrySvgRender(identity, jobId, idempotencyKey);
  }

  queueSharedDraftPreview(
    identity: RemoteMcpIdentity,
    projectId: string,
    version: number,
    idempotencyKey?: string,
  ) {
    return this.jobs.queueSharedDraftPreview(
      identity,
      projectId,
      version,
      idempotencyKey,
    );
  }

  job(identity: RemoteMcpIdentity, jobId: string): RemoteJobSummary {
    return this.jobs.job(identity, jobId);
  }

  jobArtifacts(identity: RemoteMcpIdentity, jobId: string, relayed: boolean) {
    return this.artifacts.jobArtifacts(identity, jobId, relayed);
  }

  async jobArtifactDownloads(
    identity: RemoteMcpIdentity,
    jobId: string,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const job = this.jobArtifacts(identity, jobId, false);
    if (job.sourceId === null || job.projectRevisionId !== null) return { job };
    const expectedSha256 = this.database.jobs.get(jobId)?.source_sha256;
    if (!expectedSha256) return { job };
    try {
      return {
        job,
        sourceDownload: await this.sourceDelivery(
          identity,
          { sourceId: job.sourceId },
          signal,
          expectedSha256,
        ),
      };
    } catch (error) {
      signal.throwIfAborted();
      const code =
        error instanceof AppError ? error.code : "SOURCE_ARCHIVE_UNAVAILABLE";
      return code === "SOURCE_NOT_FOUND"
        ? { job }
        : { job, sourceUnavailableReason: code };
    }
  }

  private async openJobArchive(
    identity: RemoteMcpIdentity,
    jobId: string,
    signal: AbortSignal,
    expectedManifestSha256?: string,
  ) {
    let metadata:
      { manifestSha256: string; expiresAt: string | null } | undefined;
    const response = await this.artifacts.openJobArchive(
      identity,
      jobId,
      signal,
      (sourceId, sha256) =>
        this.openSource(identity, { sourceId }, signal, sha256),
      (value) => {
        metadata = value;
      },
      expectedManifestSha256,
    );
    if (!response.body || !metadata)
      throw new AppError(
        "ARTIFACT_NOT_AVAILABLE",
        "Job archive unavailable",
        410,
      );
    const stream = Readable.fromWeb(
      response.body as import("node:stream/web").ReadableStream<Uint8Array>,
    );
    return { stream, ...metadata };
  }

  /** Count and hash a streaming pass. Only an explicit, size-limited resource read collects bytes. */
  async jobArchiveDelivery(
    identity: RemoteMcpIdentity,
    jobId: string,
    signal: AbortSignal,
    relayed: boolean,
  ) {
    const { stream, manifestSha256, expiresAt } = await this.openJobArchive(
      identity,
      jobId,
      signal,
    );
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      hash.update(chunk);
      size += chunk.length;
    }
    signal.throwIfAborted();
    const sha256 = hash.digest("hex");
    const inline = size <= this.maxInlineArtifactBytes;
    const url = new URL(
      `/app/api/v1/jobs/${jobId}/archive?includeSource=true&manifestSha256=${manifestSha256}`,
      this.publicOrigin,
    );
    return {
      jobId,
      filename: "job.zip",
      size,
      sha256,
      manifestSha256,
      expiresAt,
      availability: "available",
      mimeType: "application/zip",
      inlineMaxBytes: this.maxInlineArtifactBytes,
      deliveryModes: [
        ...(inline ? ["mcp_resource"] : []),
        ...(relayed ? [] : ["protected_web_download"]),
      ],
      ...(inline && {
        resourceUri: `latex-renderer://jobs/${jobId}/archive/${sha256}`,
      }),
      ...(!relayed && {
        protectedFallback: {
          url: url.href,
          access: "renderer_sign_in",
          renewWith: "get_render_artifacts",
        },
      }),
    };
  }

  async jobArchiveResource(
    identity: RemoteMcpIdentity,
    jobId: string,
    sha256: string,
    signal: AbortSignal,
  ) {
    const { stream } = await this.openJobArchive(identity, jobId, signal);
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > this.maxInlineArtifactBytes)
        throw new AppError(
          "ARTIFACT_TOO_LARGE",
          "Use the protected download link",
          413,
        );
      parts.push(chunk);
    }
    const bytes = Buffer.concat(parts);
    if (sha256Hex(bytes) !== sha256)
      throw new AppError(
        staleJobArchiveDescriptor.code,
        staleJobArchiveDescriptor.message,
        409,
      );
    return { bytes, size, mimeType: "application/zip" };
  }

  async sourceDelivery(
    identity: RemoteMcpIdentity,
    source: SourceDownloadTarget,
    signal: AbortSignal,
    expectedSha256?: string,
  ) {
    const { sourceId, path } = source;
    const kind = path === undefined ? "archive" : "file";
    const { stream, closed, ...metadata } = await this.openSource(
      identity,
      source,
      signal,
      expectedSha256,
    );
    stream.destroy();
    await closed;
    signal.throwIfAborted();
    const query = new URLSearchParams({ sha256: metadata.sha256 });
    if (path !== undefined) query.set("path", path);
    const url = new URL(
      `/app/api/v1/sources/downloads/${sourceId}/${kind}?${query}`,
      this.publicOrigin,
    );
    const inline = metadata.size <= this.maxInlineArtifactBytes;
    // The metadata probe has released its lease. Report only ongoing transfers.
    const retention = retentionFor(this.database, {
      kind: "source",
      id: sourceId,
    });
    return {
      sourceId,
      ...(path === undefined ? {} : { path }),
      filename: metadata.filename,
      size: metadata.size,
      sha256: metadata.sha256,
      mimeType: metadata.mimeType,
      retention,
      expiresAt: retention.deadline,
      availability: "available" as const,
      untrustedNamesAndPaths: true as const,
      inlineMaxBytes: this.maxInlineArtifactBytes,
      deliveryModes: [
        ...(inline ? ["mcp_resource"] : []),
        "protected_web_download",
      ],
      protectedFallback: {
        url: url.href,
        access: "renderer_sign_in",
        renewWith: "get_render_artifacts",
      },
      ...(inline
        ? {
            resourceUri: `latex-renderer://sources/${sourceId}/${kind}/${metadata.sha256}${path === undefined ? "" : `?path=${encodeURIComponent(path)}`}`,
          }
        : {}),
    };
  }

  async sourceResource(
    identity: RemoteMcpIdentity,
    source: SourceDownloadTarget,
    expectedSha256: string,
    signal: AbortSignal,
  ) {
    const { stream, closed, size, sha256, mimeType } = await this.openSource(
      identity,
      source,
      signal,
      expectedSha256,
      this.maxInlineArtifactBytes,
    );
    try {
      const bytes = await buffer(stream);
      if (bytes.length !== size || sha256Hex(bytes) !== sha256)
        throw new AppError(
          "SOURCE_ARCHIVE_UNAVAILABLE",
          "Source bytes changed during download",
          410,
        );
      return { bytes, size, mimeType };
    } finally {
      stream.destroy();
      await closed;
    }
  }

  private openSource(
    identity: RemoteMcpIdentity,
    { sourceId, path }: SourceDownloadTarget,
    signal: AbortSignal,
    expectedSha256: string | undefined,
    inlineMaxBytes?: number,
  ) {
    return openSourceDownload({
      database: this.database,
      storageRoot: this.storageRoot,
      limits: this.resourceLimits,
      authorize: () => this.sourceOwner(identity),
      sourceId,
      target: path === undefined ? { kind: "archive" } : { kind: "file", path },
      signal,
      ...(expectedSha256 === undefined ? {} : { expectedSha256 }),
      ...(inlineMaxBytes === undefined ? {} : { inlineMaxBytes }),
    });
  }

  cancel(identity: RemoteMcpIdentity, jobId: string): RemoteJobSummary {
    return this.jobs.cancel(identity, jobId);
  }

  delete(
    identity: RemoteMcpIdentity,
    jobId: string,
  ): { jobId: string; accepted: true } {
    return this.jobs.delete(identity, jobId);
  }

  renderManifest(
    identity: RemoteMcpIdentity,
    jobId: string,
    page: ManifestPage & { includeFonts?: boolean } = {},
  ) {
    return this.artifacts.renderManifest(identity, jobId, page);
  }

  diagnostics(
    identity: RemoteMcpIdentity,
    jobId: string,
    stage?: "pdf" | "svg",
    offset?: number,
    limit?: number,
    compact = false,
    includeEarlierPasses = false,
  ) {
    return this.artifacts.diagnostics(
      identity,
      jobId,
      stage,
      offset,
      limit,
      compact,
      includeEarlierPasses,
    );
  }

  readRenderLog(
    identity: RemoteMcpIdentity,
    jobId: string,
    stage: "pdf" | "svg",
    range: RenderLogReadOptions,
    signal?: AbortSignal,
  ) {
    return this.artifacts.readRenderLog(identity, jobId, stage, range, signal);
  }

  pdfInspection(
    identity: RemoteMcpIdentity,
    jobId: string,
    sha256: string,
    request = false,
    params?: PdfInspectionInput,
    cursor?: string,
  ) {
    return this.artifacts.pdfInspection(
      identity,
      jobId,
      sha256,
      request,
      params,
      cursor,
    );
  }

  comparePdfInspections(
    identity: RemoteMcpIdentity,
    before: { jobId: string; pdfSha256: string },
    after: { jobId: string; pdfSha256: string },
  ) {
    return this.artifacts.comparePdfInspections(identity, before, after);
  }

  requestPdfCropPair(
    identity: RemoteMcpIdentity,
    before: JobPdfTarget,
    after: JobPdfTarget,
    crop: PdfCropRequest,
  ) {
    return this.artifacts.requestPdfCropPair(identity, before, after, crop);
  }

  previewPages(
    identity: RemoteMcpIdentity,
    jobId: string,
    pdfSha256: string,
    requested: number[],
    resolution?: PreviewResolution,
  ) {
    return this.artifacts.previewPages(
      identity,
      jobId,
      pdfSha256,
      requested,
      resolution,
    );
  }

  previewVariant(...args: Parameters<RemoteArtifacts["previewVariant"]>) {
    return this.artifacts.previewVariant(...args);
  }

  artifact(
    identity: RemoteMcpIdentity,
    jobId: string,
    relativePath: string,
  ): Promise<RemoteArtifactContent> {
    return this.artifacts.artifact(identity, jobId, relativePath);
  }

  relayDownload(
    identity: RemoteMcpIdentity,
    target: RendererRelayDownloadTarget,
    offset: number,
    limit: number,
    transfer?: RendererRelayDownloadRequest["transfer"],
  ) {
    if (target.kind === "job_archive" || target.kind === "one_off_source")
      return this.relaySourceDownload(
        identity,
        target,
        offset,
        limit,
        transfer,
      );
    return this.artifacts.relayDownload(identity, target, offset, limit);
  }

  private async relaySourceDownload(
    identity: RemoteMcpIdentity,
    target: Extract<
      RendererRelayDownloadTarget,
      { kind: "one_off_source" | "job_archive" }
    >,
    offset: number,
    limit: number,
    transfer: RendererRelayDownloadRequest["transfer"],
  ) {
    requireScope(identity.scopes, "mcp:read");
    if (!transfer)
      throw new AppError(
        "INVALID_RELAY_REQUEST",
        "Invalid download request",
        400,
      );
    const { sha256 } = target;
    const key = JSON.stringify([identity.userId, transfer.id, target]);
    const mimeType =
      target.kind === "job_archive" || target.path === undefined
        ? ("application/zip" as const)
        : ("application/octet-stream" as const);
    if (transfer.close) {
      await this.sourceTransfers.close(key);
      return { sha256, size: 0, offset: 0, mimeType, data: "" };
    }
    enforceRateLimit(this.database, identity.userId, "relay_download", 500);
    const { size, bytes } = await this.sourceTransfers.read(
      key,
      offset,
      limit,
      async (signal) => {
        if (target.kind === "one_off_source")
          return this.openSource(
            identity,
            { sourceId: target.sourceId, path: target.path },
            signal,
            sha256,
          );
        const { stream } = await this.openJobArchive(
          identity,
          target.jobId,
          signal,
          target.manifestSha256,
        );
        return {
          stream,
          size: target.size,
          sha256,
          closed: finished(stream).catch(() => undefined),
        };
      },
    );
    return { sha256, size, offset, mimeType, data: bytes.toString("base64") };
  }

  projectDelivery(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    jobId?: string,
    relayed = false,
  ) {
    return this.artifacts.projectDelivery(
      identity,
      projectId,
      revisionId,
      jobId,
      relayed,
    );
  }

  capabilities(identity: RemoteMcpIdentity): RemoteRendererCapabilities {
    requireScope(identity.scopes, "mcp:read");
    return this.environment.capabilities();
  }

  verifiedCapabilities(
    identity: RemoteMcpIdentity,
  ): Promise<RemoteRendererCapabilities> {
    requireScope(identity.scopes, "mcp:read");
    return this.environment.verifiedCapabilities();
  }

  async rendererCapabilities(identity: RemoteMcpIdentity, version: string) {
    requireScope(identity.scopes, "mcp:read");
    const result = await rendererCapabilities(
      this.environment,
      version,
      this.hasAttachmentImport(),
      this.resourceLimits,
    );
    return { ...result, previewLimits: this.database.settings.previewLimits() };
  }

  listAuthoringProfiles(identity: RemoteMcpIdentity) {
    requireScope(identity.scopes, "mcp:read");
    return this.documents.listAuthoringProfiles();
  }

  async documentRequirements(
    identity: RemoteMcpIdentity,
    engine: RenderEngine,
    requirements: readonly DocumentRequirement[],
    revision?: Parameters<
      RendererDocumentEnvironment["documentRequirements"]
    >[3],
    authoringProfile?: Parameters<
      RendererDocumentEnvironment["documentRequirements"]
    >[4],
    renderedPdf?: JobPdfTarget,
  ) {
    requireScope(identity.scopes, "mcp:read");
    const renderedPdfFonts =
      renderedPdf &&
      this.artifacts.comparePdfFonts(identity, renderedPdf, requirements);
    const result = await this.documents.documentRequirements(
      projectActor(identity),
      engine,
      requirements,
      revision,
      authoringProfile,
    );
    return { ...result, ...(renderedPdfFonts && { renderedPdfFonts }) };
  }

  documentProbe(identity: RemoteMcpIdentity, input: DocumentProbe) {
    requireScope(identity.scopes, "mcp:render");
    return this.documents.documentProbe(identity.userId, input);
  }

  async checkPackages(identity: RemoteMcpIdentity, names: readonly string[]) {
    requireScope(identity.scopes, "mcp:read");
    return this.environment.checkPackages(names);
  }

  async searchPackages(
    identity: RemoteMcpIdentity,
    query: string,
    cursor = 0,
  ): Promise<RemoteEnvironmentSearch> {
    requireScope(identity.scopes, "mcp:read");
    return this.environment.searchPackages(query, cursor);
  }

  async checkFonts(
    identity: RemoteMcpIdentity,
    names: readonly string[],
  ): Promise<Array<{ name: string; available: boolean }>> {
    requireScope(identity.scopes, "mcp:read");
    return this.environment.checkFonts(names);
  }

  fontDependencies(
    identity: RemoteMcpIdentity,
    input: Parameters<typeof checkFonts>[3],
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.inspectFonts(projectActor(identity), input);
  }

  registeredFonts(
    identity: RemoteMcpIdentity,
    cursor?: string,
    fontId?: string,
    pageSize?: number,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.fonts.registeredFonts(
      identity.userId,
      cursor,
      fontId,
      pageSize,
    );
  }

  async searchFonts(
    identity: RemoteMcpIdentity,
    query: string,
    cursor = 0,
  ): Promise<RemoteEnvironmentSearch> {
    requireScope(identity.scopes, "mcp:read");
    return this.environment.searchFonts(query, cursor);
  }

  enforceRateLimit(userId: string, toolName: string, limit: number): void {
    enforceRateLimit(this.database, userId, toolName, limit);
  }

  auditToolCall(
    identity: RemoteMcpIdentity,
    toolName: string,
    result: "success" | "failure",
    metadata: Readonly<Record<string, unknown>> = {},
  ): void {
    auditToolCall(this.database, identity, toolName, result, metadata);
  }
}
