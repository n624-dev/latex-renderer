import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {
  parsePreviewVariantPath,
  previewRelativePath,
  staleExportDescriptor,
  type JobPdfTarget,
  type ManifestPage,
  type PdfCropRequest,
  type PdfInspectionInput,
  type PreviewResolution,
  type RendererRelayDownloadTarget,
} from "@latex-renderer/contracts";
import {
  retentionFor,
  waitForPreview,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  jobArchiveResponse,
  RendererArtifactReads,
  artifactMimeType,
  assertRevisionJobMatch,
  compareOwnedJobPdfs,
  compareRenderedPdfFonts,
  inspectJobPdf,
  jobQualityReport,
  previewPage,
  readRenderJobManifest,
  requireMatchingJobPdf,
  requestJobPdfCropPair,
  requestRenderPreviewPages,
  resourceUri,
  summarizeRenderJob,
  webArtifactRoute,
  type RenderJobSummary,
  type RenderLogReadOptions,
  type RendererSavedSources,
  type RendererSourceStore,
  type DocumentRequirement,
  type DocumentRequirementInventory,
} from "@latex-renderer/renderer-core";
import { AppError, nowIso, sha256Hex } from "@latex-renderer/shared";
import { assertReadableJob } from "./job-access.js";
import { requireScope, type RemoteMcpIdentity } from "./oauth.js";
import { enforceRateLimit, projectActor } from "./operation-policy.js";

export interface RemoteArtifactContent {
  jobId: string;
  relativePath: string;
  mimeType: string;
  size: number;
  sha256: string;
  bytes: Buffer;
}

export class RemoteArtifacts {
  private readonly artifactReads: RendererArtifactReads;

  constructor(
    private readonly database: RendererDatabase,
    private readonly storageRoot: string,
    private readonly sources: RendererSourceStore,
    private readonly savedSources: RendererSavedSources,
    private readonly publicOrigin: string,
    private readonly artifactRetentionHours: number,
    private readonly maxInlineArtifactBytes: number,
    private readonly manifestInventory: DocumentRequirementInventory,
  ) {
    this.artifactReads = new RendererArtifactReads(
      database,
      storageRoot,
      artifactRetentionHours,
      maxInlineArtifactBytes,
      true,
    );
  }

  renderManifest(
    identity: RemoteMcpIdentity,
    jobId: string,
    page: ManifestPage & { includeFonts?: boolean } = {},
  ) {
    requireScope(identity.scopes, "mcp:read");
    return readRenderJobManifest(
      this.database,
      () => assertReadableJob(this.database, identity.userId, jobId),
      this.artifactRetentionHours,
      this.publicOrigin,
      this.manifestInventory,
      page,
    );
  }

