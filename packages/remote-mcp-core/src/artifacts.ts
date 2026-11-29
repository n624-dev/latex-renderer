import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type {
  JobPdfTarget,
  PdfCropRequest,
  PdfInspectionInput,
  RendererRelayDownloadTarget,
} from "@latex-renderer/contracts";
import {
  waitForPreview,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  RendererArtifactReads,
  artifactMimeType,
  assertRevisionJobMatch,
  compareJobPdfInspections,
  inspectJobPdf,
  jobQualityReport,
  previewPage,
  renderArtifactExpiry,
  readRenderJobManifest,
  requestJobPdfCropPair,
  requestRenderPreviewPages,
  resourceUri,
  type RendererSavedSources,
  type RendererSourceStore,
  type DocumentRequirementInventory,
} from "@latex-renderer/renderer-core";
import { AppError, nowIso } from "@latex-renderer/shared";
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
    storageRoot: string,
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

  renderManifest(identity: RemoteMcpIdentity, jobId: string) {
    requireScope(identity.scopes, "mcp:read");
    return readRenderJobManifest(
      this.database,
      () => assertReadableJob(this.database, identity.userId, jobId),
      this.artifactRetentionHours,
      this.publicOrigin,
      this.manifestInventory,
    );
  }

  async diagnostics(
    identity: RemoteMcpIdentity,
    jobId: string,
    stage?: "pdf" | "svg",
    offset?: number,
    limit?: number,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.artifactReads.diagnostics(
      assertReadableJob(this.database, identity.userId, jobId),
      stage,
      offset,
      limit,
    );
  }

  async readRenderLog(
    identity: RemoteMcpIdentity,
    jobId: string,
    stage: "pdf" | "svg",
    startByte?: number,
    startLine?: number,
    sha256?: string,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.artifactReads.readRenderLog(
      assertReadableJob(this.database, identity.userId, jobId),
      stage,
      startByte,
      startLine,
      sha256,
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
    const { readJob, ...options } = this.pdfInspectionOptions(identity);
    return compareJobPdfInspections(
      this.database,
      before,
      after,
      ({ jobId, pdfSha256 }) =>
        inspectJobPdf(this.database, jobId, pdfSha256, {
          ...options,
          readJob: () => readJob(jobId),
          request: false,
          forComparison: true,
        }),
      (jobId) => assertReadableJob(this.database, identity.userId, jobId),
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
    );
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
    if (artifact === undefined)
      throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
    return this.artifactReads.content(artifact);
  }

  async relayDownload(
    identity: RemoteMcpIdentity,
    target: RendererRelayDownloadTarget,
    offset: number,
    limit: number,
  ) {
    requireScope(identity.scopes, "mcp:read");
    enforceRateLimit(this.database, identity.userId, "relay_download", 500);
    const mime =
      target.kind === "source"
        ? "application/zip"
        : artifactMimeType(target.path === "result.pdf" ? "pdf" : "preview");
    const readSegment = async (path: string, size: number) => {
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
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const metadata = await file.stat();
        if (!metadata.isFile() || metadata.size !== size)
          throw new AppError(
            "ARTIFACT_UNAVAILABLE",
            "Artifact does not match its stored metadata",
            409,
          );
        const length = Math.min(limit, size - offset),
          bytes = Buffer.alloc(length);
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
        return {
          sha256: target.sha256,
          size,
          offset,
          mimeType: mime,
          data: bytes.toString("base64"),
        };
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

  projectDelivery(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    jobId?: string,
  ) {
    const { source, revision, entrypoint, engine } = this.savedRevisionSource(
      identity,
      projectId,
      revisionId,
    );
    const url = (path: string) =>
      new URL(`/app/api/v1/${path}`, this.publicOrigin).href;
    const sourceZip = {
      size: source.size,
      sha256: source.sha256,
      filename: `${revisionId}.zip`,
      availability: "available" as const,
      mimeType: "application/zip",
      downloadUrl: url(
        `projects/${projectId}/revisions/${revisionId}/source.zip`,
      ),
    };
    if (jobId === undefined) return { ...revision, sourceZip, pdf: null };
    const job = assertReadableJob(this.database, identity.userId, jobId);
    assertRevisionJobMatch(job, { id: revisionId, entrypoint, engine }, source);
    const pdf = this.database.artifacts.getDownloadable(jobId, "result.pdf", {
      retentionHours: this.artifactRetentionHours,
    });
    const expiresAt =
      pdf !== undefined || job.completed_at !== null
        ? renderArtifactExpiry(this.database, job, this.artifactRetentionHours)
        : null;
    return {
      ...revision,
      sourceZip,
      pdf:
        pdf === undefined
          ? {
              jobId,
              availability:
                job.status === "expired" ||
                (expiresAt !== null && expiresAt <= nowIso())
                  ? ("expired" as const)
                  : ["queued", "validating", "running"].includes(job.status)
                    ? ("pending" as const)
                    : ("unavailable" as const),
              status: job.status,
            }
          : {
              jobId,
              availability: "available" as const,
              status: job.status,
              size: pdf.size,
              sha256: pdf.sha256,
              filename: "result.pdf",
              mimeType: "application/pdf",
              expiresAt: renderArtifactExpiry(
                this.database,
                job,
                this.artifactRetentionHours,
              ),
              inlineMaxBytes: this.maxInlineArtifactBytes,
              manifestResourceUri: `latex-renderer://jobs/${jobId}/manifest/${pdf.sha256}`,
              downloadUrl: url(`jobs/${jobId}/artifacts/result.pdf`),
              bundle: {
                downloadUrl: url(
                  `projects/${projectId}/revisions/${revisionId}/jobs/${jobId}/bundle.zip?pdfSha256=${pdf.sha256}`,
                ),
                qualityReportAvailable:
                  jobQualityReport(this.database, pdf) !== null,
              },
              resourceUri:
                pdf.size <= this.maxInlineArtifactBytes
                  ? resourceUri(jobId, "result.pdf")
                  : null,
            },
    };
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