  jobArtifacts(identity: RemoteMcpIdentity, jobId: string, relayed: boolean) {
    requireScope(identity.scopes, "mcp:read");
    const row = assertReadableJob(this.database, identity.userId, jobId);
    const now = Date.now();
    const job = summarizeRenderJob(
      this.database,
      row,
      this.artifactRetentionHours,
      this.publicOrigin,
      now,
    );
    const keptPaths = new Set(
      this.database.artifacts.keptArtifactPaths(row.id),
    );
    const policies = new Map<string, typeof job.retention>();
    const artifactRetention = (type: string, path: string) => {
      if (keptPaths.has(path)) return job.retention;
      const artifact = type === "log" || type === "preview" ? type : "ordinary";
      if (artifact === "ordinary" && job.retention.state !== "none")
        return job.retention;
      const cached = policies.get(artifact);
      if (cached) return cached;
      const policy = retentionFor(
        this.database,
        {
          kind: "job",
          row,
          stages: job.stages,
          hours: this.artifactRetentionHours,
          artifact,
        },
        new Date(now).toISOString(),
      );
      policies.set(artifact, policy);
      return policy;
    };
    const available = new Set(
      job.artifacts.map(({ relativePath }) => relativePath),
    );
    return {
      ...job,
      artifacts: job.artifacts.map((artifact) => {
        const path = webArtifactRoute(artifact.relativePath);
        const retention = artifactRetention(
          artifact.type,
          artifact.relativePath,
        );
        const webDownload = !relayed && path !== null;
        return {
          ...artifact,
          availability: "available" as const,
          retention,
          expiresAt: retention.deadline,
          inlineMaxBytes: this.maxInlineArtifactBytes,
          deliveryModes: [
            ...(path !== null && artifact.size <= this.maxInlineArtifactBytes
              ? ["mcp_resource"]
              : []),
            ...(webDownload ? ["protected_web_download"] : []),
          ],
          ...(!webDownload
            ? {}
            : {
                protectedFallback: {
                  url: jobArtifactDownloadUrl(job, path, artifact.sha256),
                  access: "renderer_sign_in" as const,
                },
              }),
        };
      }),
      unavailableArtifacts: this.database.artifacts
        .listRecorded(job.id)
        .filter(({ relative_path }) => !available.has(relative_path))
        .map(({ type, relative_path, size, sha256 }) => {
          const retention = artifactRetention(type, relative_path);
          const expiresAt = retention.deadline;
          const availability =
            job.status === "deleting" || job.status === "deleted"
              ? "deleted"
              : job.status === "expired" ||
                  (expiresAt !== null && Date.parse(expiresAt) <= now)
                ? "expired"
                : "unavailable";
          return {
            type,
            filename: relative_path.slice(relative_path.lastIndexOf("/") + 1),
            mimeType: artifactMimeType(type),
            relativePath: relative_path,
            size,
            sha256,
            availability,
            expiresAt,
            retention,
            inlineMaxBytes: this.maxInlineArtifactBytes,
            deliveryModes: [],
          };
        }),
    };
  }

  async diagnostics(
    identity: RemoteMcpIdentity,
    jobId: string,
    stage?: "pdf" | "svg",
    offset?: number,
    limit?: number,
    compact = false,
    includeEarlierPasses = false,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.artifactReads.diagnostics(
      assertReadableJob(this.database, identity.userId, jobId),
      stage,
      offset,
      limit,
      compact,
      includeEarlierPasses,
    );
  }

  async readRenderLog(
    identity: RemoteMcpIdentity,
    jobId: string,
    stage: "pdf" | "svg",
    range: RenderLogReadOptions,
    signal?: AbortSignal,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.artifactReads.readRenderLog(
      assertReadableJob(this.database, identity.userId, jobId),
      stage,
      range,
      signal,
    );
  }

  pdfInspection(
    identity: RemoteMcpIdentity,
    jobId: string,
    sha256: string,
    request = false,
    params?: PdfInspectionInput,
    cursor?: string,
  ) {
    const { readJob, ...options } = this.pdfInspectionOptions(identity);
    return inspectJobPdf(this.database, jobId, sha256, {
      ...options,
      readJob: () => readJob(jobId),
      request,
      params,
      cursor,
      includeAccessibilityReview: true,
    });
  }

  comparePdfInspections(
    identity: RemoteMcpIdentity,
    before: { jobId: string; pdfSha256: string },
    after: { jobId: string; pdfSha256: string },
  ) {
    return compareOwnedJobPdfs(
      this.database,
      before,
      after,
      this.pdfInspectionOptions(identity),
    );
  }

  comparePdfFonts(
    identity: RemoteMcpIdentity,
    { jobId, pdfSha256 }: JobPdfTarget,
    requirements: readonly DocumentRequirement[],
  ) {
    const { readJob, retentionHours } = this.pdfInspectionOptions(identity);
    return compareRenderedPdfFonts(
      this.database,
      readJob(jobId),
      pdfSha256,
      retentionHours,
      requirements,
    );
  }

  requestPdfCropPair(
    identity: RemoteMcpIdentity,
    before: JobPdfTarget,
    after: JobPdfTarget,
    crop: PdfCropRequest,
  ) {
    return requestJobPdfCropPair(
      this.database,
      before,
      after,
      crop,
      this.pdfInspectionOptions(identity),
    );
  }

  private pdfInspectionOptions(identity: RemoteMcpIdentity) {
    requireScope(identity.scopes, "mcp:read");
    return {
      readJob: (jobId: string) =>
        assertReadableJob(this.database, identity.userId, jobId, {
          provisionPrincipal: false,
        }),
      sources: this.sources,
      retentionHours: this.artifactRetentionHours,
    };
  }

  previewPages(
    identity: RemoteMcpIdentity,
    jobId: string,
    pdfSha256: string,
    requested: number[],
    resolution?: PreviewResolution,
  ) {
    requireScope(identity.scopes, "mcp:read");
    const job = assertReadableJob(this.database, identity.userId, jobId);
    return requestRenderPreviewPages(
      this.database,
      job,
      pdfSha256,
      requested,
      this.artifactRetentionHours,
      this.maxInlineArtifactBytes,
      resolution,
    );
  }

  /** Recorded size and reference of a published page in another size than 150 DPI. */
  previewVariant(
    identity: RemoteMcpIdentity,
    jobId: string,
    page: number,
    resolution: PreviewResolution,
  ) {
    requireScope(identity.scopes, "mcp:read");
    assertReadableJob(this.database, identity.userId, jobId);
    const path = previewRelativePath(page, resolution);
    const variant = this.database.previews
      .variants(jobId, { retentionHours: this.artifactRetentionHours })
      .find(({ artifact }) => artifact.relative_path === path);
    if (variant === undefined)
      throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
    return {
      resolution,
      pixelWidth: variant.pixelWidth,
      pixelHeight: variant.pixelHeight,
      resourceUri: resourceUri(jobId, path),
    };
  }

  async artifact(
    identity: RemoteMcpIdentity,
    jobId: string,
    relativePath: string,
  ): Promise<RemoteArtifactContent> {
    requireScope(identity.scopes, "mcp:read");
    assertReadableJob(this.database, identity.userId, jobId);
    let artifact = this.database.artifacts.getDownloadable(
      jobId,
      relativePath,
      { retentionHours: this.artifactRetentionHours },
    );
    const page = /^previews\/page-[1-9][0-9]*\.png$/.test(relativePath)
      ? previewPage(relativePath)
      : null;
    if (page !== null) {
      const candidates = this.database.artifacts
        .listDownloadable(jobId, {
          retentionHours: this.artifactRetentionHours,
        })
        .filter(
          (item) =>
            item.type === "preview" && previewPage(item.relative_path) === page,
        );
      if (candidates.length > 1)
        throw new AppError("INVALID_PREVIEW", "Preview page is ambiguous", 409);
      artifact =
        candidates[0] ??
        (await waitForPreview(this.database, jobId, page, {
          retentionHours: this.artifactRetentionHours,
        }));
    }
    const variant = parsePreviewVariantPath(relativePath);
    if (variant && artifact === undefined)
      artifact = await waitForPreview(
        this.database,
        jobId,
        variant.page,
        { retentionHours: this.artifactRetentionHours },
        { resolution: variant.resolution },
      );
    if (artifact === undefined)
      throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
    return this.artifactReads.content(artifact);
  }

  openJobArchive(
    identity: RemoteMcpIdentity,
    jobId: string,
    signal: AbortSignal,
    openSource: NonNullable<
      Parameters<typeof jobArchiveResponse>[0]["openSource"]
    >,
    onManifest: NonNullable<
      Parameters<typeof jobArchiveResponse>[0]["onManifest"]
    >,
    expectedManifestSha256?: string,
  ) {
    return jobArchiveResponse({
      database: this.database,
      storageRoot: this.storageRoot,
      retentionHours: this.artifactRetentionHours,
      inventory: this.manifestInventory,
      publicOrigin: this.publicOrigin,
      signal,
      readJob: () => {
        requireScope(identity.scopes, "mcp:read");
        const job = assertReadableJob(this.database, identity.userId, jobId, {
          provisionPrincipal: false,
        });
        if (this.database.users.get(identity.userId)?.status !== "active")
          throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
        return job;
      },
      revisionActor: () => projectActor(identity),
      openSource,
      onManifest,
      expectedManifestSha256,
    });
  }

  async relayDownload(
    identity: RemoteMcpIdentity,
    target: Exclude<
      RendererRelayDownloadTarget,
      { kind: "one_off_source" | "job_archive" }
    >,
    offset: number,
    limit: number,
  ) {
    requireScope(identity.scopes, "mcp:read");
    enforceRateLimit(this.database, identity.userId, "relay_download", 500);
    const mime =
      target.kind === "source"
        ? "application/zip"
        : target.kind === "production"
          ? "application/json"
          : artifactMimeType(target.path === "result.pdf" ? "pdf" : "preview");
    const rangeLength = (size: number) => {
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > size ||
        !Number.isSafeInteger(limit) ||
        limit < 0 ||
        limit > 512 * 1024
      )
        throw new AppError(
          "INVALID_ARTIFACT_RANGE",
          "Artifact range is invalid",
          416,
        );
      return Math.min(limit, size - offset);
    };
    const chunk = (size: number, bytes: Buffer) => ({
      sha256: target.sha256,
      size,
      offset,
      mimeType: mime,
      data: bytes.toString("base64"),
    });
    const readSegment = async (path: string, size: number) => {
      const length = rangeLength(size);
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const metadata = await file.stat();
        if (!metadata.isFile() || metadata.size !== size)
          throw new AppError(
            "ARTIFACT_UNAVAILABLE",
            "Artifact does not match its stored metadata",
            409,
          );
        const bytes = Buffer.alloc(length);
        let received = 0;
        while (received < length) {
          const { bytesRead } = await file.read(
            bytes,
            received,
            length - received,
            offset + received,
          );
          if (bytesRead === 0)
            throw new AppError(
              "ARTIFACT_UNAVAILABLE",
              "Artifact ended before the requested range",
              409,
            );
          received += bytesRead;
        }
        return chunk(size, bytes);
      } finally {
        await file.close();
      }
    };
    if (target.kind === "source") {
      const { source, path } = this.savedRevisionSource(
        identity,
        target.projectId,
        target.revisionId,
      );
      if (source.sha256 !== target.sha256)
        throw new AppError(
          "ARTIFACT_NOT_FOUND",
          "Artifact does not exist",
          404,
        );
      return readSegment(path, source.size);
    }
    if (target.kind === "production") {
      const readTarget = () => {
        const job = assertReadableJob(
          this.database,
          identity.userId,
          target.jobId,
        );
        const pdf = this.database.artifacts.getDownloadable(
          job.id,
          "result.pdf",
          {
            retentionHours: this.artifactRetentionHours,
          },
        );
        if (pdf?.sha256 !== target.pdfSha256)
          throw new AppError(
            "ARTIFACT_NOT_FOUND",
            "Artifact does not exist",
            404,
          );
        return { job, pdf };
      };
      let bytes: Buffer | null;
      if (target.filename === "production-manifest.json") {
        bytes = await this.productionManifestBytes(() => readTarget().job);
      } else {
        const report = jobQualityReport(this.database, readTarget().pdf);
        bytes = report === null ? null : Buffer.from(report.json);
      }
      if (!bytes || sha256Hex(bytes) !== target.sha256)
        throw new AppError(
          staleExportDescriptor.code,
          staleExportDescriptor.message,
          409,
        );
      return chunk(
        bytes.length,
        bytes.subarray(offset, offset + rangeLength(bytes.length)),
      );
    }
    assertReadableJob(this.database, identity.userId, target.jobId);
    const artifact = this.database.artifacts.getDownloadable(
      target.jobId,
      target.path,
      { retentionHours: this.artifactRetentionHours },
    );
    if (!artifact || artifact.sha256 !== target.sha256)
      throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
    return this.artifactReads.withArtifactLease(artifact, (path) =>
      readSegment(path, artifact.size),
    );
  }

  async projectDelivery(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    jobId?: string,
    relayed = false,
  ) {
    const { source, revision, entrypoint, engine } = this.savedRevisionSource(
      identity,
      projectId,
      revisionId,
    );
    const url = (path: string) =>
      new URL(`/app/api/v1/${path}`, this.publicOrigin).href;
    const delivery = (
      url: string,
      resource?: string | null,
      archiveEntry?: string,
    ) => ({
      deliveryModes: [
        ...(resource ? ["mcp_resource"] : []),
        ...(relayed ? [] : ["protected_web_download"]),
      ],
      ...(relayed
        ? {}
        : {
            protectedFallback: {
              url,
              access: "renderer_sign_in" as const,
              ...(archiveEntry === undefined ? {} : { archiveEntry }),
            },
          }),
    });
    const sourceUrl = url(
      `projects/${projectId}/revisions/${revisionId}/source.zip`,
    );
    const sourceZip = {
      size: source.size,
      sha256: source.sha256,
      filename: `${revisionId}.zip`,
      availability: "available" as const,
      mimeType: "application/zip",
      // A saved revision retains the Source independently of its orphan deadline.
      expiresAt: null,
      retention: retentionFor(this.database, { kind: "source", id: source.id }),
      inlineMaxBytes: null,
      ...delivery(sourceUrl),
      downloadUrl: sourceUrl,
    };
    const result = { ...revision, entrypoint, engine, sourceZip };
    if (jobId === undefined)
      return { ...result, pdf: null, manifest: null, report: null };
    const readJob = () => {
      const job = assertReadableJob(this.database, identity.userId, jobId);
      assertRevisionJobMatch(
        job,
        { id: revisionId, entrypoint, engine },
        source,
      );
      return job;
    };
    const job = readJob();
    const pdf = this.database.artifacts.getDownloadable(jobId, "result.pdf", {
      retentionHours: this.artifactRetentionHours,
    });
    const pdfPublished =
      this.database.outputStages.checkpoint(jobId)?.pdf_status === "succeeded";
    const retention = retentionFor(this.database, {
      kind: "job",
      row: job,
      stages: this.database.outputStages.publicState(job.id),
      hours: this.artifactRetentionHours,
    });
    const expiresAt = retention.deadline;
    const unavailable = {
      expiresAt,
      retention,
      inlineMaxBytes: null,
      deliveryModes: [],
    };
    if (!pdf) {
      const availability =
        job.status === "expired" ||
        (expiresAt !== null && expiresAt <= nowIso())
          ? "expired"
          : !pdfPublished &&
              ["queued", "validating", "running"].includes(job.status)
            ? "pending"
            : "unavailable";
      const production = {
        ...unavailable,
        availability,
        reason: "pdf_unavailable",
      };
      return {
        ...result,
        pdf: {
          ...unavailable,
          jobId,
          status: job.status,
          availability,
          inlineMaxBytes: this.maxInlineArtifactBytes,
        },
        manifest: production,
        report: production,
      };
    }

    const manifestBytes = await this.productionManifestBytes(() => {
      const current = readJob();
      requireMatchingJobPdf(
        this.database,
        jobId,
        pdf.sha256,
        this.artifactRetentionHours,
      );
      return current;
    });
    this.savedRevisionSource(identity, projectId, revisionId);
    const report = jobQualityReport(this.database, pdf);
    const inspection =
      report === null
        ? this.database.pdfInspections.forArtifact(pdf, undefined, true)
        : undefined;
    const inspectionExpiry = report?.expiresAt ?? inspection?.expires_at;
    const reportExpiresAt =
      inspectionExpiry && (expiresAt === null || inspectionExpiry < expiresAt)
        ? inspectionExpiry
        : expiresAt;
    const legacyBundleUrl = url(
      `projects/${projectId}/revisions/${revisionId}/jobs/${jobId}/bundle.zip?pdfSha256=${pdf.sha256}`,
    );
    const manifestSha256 = sha256Hex(manifestBytes);
    const reportBytes = report === null ? null : Buffer.from(report.json);
    const reportSha256 = reportBytes === null ? null : sha256Hex(reportBytes);
    const reportDigestQuery =
      reportSha256 === null ? "" : `&reportSha256=${reportSha256}`;
    const revisionBundleUrl = `${legacyBundleUrl}&manifestSha256=${manifestSha256}${reportDigestQuery}`;
    const pdfUrl = url(`jobs/${jobId}/artifacts/result.pdf`);
    const reportRetention =
      reportExpiresAt && reportExpiresAt !== expiresAt
        ? retentionFor(this.database, {
            kind: "original",
            deadline: reportExpiresAt,
            origin: "host",
          })
        : retention;
    const pdfResource =
      pdf.size <= this.maxInlineArtifactBytes
        ? resourceUri(jobId, "result.pdf")
        : null;
    const manifestResourceUri = `latex-renderer://jobs/${jobId}/manifest/${pdf.sha256}/${manifestSha256}`;
    const productionFile = (
      filename: string,
      bytes: Buffer,
      sha256: string,
      bundleUrl: string,
      resource?: string,
    ) => ({
      ...unavailable,
      availability: "available",
      filename,
      mimeType: "application/json",
      size: bytes.length,
      sha256,
      ...delivery(bundleUrl, resource, filename),
      ...(resource === undefined ? {} : { resourceUri: resource }),
    });
    return {
      ...result,
      pdf: {
        jobId,
        availability: "available",
        status: job.status,
        size: pdf.size,
        sha256: pdf.sha256,
        filename: "result.pdf",
        mimeType: "application/pdf",
        expiresAt,
        retention,
        inlineMaxBytes: this.maxInlineArtifactBytes,
        manifestResourceUri,
        downloadUrl: pdfUrl,
        ...delivery(pdfUrl, pdfResource),
        bundle: {
          downloadUrl: revisionBundleUrl,
          qualityReportAvailable: report !== null,
        },
        resourceUri: pdfResource,
      },
      manifest: productionFile(
        "production-manifest.json",
        manifestBytes,
        manifestSha256,
        revisionBundleUrl,
        manifestResourceUri,
      ),
      report:
        reportBytes === null || reportSha256 === null
          ? {
              ...unavailable,
              retention: reportRetention,
              expiresAt: reportExpiresAt,
              availability:
                inspection && inspection.expires_at <= nowIso()
                  ? "expired"
                  : inspection?.status === "queued" ||
                      inspection?.status === "running"
                    ? "pending"
                    : "unavailable",
              reason: "quality_report_not_available",
            }
          : {
              ...productionFile(
                "quality-report.json",
                reportBytes,
                reportSha256,
                `${legacyBundleUrl}${reportDigestQuery}`,
              ),
              retention: reportRetention,
              expiresAt: reportExpiresAt,
            },
    };
  }

  private async productionManifestBytes(
    readJob: Parameters<typeof readRenderJobManifest>[1],
  ) {
    const manifest = await readRenderJobManifest(
      this.database,
      readJob,
      this.artifactRetentionHours,
      this.publicOrigin,
      this.manifestInventory,
      { includeFonts: false },
    );
    return Buffer.from(JSON.stringify(manifest));
  }

  private savedRevisionSource(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.savedSources.revisionSource(
      projectActor(identity),
      projectId,
      revisionId,
    );
  }
}

function jobArtifactDownloadUrl(
  job: RenderJobSummary,
  path: string,
  sha256: string,
) {
  const url = new URL(`/app/api/v1/jobs/${job.id}/${path}`, job.webResultUrl);
  url.searchParams.set("sha256", sha256);
  return url.href;
}
